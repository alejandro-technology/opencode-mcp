/**
 * Transitory re-export: the task registry moved to
 * `modules/tasks/infrastructure/task-registry.ts` in Fase 6A. Import the tasks
 * facade (`modules/tasks/index.ts`) directly; only consumers that cannot reach
 * it without creating a tasks<->workspaces module cycle (workspaces
 * composition) still resolve through here.
 */

export type {
  CachedTaskResult,
  TaskDispatchSnapshot,
  TaskRecord,
  TaskRunRecord,
} from "../tasks/index.js";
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
} from "../tasks/index.js";
