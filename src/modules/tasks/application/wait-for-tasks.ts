/**
 * Use case: long-poll one or more delegated tasks until they finish or the
 * timeout elapses. Status derivation is shared with the status use case; the
 * wait loop, per-task deadlines and abort controllers live here, while the
 * server-side clamp arrives from the presentation adapter.
 */
import type { ExecutionUsageSnapshot } from "../../usage/domain/usage.js";
import { isTerminalTaskStatus, type TaskStatus, type TaskStatusResult } from "../domain/status.js";
import { deriveTaskStatus } from "./derive-status.js";
import { result, type TaskToolOutcome } from "./outcome.js";
import type { ResolveTaskGateway, TaskRepository } from "./ports.js";

const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_POLL_INTERVAL_MS = 2_500;
const MIN_POLL_INTERVAL_MS = 500;

export interface WaitForTasksInput {
  task_ids: string[];
  mode?: "all" | "any";
  timeout_ms?: number;
  poll_interval_ms?: number;
  include_progress?: boolean;
  until?: "execution" | "report";
  /** Server-side clamp resolved by the presentation adapter (platform config). */
  max_timeout_ms: number;
}

export interface WaitForTasksPorts {
  registry: Pick<TaskRepository, "get">;
  resolveGateway: ResolveTaskGateway;
}

interface ResolvedTask {
  task_id: string;
  resolved: ReturnType<ResolveTaskGateway>;
}

/** A task result as tracked by the wait loop; adds the "error" status for per-task SDK failures. */
type WaitTaskResult =
  | TaskStatusResult
  | { task_id: string; status: "error"; error: string; usage?: ExecutionUsageSnapshot };

function isFinished(result: WaitTaskResult | undefined): boolean {
  return result !== undefined && isTerminalTaskStatus(result.status);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Re-derive status with progress for every task that is not yet finished.
 * Only called once, right before returning a final result, never inside the
 * poll loop. Failures are swallowed per-task so one bad re-derivation doesn't
 * fail the whole call.
 */
async function enrichUnfinishedWithProgress(
  ports: WaitForTasksPorts,
  tasks: WaitTaskResult[],
  taskData: Array<{ task_id: string; resolved: NonNullable<ResolvedTask["resolved"]> }>,
  deadline: number,
): Promise<WaitTaskResult[]> {
  const resolvedByTaskId = new Map(taskData.map((entry) => [entry.task_id, entry.resolved]));

  return Promise.all(
    tasks.map(async (task) => {
      if (isFinished(task)) return task;
      // Every task_id in `tasks` was resolved into taskData before polling started.
      // biome-ignore lint/style/noNonNullAssertion: guaranteed present, see comment above
      const resolved = resolvedByTaskId.get(task.task_id)!;
      const remaining = deadline - Date.now();
      if (remaining <= 0) return task;

      const controller = new AbortController();
      try {
        return await pollUntilDeadline(
          deriveTaskStatus(
            { registry: ports.registry, gateway: resolved.gateway },
            resolved.sessionId,
            task.task_id,
            {
              includeProgress: true,
              includeUsage: true,
              signal: controller.signal,
            },
          ),
          remaining,
          () => controller.abort(new Error("wait deadline exceeded")),
        );
      } catch {
        return task;
      }
    }),
  );
}

async function pollUntilDeadline<T>(
  operation: Promise<T>,
  remainingMs: number,
  onTimeout: () => void,
): Promise<T> {
  let timer!: ReturnType<typeof setTimeout>;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          onTimeout();
          reject(new Error("status poll deadline exceeded"));
        }, remainingMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Statuses that always want their cause surfaced in the wait response. */
const TROUBLE_STATUSES = new Set<WaitTaskResult["status"]>([
  "failed",
  "empty",
  "cancelled",
  "error",
]);

function addReports(
  registry: WaitForTasksPorts["registry"],
  tasks: WaitTaskResult[],
): Array<WaitTaskResult | Record<string, unknown>> {
  return tasks.map((taskResult) => {
    const task = registry.get(taskResult.task_id);
    const run = task?.runs?.find((item) => item.run_id === task.currentRunId);
    if (!run) return taskResult;
    // Terminal per-task failures carry their diagnosis in the cached result
    // (e.g. the "no output, prompt likely rejected" heuristic). Copy it so a
    // failing wait reports why, instead of forcing a follow-up get_task_result.
    const diagnostic = (run.result?.error ?? run.result?.message) as string | undefined;
    return {
      ...taskResult,
      ...(run.reportReady && run.executionState ? { status: run.executionState } : {}),
      ...(TROUBLE_STATUSES.has(taskResult.status) &&
      taskResult.error === undefined &&
      !("message" in taskResult) &&
      diagnostic
        ? { error: diagnostic }
        : {}),
      run_id: run.run_id,
      changes: run.report?.changes ?? [],
      verification: run.report?.verification ?? { state: "pending", checks: [] },
      diagnostics: run.report?.diagnostics ?? [],
      evidence: run.report?.evidence,
      ...(run.usage ? { usage: run.usage } : {}),
      ...(task?.workspace ? { workspace: task.workspace } : {}),
      ...(run.dispatchState === "uncertain"
        ? { dispatch: { state: run.dispatchState, error: run.dispatchError } }
        : {}),
    };
  });
}

export async function waitForTasks(
  ports: WaitForTasksPorts,
  input: WaitForTasksInput,
): Promise<TaskToolOutcome> {
  const {
    task_ids,
    mode = "all",
    timeout_ms,
    poll_interval_ms,
    include_progress,
    until = "execution",
    max_timeout_ms,
  } = input;

  // Fail-fast: check for unknown task IDs before polling starts
  const unknownIds: string[] = [];
  const taskData: ResolvedTask[] = [];

  for (const taskId of task_ids) {
    const resolved = ports.resolveGateway(taskId);
    const tracked = ports.registry.get(taskId);
    const cached = tracked?.runs?.find((run) => run.run_id === tracked.currentRunId);
    if ((!tracked && !resolved) || (!resolved && until === "execution" && !cached?.reportReady)) {
      unknownIds.push(taskId);
    } else {
      taskData.push({ task_id: taskId, resolved });
    }
  }

  if (unknownIds.length > 0) {
    return {
      kind: "error",
      payload: {
        task_ids: unknownIds,
        status: "not_found",
        message:
          "unknown task_id(s); only ids returned by opencode_start_task or opencode_continue_task are trackable (the MCP process does not persist tasks across restarts)",
      },
    };
  }

  const timeout = Math.min(timeout_ms ?? DEFAULT_TIMEOUT_MS, max_timeout_ms);
  const pollInterval = Math.max(poll_interval_ms ?? DEFAULT_POLL_INTERVAL_MS, MIN_POLL_INTERVAL_MS);

  const deadline = Date.now() + timeout;
  const statusMap = new Map<string, WaitTaskResult>();

  while (true) {
    // Poll all tasks that are not yet finished
    for (const { task_id, resolved } of taskData) {
      const currentRun = ports.registry
        .get(task_id)
        ?.runs?.find((run) => run.run_id === ports.registry.get(task_id)?.currentRunId);
      if (currentRun?.reportReady) {
        const cachedStatus = currentRun.result?.status ?? currentRun.executionState ?? "error";
        statusMap.set(
          task_id,
          cachedStatus === "error"
            ? {
                task_id,
                status: "error",
                error: currentRun.result?.error ?? "execution report unavailable",
              }
            : { task_id, status: cachedStatus as TaskStatus },
        );
        continue;
      }
      if (isFinished(statusMap.get(task_id))) continue;
      if (!resolved) {
        statusMap.set(task_id, { task_id, status: "running" });
        continue;
      }

      try {
        const remaining = Math.max(1, deadline - Date.now());
        const controller = new AbortController();
        const derived = await pollUntilDeadline(
          deriveTaskStatus(
            { registry: ports.registry, gateway: resolved.gateway },
            resolved.sessionId,
            task_id,
            {
              includeProgress: include_progress ?? true,
              includeUsage: true,
              signal: controller.signal,
            },
          ),
          remaining,
          () => controller.abort(new Error("wait deadline exceeded")),
        );
        statusMap.set(task_id, derived);
      } catch (cause) {
        // The overall deadline returns the last known live status rather than
        // converting a slow read into a completed per-task error.
        statusMap.set(
          task_id,
          Date.now() >= deadline
            ? (statusMap.get(task_id) ?? { task_id, status: "running" })
            : {
                task_id,
                status: "error",
                error: cause instanceof Error ? cause.message : String(cause),
                usage: {
                  captured_at: new Date().toISOString(),
                  snapshot_kind: "live_observation",
                  report: null,
                  diagnostic: `usage unavailable: ${cause instanceof Error ? cause.message : String(cause)}`,
                },
              },
        );
      }
    }

    // biome-ignore lint/style/noNonNullAssertion: every task_id was just written to statusMap above
    const tasks = task_ids.map((id) => statusMap.get(id)!);

    const done = (task: WaitTaskResult) =>
      until === "report"
        ? Boolean(
            ports.registry
              .get(task.task_id)
              ?.runs?.find((run) => run.run_id === ports.registry.get(task.task_id)?.currentRunId)
              ?.reportReady,
          )
        : isFinished(task);
    if (mode === "all" && tasks.every(done)) {
      return result({ mode, tasks: addReports(ports.registry, tasks), timed_out: false });
    }

    if (mode === "any" && tasks.some(done)) {
      const enriched = include_progress
        ? await enrichUnfinishedWithProgress(
            ports,
            tasks,
            taskData.filter(
              (
                item,
              ): item is { task_id: string; resolved: NonNullable<ResolvedTask["resolved"]> } =>
                Boolean(item.resolved),
            ),
            deadline,
          )
        : tasks;
      return result({ mode, tasks: addReports(ports.registry, enriched), timed_out: false });
    }

    if (Date.now() >= deadline) {
      const enriched = include_progress
        ? await enrichUnfinishedWithProgress(
            ports,
            tasks,
            taskData.filter(
              (
                item,
              ): item is { task_id: string; resolved: NonNullable<ResolvedTask["resolved"]> } =>
                Boolean(item.resolved),
            ),
            deadline,
          )
        : tasks;
      return result({ mode, tasks: addReports(ports.registry, enriched), timed_out: true });
    }

    await sleep(pollInterval);
  }
}
