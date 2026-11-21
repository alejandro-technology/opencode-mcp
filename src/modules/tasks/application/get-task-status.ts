/**
 * Use case: current status of a delegated task.
 *
 * Cache-first: finalized runs answer from the persisted result; live runs are
 * derived through the observation gateway. Payload shape and report defaults
 * (including the `not_requested` vs `pending` distinction) are frozen — see
 * `reportFields`; they deliberately differ from the result tool's defaults.
 */
import type { TaskRunRecord } from "../domain/task-run.js";
import { deriveTaskStatus } from "./derive-status.js";
import { error, result, type TaskToolOutcome } from "./outcome.js";
import type { ResolveTaskGateway, TaskRepository } from "./ports.js";

export interface GetTaskStatusInput {
  task_id: string;
  run_id?: string;
  include_progress?: boolean;
}

export interface GetTaskStatusPorts {
  registry: Pick<TaskRepository, "get">;
  resolveGateway: ResolveTaskGateway;
}

function reportFields(run: TaskRunRecord) {
  return {
    run_id: run.run_id,
    changes: run.report?.changes ?? [],
    verification: run.report?.verification ?? {
      state: run.reportReady
        ? "unavailable"
        : run.expectedChanges?.length || run.checks?.length
          ? "pending"
          : "not_requested",
      checks: [],
    },
    diagnostics: run.report?.diagnostics ?? [],
    evidence: run.report?.evidence,
    ...(run.usage ? { usage: run.usage } : {}),
    ...(run.dispatchState === "uncertain"
      ? { dispatch: { state: run.dispatchState, error: run.dispatchError } }
      : {}),
  };
}

export async function getTaskStatus(
  ports: GetTaskStatusPorts,
  input: GetTaskStatusInput,
): Promise<TaskToolOutcome> {
  const { task_id, run_id, include_progress } = input;
  const task = ports.registry.get(task_id);
  const run = task?.runs?.find((item) => item.run_id === (run_id ?? task.currentRunId));
  if (run_id && !run) return error({ task_id, run_id, status: "run_not_found" });
  if (run_id && run_id !== task?.currentRunId && run) {
    const cached = run?.result;
    return result({
      task_id,
      workspace: task?.workspace,
      status: cached?.status ?? run?.executionState ?? "unavailable",
      ...(cached?.progress ? { progress: cached.progress } : {}),
      ...reportFields(run),
    });
  }
  if (run?.reportReady && run.result) {
    return result({ ...run.result, workspace: task?.workspace, ...reportFields(run) });
  }
  const resolved = ports.resolveGateway(task_id);
  if (!resolved) {
    if (run?.result)
      return result({ ...run.result, workspace: task?.workspace, ...reportFields(run) });
    if (!task)
      return error({
        task_id,
        status: "not_found",
        // Frozen legacy remediation text (was shared/mcp-result.unknownTaskHint, now
        // removed); kept local so this application module stays free of legacy imports.
        message:
          "unknown task_id; only ids returned by opencode_start_task or opencode_continue_task are trackable (the MCP process does not persist tasks across restarts)",
      });
    if (task.cancelledAt !== undefined)
      return result({
        task_id,
        status: "cancelled",
        workspace: task.workspace,
        ...(run ? reportFields(run) : {}),
      });
    return error({
      task_id,
      status: "backend_unavailable",
      workspace: task.workspace,
      ...(run ? reportFields(run) : {}),
    });
  }
  try {
    const status = await deriveTaskStatus(
      { registry: ports.registry, gateway: resolved.gateway },
      resolved.sessionId,
      task_id,
      {
        includeProgress: include_progress ?? true,
        includeUsage: true,
      },
    );
    return result({
      ...status,
      workspace: task?.workspace,
      ...(run ? reportFields(run) : {}),
    });
  } catch (cause) {
    return error({
      task_id,
      status: "error",
      workspace: task?.workspace,
      message: cause instanceof Error ? cause.message : String(cause),
      usage: {
        captured_at: new Date().toISOString(),
        snapshot_kind: "live_observation",
        report: null,
        diagnostic: `usage unavailable: ${cause instanceof Error ? cause.message : String(cause)}`,
      },
      ...(run ? reportFields(run) : {}),
    });
  }
}
