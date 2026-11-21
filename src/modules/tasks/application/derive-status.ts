/**
 * Use case: derive the current status of a task by inspecting session busy
 * state and the assistant messages of its session. Shared by the status,
 * result and wait use cases so all of them use identical status derivation.
 */
import { buildExecutionUsage } from "../../usage/domain/execution-usage.js";
import type { ExecutionUsageSnapshot } from "../../usage/domain/usage.js";
import type { TaskObservation } from "../domain/observation.js";
import { entriesForRun } from "../domain/observation.js";
import {
  buildProgress,
  CANCELLED_TASK_MESSAGE,
  clearProgressElapsed,
  deriveAssistantTurnStatus,
  isTerminalTaskStatus,
  PENDING_STALL_MS,
  sessionParts,
  type TaskStatusResult,
} from "../domain/status.js";
import type { TaskObservationGateway, TaskRepository } from "./ports.js";

export interface DeriveTaskStatusOptions {
  includeProgress?: boolean;
  includeUsage?: boolean;
  usageMessageID?: string;
  signal?: AbortSignal;
}

export interface DeriveTaskStatusDeps {
  registry: Pick<TaskRepository, "get">;
  gateway: TaskObservationGateway;
}

export function usageSnapshot(
  entries: TaskObservation[] | null,
  currentMessageID: string | undefined,
  diagnostic?: string,
): ExecutionUsageSnapshot {
  return {
    captured_at: new Date().toISOString(),
    snapshot_kind: "live_observation",
    report: entries ? buildExecutionUsage(entries, currentMessageID) : null,
    ...(diagnostic ? { diagnostic } : {}),
  };
}

async function readObservedEntries(
  deps: DeriveTaskStatusDeps,
  sessionId: string,
  signal: AbortSignal | undefined,
  includeUsage: boolean,
): Promise<{ entries: TaskObservation[]; diagnostic?: string }> {
  try {
    return { entries: await deps.gateway.assistantEntries(sessionId, signal) };
  } catch (error) {
    if (!includeUsage) throw error;
    return {
      entries: [],
      diagnostic: `usage unavailable: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

export async function deriveTaskStatus(
  deps: DeriveTaskStatusDeps,
  sessionId: string,
  taskId: string,
  options?: DeriveTaskStatusOptions,
): Promise<TaskStatusResult> {
  const includeProgress = options?.includeProgress ?? false;
  const includeUsage = options?.includeUsage ?? false;
  const signal = options?.signal;

  // Cancellation wins over everything else: an aborted session keeps its
  // completed timestamp, so any later check would call it `completed`.
  const task = deps.registry.get(taskId);
  const currentRun = task?.runs?.find((item) => item.run_id === task.currentRunId);
  const usageMessageID = options?.usageMessageID ?? currentRun?.message_id;
  const progressScope = currentRun?.run_id ?? taskId;
  if (task?.cancelledAt !== undefined || currentRun?.cancelledAt !== undefined) {
    const observed =
      includeProgress || includeUsage
        ? await readObservedEntries(deps, sessionId, signal, includeUsage)
        : { entries: [] as TaskObservation[] };
    const allEntries = observed.entries;
    const entries = includeProgress ? entriesForRun(allEntries, currentRun?.message_id) : [];
    const latest = entries.at(-1);
    clearProgressElapsed(progressScope);
    return {
      task_id: taskId,
      status: "cancelled",
      error: CANCELLED_TASK_MESSAGE,
      progress: latest
        ? buildProgress(latest.parts, sessionParts(entries), progressScope)
        : undefined,
      ...(includeUsage
        ? {
            usage: usageSnapshot(
              observed.diagnostic ? null : allEntries,
              usageMessageID,
              observed.diagnostic,
            ),
          }
        : {}),
    };
  }

  // The status map only lists sessions that are actively working.
  const sessionStatus = await deps.gateway.sessionStatus(sessionId, signal);
  if (sessionStatus?.type === "busy" || sessionStatus?.type === "retry") {
    if (includeProgress || includeUsage) {
      const observed = await readObservedEntries(deps, sessionId, signal, includeUsage);
      const allEntries = observed.entries;
      const entries = includeProgress ? entriesForRun(allEntries, currentRun?.message_id) : [];
      const latest = entries.at(-1);
      return {
        task_id: taskId,
        status: "running",
        progress: latest
          ? buildProgress(latest.parts, sessionParts(entries), progressScope)
          : undefined,
        ...(includeUsage
          ? {
              usage: usageSnapshot(
                observed.diagnostic ? null : allEntries,
                usageMessageID,
                observed.diagnostic,
              ),
            }
          : {}),
      };
    }
    return { task_id: taskId, status: "running" };
  }

  // Not busy: inspect the last assistant message to tell pending from done.
  const allEntries = await deps.gateway.assistantEntries(sessionId, signal);
  const entries = entriesForRun(allEntries, currentRun?.message_id);
  const usage = includeUsage ? usageSnapshot(allEntries, usageMessageID) : undefined;
  const entry = entries.at(-1);
  if (!entry) {
    // Idle session with no assistant output: either the prompt was just accepted,
    // or it was silently rejected (fire-and-forget) and will never run. Past the
    // stall window, report failure instead of leaving the task pending forever.
    if (task?.createdAt !== undefined && Date.now() - task.createdAt > PENDING_STALL_MS) {
      clearProgressElapsed(progressScope);
      return {
        task_id: taskId,
        status: "failed",
        error:
          "task produced no output after starting; the prompt was likely rejected (e.g. invalid model or agent)",
        ...(usage ? { usage } : {}),
      };
    }
    return { task_id: taskId, status: "pending", ...(usage ? { usage } : {}) };
  }
  const turn = deriveAssistantTurnStatus(entry);
  if (isTerminalTaskStatus(turn.status)) clearProgressElapsed(progressScope);
  return {
    task_id: taskId,
    ...turn,
    progress: includeProgress
      ? buildProgress(entry.parts, sessionParts(entries), progressScope)
      : undefined,
    ...(usage ? { usage } : {}),
  };
}
