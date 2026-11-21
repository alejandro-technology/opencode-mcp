/**
 * Use case: a task result and its execution report.
 *
 * Cache-first like the status use case, but never fills report defaults with
 * `not_requested`: an unfinished run without criteria reports `pending`. The
 * payload shape is frozen and deliberately differs from the status tool's.
 */
import { buildExecutionUsage } from "../../usage/domain/execution-usage.js";
import type { CachedTaskResult } from "../domain/cached-task-result.js";
import type { TaskObservationPart } from "../domain/observation.js";
import { sessionParts } from "../domain/observation.js";
import {
  buildProgress,
  CANCELLED_TASK_MESSAGE,
  deriveAssistantTurnStatus,
  EMPTY_TURN_MESSAGE,
  hasWork,
} from "../domain/status.js";
import type { TaskRunRecord } from "../domain/task-run.js";
import { error, result, type TaskToolOutcome } from "./outcome.js";
import type { ResolveTaskGateway, TaskRepository } from "./ports.js";

export interface GetTaskResultInput {
  task_id: string;
  run_id?: string;
}

export interface GetTaskResultPorts {
  registry: Pick<TaskRepository, "get">;
  resolveGateway: ResolveTaskGateway;
}

function joinText(parts: readonly TaskObservationPart[]): string {
  return parts
    .filter((part) => part.type === "text")
    .map((part) => (typeof part.text === "string" ? part.text : ""))
    .join("");
}

function reportFields(run: TaskRunRecord) {
  return {
    run_id: run.run_id,
    changes: run.report?.changes ?? [],
    verification: run.report?.verification ?? {
      state: run.reportReady ? "unavailable" : "pending",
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

export async function getTaskResult(
  ports: GetTaskResultPorts,
  input: GetTaskResultInput,
): Promise<TaskToolOutcome> {
  const { task_id, run_id } = input;
  const task = ports.registry.get(task_id);
  const run = task?.runs?.find((item) => item.run_id === (run_id ?? task.currentRunId));
  if (run_id && !run) return error({ task_id, run_id, status: "run_not_found" });
  if (run?.reportReady && run.result)
    return result({ ...run.result, workspace: task?.workspace, ...reportFields(run) });
  if (run_id && run_id !== task?.currentRunId && run)
    return result({
      task_id,
      workspace: task?.workspace,
      ...reportFields(run),
      status: run.executionState ?? "unavailable",
      result: null,
    });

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
        result: null,
        message: CANCELLED_TASK_MESSAGE,
        workspace: task.workspace,
        ...(run ? reportFields(run) : {}),
      });
    return error({
      task_id,
      status: "backend_unavailable",
      workspace: task.workspace,
      run_id: run?.run_id,
      ...(run?.report ? reportFields(run) : {}),
    });
  }

  try {
    const allEntries = await resolved.gateway.assistantEntries(resolved.sessionId);
    const entries = run
      ? allEntries.filter((item) => item.info.parentID === run.message_id)
      : allEntries;
    const entry = entries.at(-1);
    const usage = {
      captured_at: new Date().toISOString(),
      snapshot_kind: run?.reportReady
        ? ("run_finalization" as const)
        : ("live_observation" as const),
      report: buildExecutionUsage(allEntries, run?.message_id),
    };
    let payload: Record<string, unknown>;
    if (task?.cancelledAt !== undefined) {
      const text = joinText(entry?.parts ?? []);
      payload = {
        task_id,
        status: "cancelled",
        result: text === "" ? null : text,
        message: CANCELLED_TASK_MESSAGE,
        progress: buildProgress(entry?.parts ?? [], sessionParts(entries)),
        usage,
      };
    } else if (!entry) {
      payload = { task_id, status: "pending", result: null, usage };
    } else {
      const turn = deriveAssistantTurnStatus(entry);
      const progress = buildProgress(entry.parts, sessionParts(entries));
      if (turn.status === "running")
        payload = { task_id, status: turn.status, result: null, usage };
      else if (turn.status === "failed")
        payload = { task_id, status: turn.status, error: turn.error, result: null, usage };
      else if (turn.status === "empty" || !hasWork(entry.parts))
        payload = {
          task_id,
          status: "empty",
          result: null,
          message: EMPTY_TURN_MESSAGE,
          progress,
          usage,
        };
      else
        payload = {
          task_id,
          status: "completed",
          result: joinText(entry.parts),
          progress,
          usage,
        };
    }
    if (run?.reportReady) {
      run.usage ??= usage;
      payload = { ...payload, usage: run.usage };
      run.result = payload as CachedTaskResult;
      payload = { ...run.result, ...reportFields(run) };
    }
    return result({
      ...payload,
      workspace: task?.workspace,
      ...(run ? reportFields(run) : {}),
    });
  } catch (cause) {
    return error({
      task_id,
      run_id: run?.run_id,
      status: "error",
      workspace: task?.workspace,
      message: cause instanceof Error ? cause.message : String(cause),
      usage: {
        captured_at: new Date().toISOString(),
        snapshot_kind: "live_observation",
        report: null,
        diagnostic: `usage unavailable: ${cause instanceof Error ? cause.message : String(cause)}`,
      },
      ...(run?.report ? reportFields(run) : {}),
    });
  }
}
