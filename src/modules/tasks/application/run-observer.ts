/**
 * Use case: background run observation.
 *
 * Polls task status until a run reaches a terminal state, then captures the
 * verification report, caches the final result, records usage, and releases
 * the workspace lease. All side-effecting operations (SQLite run state, the
 * SDK gateway, verification capture, the usage ledger) arrive through ports;
 * timers, claims, caching and finalization decisions live here.
 */

import { buildExecutionUsage } from "../../usage/domain/execution-usage.js";
import type { ExecutionUsageSnapshot, UsageBreakdown } from "../../usage/domain/usage.js";
import type {
  ExecutionReport,
  WorkspaceSnapshot,
} from "../../verification/domain/execution-report.js";
import type { CachedTaskResult } from "../domain/cached-task-result.js";
import type { TaskObservation } from "../domain/observation.js";
import { sessionParts } from "../domain/observation.js";
import {
  buildProgress,
  CANCELLED_TASK_MESSAGE,
  EMPTY_TURN_MESSAGE,
  hasWork,
} from "../domain/status.js";
import type { TaskRecord } from "../domain/task.js";
import type { TaskRunDispatchState, TaskRunRecord } from "../domain/task-run.js";
import { deriveTaskStatus } from "./derive-status.js";
import type { ResolveTaskGateway } from "./ports.js";

/** Runtime-only resources this process attaches to a run while observing. */
export interface ObservedRun extends TaskRunRecord {
  baseline?: WorkspaceSnapshot;
  workspaceLease?: symbol;
  controller?: AbortController;
}

export interface ObservedTask extends Omit<TaskRecord, "runs"> {
  runs?: ObservedRun[];
}

/** Persistable run state fields the observer writes. */
export type RunStatePatch = Partial<{
  dispatchState: TaskRunDispatchState;
  dispatchError: string | null;
  executionState: string | null;
  reportReady: boolean;
  finalizationStarted: boolean;
  finalizationError: string | null;
  finalizedAt: number | null;
  report: ExecutionReport | null;
  usage: ExecutionUsageSnapshot | null;
  result: CachedTaskResult | null;
}>;

/** Ledger write accepted by the usage module's infrastructure. */
export interface UsageLedgerWrite {
  runId: string;
  taskId: string;
  sessionId: string;
  capturedAt: number;
  messageCount: number;
  inputTokens?: number | null;
  outputTokens?: number | null;
  reasoningTokens?: number | null;
  cacheRead?: number | null;
  cacheWrite?: number | null;
  reportedCost?: number | null;
  complete: boolean;
  breakdown?: UsageBreakdown[] | null;
}

export interface RunObserverStore {
  getTask(taskId: string): ObservedTask | undefined;
  allTasks(): ObservedTask[];
  tasksForServer(serverId: string): ObservedTask[];
  persistRunState(runId: string, patch: RunStatePatch): void;
  /** Claim the cross-instance finalization lease; generation or undefined. */
  claimFinalization(runId: string): number | undefined;
  /** Generation-fenced final write; false when another writer owns the run. */
  writeFinalizedRun(runId: string, generation: number, patch: RunStatePatch): boolean;
}

export interface RunObserverPorts {
  store: RunObserverStore;
  gateway: { resolve: ResolveTaskGateway };
  verification: {
    captureReport(
      before: WorkspaceSnapshot | undefined,
      expected: TaskRunRecord["expectedChanges"],
      checks: TaskRunRecord["checks"],
      execution: string,
      signal?: AbortSignal,
      fallback?: { root?: string; baselineError?: string },
    ): Promise<ExecutionReport>;
    loadBaseline(runId: string): WorkspaceSnapshot | undefined;
    deleteBaseline(runId: string): void;
    releaseWorkspace(lease: symbol): void;
    abortAndDrainChecks(controller: AbortController, timeoutMs: number): Promise<boolean>;
  };
  usageLedger: { upsert(entry: UsageLedgerWrite): void };
}

function unavailableUsage(diagnostic: string): ExecutionUsageSnapshot {
  return {
    captured_at: new Date().toISOString(),
    snapshot_kind: "run_finalization",
    report: null,
    diagnostic,
  };
}

const observers = new Map<string, { stopped: boolean; taskId: string }>();
const terminal = new Set(["completed", "failed", "empty", "cancelled"]);

function recordUsageLedger(ports: RunObserverPorts, task: ObservedTask, run: ObservedRun): void {
  const usage = run.usage;
  const report = usage?.report;
  if (!usage || !report) return;
  const session = report.session;
  const parsed = Date.parse(usage.captured_at);
  try {
    ports.usageLedger.upsert({
      runId: run.run_id,
      taskId: task.taskId,
      sessionId: task.sessionId,
      capturedAt: Number.isFinite(parsed) ? parsed : Date.now(),
      messageCount: session.message_count,
      inputTokens: session.input.value,
      outputTokens: session.output.value,
      reasoningTokens: session.reasoning.value,
      cacheRead: session.cache_read.value,
      cacheWrite: session.cache_write.value,
      reportedCost: session.reported_cost.value,
      complete: [
        session.input,
        session.output,
        session.reasoning,
        session.cache_read,
        session.cache_write,
        session.reported_cost,
      ].every((metric) => metric.complete),
      breakdown: session.breakdown,
    });
  } catch {}
}

function finalizeRunPersistence(
  ports: RunObserverPorts,
  task: ObservedTask,
  run: ObservedRun,
  generation?: number,
): void {
  run.finalizedAt ??= Date.now();
  const patch: RunStatePatch = {
    executionState: run.executionState ?? null,
    reportReady: run.reportReady,
    finalizationStarted: run.finalizationStarted ?? false,
    finalizationError: run.finalizationError ?? null,
    finalizedAt: run.finalizedAt,
    report: run.report,
    usage: run.usage,
    result: run.result,
  };
  if (run.workspaceLease === undefined) run.controller = undefined;
  if (generation !== undefined) ports.store.writeFinalizedRun(run.run_id, generation, patch);
  else ports.store.persistRunState(run.run_id, patch);
  recordUsageLedger(ports, task, run);
  ports.verification.deleteBaseline(run.run_id);
}

function joinText(parts: readonly TaskObservation["parts"][number][]): string {
  return parts
    .filter((part) => part.type === "text")
    .map((part) => (typeof part.text === "string" ? part.text : ""))
    .join("");
}

async function cacheFinalResult(
  ports: RunObserverPorts,
  taskId: string,
  runId: string,
  status: string,
  error?: string,
  generation?: number,
): Promise<void> {
  const task = ports.store.getTask(taskId);
  const run = task?.runs?.find((item) => item.run_id === runId);
  if (!task || !run || run.result) return;
  const resolved = ports.gateway.resolve(taskId);
  if (!resolved) {
    run.usage ??= unavailableUsage(
      "usage unavailable: OpenCode server unavailable at run finalization",
    );
    run.report?.diagnostics.push(run.usage.diagnostic ?? "usage unavailable");
    run.result = {
      task_id: taskId,
      run_id: runId,
      status,
      result: null,
      error: "OpenCode server unavailable",
      usage: run.usage,
    };
    persistRunResult(ports, runId, run, generation);
    return;
  }
  try {
    const allEntries = await resolved.gateway.assistantEntries(resolved.sessionId);
    const entries = allEntries.filter((entry) => entry.info.parentID === run.message_id);
    const entry = entries.at(-1);
    const progress = entry ? buildProgress(entry.parts, sessionParts(entries)) : undefined;
    const text = entry ? joinText(entry.parts) : "";
    run.result = {
      task_id: taskId,
      run_id: runId,
      status,
      result: text || null,
      ...(error ? { error } : {}),
      ...(status === "cancelled" ? { message: CANCELLED_TASK_MESSAGE } : {}),
      ...(status === "empty" || !hasWork(entry?.parts ?? [])
        ? { message: EMPTY_TURN_MESSAGE }
        : {}),
      ...(progress ? { progress } : {}),
      ...(run.usage
        ? { usage: run.usage }
        : {
            usage: {
              captured_at: new Date().toISOString(),
              snapshot_kind: "run_finalization" as const,
              report: buildExecutionUsage(allEntries, run.message_id),
            },
          }),
    };
    run.usage ??= run.result.usage as ExecutionUsageSnapshot;
    persistRunResult(ports, runId, run, generation);
  } catch (cause) {
    run.usage ??= unavailableUsage(
      `usage unavailable: final task messages could not be fetched (${cause instanceof Error ? cause.message : String(cause)})`,
    );
    run.result = {
      task_id: taskId,
      run_id: runId,
      status,
      result: null,
      error: cause instanceof Error ? cause.message : String(cause),
      usage: run.usage,
    };
    // A terminal run always has a report before output caching starts; if that
    // invariant fails, the observer's finalization catch replaces it unavailable.
    const finalizedReport = run.report as ExecutionReport;
    finalizedReport.diagnostics.push(
      "final task output could not be cached from the OpenCode server",
      run.usage.diagnostic ?? "usage unavailable",
    );
    finalizedReport.evidence.complete = false;
    finalizedReport.evidence.errors.push("final task output unavailable");
    persistRunResult(ports, runId, run, generation);
  }
}

function persistRunResult(
  ports: RunObserverPorts,
  runId: string,
  run: ObservedRun,
  generation?: number,
): void {
  const patch: RunStatePatch = {
    usage: run.usage,
    result: run.result,
    report: run.report,
  };
  if (generation !== undefined) ports.store.writeFinalizedRun(runId, generation, patch);
  else ports.store.persistRunState(runId, patch);
}

export function observeRun(ports: RunObserverPorts, taskId: string, runId: string): void {
  const task = ports.store.getTask(taskId);
  if (!task) return;
  const run = task.runs?.find((item) => item.run_id === runId);
  if (!run || run.reportReady) return;
  const state = { stopped: false, taskId };
  observers.set(runId, state);
  ports.store.persistRunState(runId, {
    dispatchState: run.dispatchState ?? "accepted",
    dispatchError: run.dispatchError ?? null,
  });
  void (async () => {
    let errors = 0;
    let execution = "pending";
    let finalizationGeneration: number | undefined;
    while (!state.stopped) {
      const current = ports.store.getTask(taskId);
      if (!current) break;
      const run = current.runs?.find((item) => item.run_id === runId);
      if (!run) break;
      try {
        const resolved = ports.gateway.resolve(taskId);
        if (!resolved) {
          errors++;
        } else {
          const status = await deriveTaskStatus(
            { registry: { get: ports.store.getTask }, gateway: resolved.gateway },
            resolved.sessionId,
            taskId,
            {
              includeUsage: true,
              usageMessageID: run.message_id,
            },
          );
          errors = 0;
          execution = status.status;
          run.executionState = execution;
          ports.store.persistRunState(runId, { executionState: execution });
          if (terminal.has(status.status)) {
            if (run.finalizationStarted) break;
            finalizationGeneration = ports.store.claimFinalization(runId);
            if (finalizationGeneration === undefined) {
              state.stopped = true;
              break;
            }
            run.finalizationStarted = true;
            const finalExecution = run.cancelledAt !== undefined ? "cancelled" : status.status;
            run.executionState = finalExecution;
            if (status.usage) {
              run.usage = {
                ...status.usage,
                snapshot_kind: "run_finalization",
              };
              if (status.usage.diagnostic) run.report?.diagnostics.push(status.usage.diagnostic);
            } else
              run.usage = unavailableUsage(
                "usage unavailable: no final message snapshot was returned",
              );
            ports.store.persistRunState(runId, {
              executionState: finalExecution,
              usage: run.usage,
            });
            const baseline =
              run.baselineRoot !== undefined
                ? ports.verification.loadBaseline(run.run_id)
                : undefined;
            run.report = await ports.verification.captureReport(
              baseline,
              run.expectedChanges ?? [],
              run.checks ?? [],
              finalExecution,
              run.controller?.signal,
              {
                root:
                  run.baselineRoot ?? current.workspace?.execution_directory ?? current.directory,
                baselineError: run.baselineError,
              },
            );
            run.report.verification = {
              ...run.report.verification,
              execution_state: finalExecution,
            };
            ports.store.persistRunState(runId, { report: run.report });
            const checksDrained = run.report.verification.checks.every(
              (check) => check.termination_confirmed !== false,
            );
            if (!checksDrained) {
              run.report.verification.state = "unavailable";
              run.report.diagnostics.push(
                "check process termination was not confirmed; workspace lease retained",
              );
              run.report.evidence.complete = false;
              run.report.evidence.errors.push("check process termination not confirmed");
              run.finalizationError = "check process termination was not confirmed";
              ports.store.persistRunState(runId, {
                report: run.report,
                finalizationError: run.finalizationError,
              });
            }
            if (run.dispatchError)
              run.report.diagnostics.unshift(
                `prompt dispatch acknowledgement was uncertain: ${run.dispatchError}`,
              );
            await cacheFinalResult(
              ports,
              taskId,
              runId,
              finalExecution,
              status.error,
              finalizationGeneration,
            );
            run.reportReady = true;
            if (checksDrained && run.workspaceLease) {
              ports.verification.releaseWorkspace(run.workspaceLease);
              run.workspaceLease = undefined;
            }
            finalizeRunPersistence(ports, task, run, finalizationGeneration);
            state.stopped = true;
            break;
          }
        }
      } catch {
        if (run.finalizationStarted) {
          run.finalizationError = "run finalization failed; evidence could not be safely completed";
          run.usage ??= unavailableUsage("usage unavailable: run finalization failed");
          run.report = {
            changes: [],
            verification: {
              state: "unavailable",
              checks: [],
              execution_state: run.executionState,
            },
            diagnostics: [run.finalizationError, run.usage.diagnostic ?? "usage unavailable"],
            evidence: {
              source: "workspace_delta",
              inventory_scope:
                "recursive_except_git_node_modules_and_generated_build_dirs_plus_explicit_paths",
              complete: false,
              errors: [run.finalizationError],
              attribution: "uncertain_shared_workspace",
            },
          };
          run.result ??= {
            task_id: taskId,
            run_id: runId,
            status: execution,
            result: null,
            error: run.finalizationError,
          };
          run.reportReady = true;
          finalizeRunPersistence(ports, task, run, finalizationGeneration);
          state.stopped = true;
          break;
        }
        errors++;
      }
      if (errors >= 3) {
        run.usage ??= unavailableUsage(
          "usage unavailable: lifecycle observation failed repeatedly",
        );
        run.report = {
          changes: [],
          verification: { state: "unavailable", checks: [], execution_state: execution },
          diagnostics: [
            "lifecycle observation failed repeatedly; workspace delta was not captured",
            run.usage.diagnostic ?? "usage unavailable",
          ],
          evidence: {
            source: "workspace_delta",
            inventory_scope:
              "recursive_except_git_node_modules_and_generated_build_dirs_plus_explicit_paths",
            complete: false,
            errors: ["lifecycle observation failed"],
            attribution: "uncertain_shared_workspace",
          },
        };
        run.result ??= {
          task_id: taskId,
          run_id: runId,
          status: execution,
          result: null,
          error: "lifecycle observation failed repeatedly",
        };
        run.reportReady = true;
        // The session may still be writing despite failed status reads. Keep its
        // lease until confirmed cancellation or server shutdown; never infer exit.
        finalizeRunPersistence(ports, task, run);
        state.stopped = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    observers.delete(runId);
  })();
}

export async function stopRunObservers(
  ports: RunObserverPorts,
  timeoutMs = 5_000,
): Promise<boolean> {
  let allDrained = true;
  for (const task of ports.store.allTasks()) {
    for (const run of task.runs ?? []) {
      if (run.reportReady && run.workspaceLease === undefined) continue;
      const drained = run.controller
        ? await ports.verification.abortAndDrainChecks(run.controller, timeoutMs)
        : true;
      if (!drained) allDrained = false;
      run.usage ??= unavailableUsage("usage unavailable: MCP server stopped before finalization");
      if (!run.reportReady) {
        run.report = {
          changes: [],
          verification: {
            state: "unavailable",
            checks: [],
            execution_state: "server_stopped",
          },
          diagnostics: [
            "MCP server stopped before the run could be fully observed",
            ...(drained
              ? []
              : ["check process termination was not confirmed; workspace lease retained"]),
            run.usage.diagnostic ?? "usage unavailable",
          ],
          evidence: {
            source: "workspace_delta",
            inventory_scope:
              "recursive_except_git_node_modules_and_generated_build_dirs_plus_explicit_paths",
            complete: false,
            errors: [
              "MCP server stopped",
              ...(drained ? [] : ["check process termination not confirmed"]),
            ],
            attribution: "uncertain_shared_workspace",
          },
        };
        run.reportReady = true;
      }
      run.result ??= {
        task_id: task.taskId,
        run_id: run.run_id,
        status: run.executionState ?? "unavailable",
        result: null,
        error: "MCP server stopped before final output was cached",
        usage: run.usage,
      };
      if (drained && run.workspaceLease) {
        ports.verification.releaseWorkspace(run.workspaceLease);
        run.workspaceLease = undefined;
      }
      finalizeRunPersistence(ports, task, run);
    }
  }
  for (const state of observers.values()) {
    state.stopped = true;
  }
  observers.clear();
  return allDrained;
}

export async function stopServerObservers(
  ports: RunObserverPorts,
  serverId: string,
  timeoutMs = 5_000,
): Promise<boolean> {
  let allDrained = true;
  for (const task of ports.store.tasksForServer(serverId)) {
    for (const run of task.runs ?? []) {
      if (run.reportReady && run.workspaceLease === undefined) continue;
      const drained = run.controller
        ? await ports.verification.abortAndDrainChecks(run.controller, timeoutMs)
        : true;
      if (!drained) allDrained = false;
      run.usage ??= unavailableUsage(
        "usage unavailable: OpenCode server stopped before finalization",
      );
      if (!run.reportReady) {
        run.report = {
          changes: [],
          verification: { state: "unavailable", checks: [], execution_state: "server_stopped" },
          diagnostics: [
            "OpenCode server stopped before the run could be fully observed",
            ...(drained
              ? []
              : ["check process termination was not confirmed; workspace lease retained"]),
            run.usage.diagnostic ?? "usage unavailable",
          ],
          evidence: {
            source: "workspace_delta",
            inventory_scope:
              "recursive_except_git_node_modules_and_generated_build_dirs_plus_explicit_paths",
            complete: false,
            errors: [
              "server stopped",
              ...(drained ? [] : ["check process termination not confirmed"]),
            ],
            attribution: "uncertain_shared_workspace",
          },
        };
      }
      run.finalizationError = "OpenCode server stopped before run finalization";
      run.controller?.abort(new Error("OpenCode server stopped"));
      run.reportReady = true;
      run.result ??= {
        task_id: task.taskId,
        run_id: run.run_id,
        status: run.executionState ?? "unavailable",
        result: null,
        error: "OpenCode server stopped before final output was cached",
        usage: run.usage,
      };
      if (drained && run.workspaceLease) {
        ports.verification.releaseWorkspace(run.workspaceLease);
        run.workspaceLease = undefined;
      }
      finalizeRunPersistence(ports, task, run);
    }
  }
  for (const [runId, state] of observers) {
    if (ports.store.tasksForServer(serverId).some((item) => item.taskId === state.taskId)) {
      state.stopped = true;
      observers.delete(runId);
    }
  }
  return allDrained;
}

export async function finishConfirmedCancellation(
  ports: RunObserverPorts,
  taskId: string,
): Promise<void> {
  const task = ports.store.getTask(taskId);
  const run = task?.runs?.find((item) => item.run_id === task.currentRunId);
  if (!task || !run || observers.has(run.run_id)) return;
  if (
    run.reportReady &&
    !run.finalizationError &&
    run.executionState !== "pending" &&
    run.executionState !== "running"
  )
    return;
  const drained = run.controller
    ? await ports.verification.abortAndDrainChecks(run.controller, 5_000)
    : true;
  run.executionState = "cancelled";
  const baseline =
    run.baselineRoot !== undefined ? ports.verification.loadBaseline(run.run_id) : undefined;
  run.report = await ports.verification.captureReport(
    baseline,
    run.expectedChanges ?? [],
    run.checks ?? [],
    "cancelled",
    run.controller?.signal,
    {
      root: run.baselineRoot ?? task.workspace?.execution_directory ?? task.directory,
      baselineError: run.baselineError,
    },
  );
  run.report.verification.execution_state = "cancelled";
  if (!drained) {
    run.report.verification.state = "unavailable";
    run.report.diagnostics.push(
      "check process termination was not confirmed; workspace lease retained",
    );
    run.report.evidence.complete = false;
    run.report.evidence.errors.push("check process termination not confirmed");
    run.finalizationError = "check process termination was not confirmed";
  } else {
    run.finalizationError = undefined;
  }
  if (!run.result) await cacheFinalResult(ports, taskId, run.run_id, "cancelled");
  else run.result.status = "cancelled";
  run.reportReady = true;
  if (drained && run.workspaceLease) {
    ports.verification.releaseWorkspace(run.workspaceLease);
    run.workspaceLease = undefined;
  }
  finalizeRunPersistence(ports, task, run);
}

export function resetRunObserversForTests(): void {
  observers.clear();
}
