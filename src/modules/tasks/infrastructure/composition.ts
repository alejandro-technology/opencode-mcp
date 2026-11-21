/** Composition of the tasks module: ports bound to their infrastructure. */

import type { GetTaskResultPorts } from "../application/get-task-result.js";
import type { GetTaskStatusPorts } from "../application/get-task-status.js";
import type { TaskRepository } from "../application/ports.js";
import type { WaitForTasksPorts } from "../application/wait-for-tasks.js";
import { resolveTaskGateway } from "./gateway.js";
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
} from "./task-registry.js";

/** The registry bound to its application port. */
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

/** Ports bound for the query use cases; presentation adapters pass these. */
export const taskQueryPorts: GetTaskStatusPorts & GetTaskResultPorts & WaitForTasksPorts = {
  registry: taskRepository,
  resolveGateway: resolveTaskGateway,
};
