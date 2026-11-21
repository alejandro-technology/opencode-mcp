/**
 * Ports of the tasks application layer.
 *
 * The registry port speaks only the persisted task aggregate from
 * `../domain/`; the in-memory runtime resources (dispatch leases, abort
 * controllers, workspace leases) stay behind it in the infrastructure
 * registry. Bound to the legacy registry in the module facade
 * (`../index.ts`), the module composition root.
 */

import type { TaskObservation } from "../domain/observation.js";
import type { TaskDispatchSnapshot, TaskRecord } from "../domain/task.js";
import type { TaskRunRecord } from "../domain/task-run.js";

/**
 * Port: durable task/run state — registration, lookup, cancellation stamping,
 * dispatch leases, run acceptance/rollback and removal. The single hot-cache
 * Map and the SQLite hydration live behind this port.
 */
export interface TaskRepository {
  register(task: TaskRecord): void;
  get(taskId: string): TaskRecord | undefined;
  tasksForServer(serverId: string): TaskRecord[];
  allTasks(): TaskRecord[];
  /** Stamp a cancellation; no-op for an unknown id. */
  markCancelled(taskId: string, at?: number): void;
  /** Claim the dispatch reservation; false while another live owner holds it. */
  reserveDispatch(taskId: string): boolean;
  releaseDispatch(taskId: string): void;
  acceptRun(taskId: string, run: TaskRunRecord): void;
  snapshotDispatch(taskId: string): TaskDispatchSnapshot | undefined;
  /** Undo a provisional run, restoring the pre-dispatch snapshot. */
  rollbackRun(taskId: string, runId: string, previous: TaskDispatchSnapshot | undefined): void;
  /** Drop the task row, leases and runtime resources unless dispatching. */
  remove(taskId: string): void;
}

/** Busy/retry state of one session, as the OpenCode status endpoint reports it. */
export type SessionStatus = { type?: string };

/**
 * Port: reads the live assistant observation surface of an OpenCode session.
 * Implemented by the infrastructure SDK adapter; the session is fixed by the
 * caller (usually resolved through the task registry first).
 */
export interface TaskObservationGateway {
  /** The session's entry in the busy map, or undefined when idle/unknown. */
  sessionStatus(sessionId: string, signal?: AbortSignal): Promise<SessionStatus | undefined>;
  /** Every assistant message (with its parts) for a session, oldest first. */
  assistantEntries(sessionId: string, signal?: AbortSignal): Promise<TaskObservation[]>;
}

/** Resolve a task id to its session id and a gateway bound to its client. */
export type ResolveTaskGateway = (
  taskId: string,
) => { sessionId: string; gateway: TaskObservationGateway } | undefined;

/** Aggregate direct assistant-message metrics into a session/run usage report. */
export type BuildExecutionUsage = (
  entries: readonly TaskObservation[],
  currentMessageID?: string | null,
) => import("../../usage/domain/usage.js").ExecutionUsageReport;
