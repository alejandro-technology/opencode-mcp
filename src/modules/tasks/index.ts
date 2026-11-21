/**
 * Public surface of the tasks module.
 *
 * Legacy consumers (src/index, modules/tools, modules/shared) import from this
 * facade rather than reaching into infrastructure, per the module-bound
 * guardrail. The single instances — the task hot-cache Map, the dispatch
 * leases — live in exactly one infrastructure module (`task-registry.ts`);
 * the application `TaskRepository` port is bound to it here.
 */
import type { TaskRepository } from "./application/ports.js";
import {
  acceptTaskRun,
  allTasks,
  getTask,
  markTaskCancelled,
  registerTask,
  releaseTaskDispatch,
  removeTask,
  reserveTaskDispatch,
  rollbackTaskRun,
  snapshotTaskDispatch,
  tasksForServer,
} from "./infrastructure/task-registry.js";

export type { TaskRepository } from "./application/ports.js";
export type {
  CachedTaskResult,
  TaskDispatchSnapshot,
  TaskRecord,
  TaskRunRecord,
} from "./infrastructure/task-registry.js";
export {
  acceptTaskRun,
  allTasks,
  getTask,
  markTaskCancelled,
  registerTask,
  releaseTaskDispatch,
  removeTask,
  reserveTaskDispatch,
  resetTaskRegistryForTests,
  rollbackTaskRun,
  snapshotTaskDispatch,
  tasksForServer,
} from "./infrastructure/task-registry.js";

/** The registry bound to its application port; seam for later phases. */
export const taskRepository: TaskRepository = {
  register: registerTask,
  get: getTask,
  tasksForServer,
  allTasks,
  markCancelled: markTaskCancelled,
  reserveDispatch: reserveTaskDispatch,
  releaseDispatch: releaseTaskDispatch,
  acceptRun: acceptTaskRun,
  snapshotDispatch: snapshotTaskDispatch,
  rollbackRun: rollbackTaskRun,
  remove: removeTask,
};
