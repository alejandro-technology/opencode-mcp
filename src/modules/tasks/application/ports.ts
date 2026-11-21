/**
 * Ports of the tasks application layer.
 *
 * The registry port speaks only the persisted task aggregate from
 * `../domain/`; the in-memory runtime resources (dispatch leases, abort
 * controllers, workspace leases) stay behind it in the infrastructure
 * registry. Bound to the legacy registry in the module facade
 * (`../index.ts`), the module composition root.
 */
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
