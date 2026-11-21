/** Composition of the tasks module: ports bound to their infrastructure. */

import {
  getServer,
  registerPermissionSession,
  unregisterPermissionSession,
} from "../../servers/index.js";
import { captureWorkspace, releaseWorkspace, reserveWorkspace } from "../../verification/index.js";
import {
  acquireManagedWorkspaceDispatch,
  associateManagedWorkspaceTask,
  createManagedWorkspace,
  registerManagedWorkspaceSession,
  sharedWorkspaceMetadata,
} from "../../workspaces/index.js";
import type {
  CancelTaskPorts,
  ContinueTaskPorts,
  StartTaskPorts,
} from "../application/dispatch-ports.js";
import type { GetTaskResultPorts } from "../application/get-task-result.js";
import type { GetTaskStatusPorts } from "../application/get-task-status.js";
import type { TaskRepository } from "../application/ports.js";
import type { WaitForTasksPorts } from "../application/wait-for-tasks.js";
import {
  dispatchIds,
  resolveServerSessionGateway,
  resolveSourceDirectory,
  resolveTaskSessionGateway,
} from "./dispatch-gateway.js";
import { resolveTaskGateway } from "./gateway.js";
import { finishConfirmedCancellation, observeRun } from "./run-observer.js";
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

/** Ports bound for the command use cases; presentation adapters pass these. */
export const taskDispatchPorts: StartTaskPorts & ContinueTaskPorts & CancelTaskPorts = {
  registry: taskRepository,
  servers: { getServer, resolveGateway: resolveServerSessionGateway },
  permissions: {
    registerSession: registerPermissionSession,
    unregisterSession: unregisterPermissionSession,
  },
  workspaces: {
    createManagedWorkspace,
    sharedWorkspaceMetadata,
    acquireDispatch: acquireManagedWorkspaceDispatch,
    registerWorkspaceSession: registerManagedWorkspaceSession,
    associateWorkspaceTask: associateManagedWorkspaceTask,
  },
  verification: {
    resolveSourceDirectory,
    reserveWorkspace,
    releaseWorkspace,
    captureBaseline: captureWorkspace,
  },
  ids: dispatchIds,
  observers: { observeRun, finishConfirmedCancellation },
  resolveTaskGateway: resolveTaskSessionGateway,
};
