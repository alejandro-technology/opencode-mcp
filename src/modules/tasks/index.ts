/**
 * Public surface of the tasks module.
 *
 * Consumers (src/index, the tool registry) import from this facade rather than
 * reaching into infrastructure, per the module-boundary guardrail. The single
 * instances — the task hot-cache Map, the dispatch leases, the run observers —
 * live in exactly one infrastructure module; the composition root
 * (`infrastructure/composition.ts`) binds the application ports to them.
 */

export { cancelTask } from "./application/cancel-task.js";
export { continueTask } from "./application/continue-task.js";
export type {
  DeriveTaskStatusDeps,
  DeriveTaskStatusOptions,
} from "./application/derive-status.js";
export { deriveTaskStatus, usageSnapshot } from "./application/derive-status.js";
export type {
  CancelTaskInput,
  CancelTaskPorts,
  ContinueTaskInput,
  ContinueTaskPorts,
  DispatchIdsPort,
  DispatchObserversPort,
  ParsedModel,
  PermissionScopesPort,
  PromptDispatchOutcome,
  PromptSessionGateway,
  ProviderCatalogEntry,
  ProvisionedRun,
  ResolveServerGateway,
  ResolveTaskGateway as ResolveTaskDispatchGateway,
  ServerReaderPort,
  StartTaskInput,
  StartTaskPorts,
  WorkspacesDispatchPort,
  WorkspaceVerificationPort,
} from "./application/dispatch-ports.js";
export type { GetTaskResultInput, GetTaskResultPorts } from "./application/get-task-result.js";
export { getTaskResult } from "./application/get-task-result.js";
export type { GetTaskStatusInput, GetTaskStatusPorts } from "./application/get-task-status.js";
export { getTaskStatus } from "./application/get-task-status.js";
export type { TaskToolOutcome } from "./application/outcome.js";
export { parseModel } from "./application/parse-model.js";
export type {
  ResolveTaskGateway,
  SessionStatus,
  TaskObservationGateway,
  TaskRepository,
} from "./application/ports.js";
export type {
  ObservedRun,
  ObservedTask,
  RunObserverPorts,
  RunObserverStore,
  RunStatePatch,
  UsageLedgerWrite,
} from "./application/run-observer.js";
export { startTask } from "./application/start-task.js";
export type { WaitForTasksInput, WaitForTasksPorts } from "./application/wait-for-tasks.js";
export { waitForTasks } from "./application/wait-for-tasks.js";
export type {
  TaskObservation,
  TaskObservationInfo,
  TaskObservationPart,
} from "./domain/observation.js";
export { entriesForRun, sessionParts } from "./domain/observation.js";
export type { TaskProgress, TaskStatus, TaskStatusResult } from "./domain/status.js";
export {
  buildProgress,
  CANCELLED_TASK_MESSAGE,
  clearProgressElapsed,
  deriveAssistantTurnStatus,
  EMPTY_TURN_MESSAGE,
  hasWork,
  isTerminalTaskStatus,
  PENDING_STALL_MS,
} from "./domain/status.js";
export { taskDispatchPorts, taskQueryPorts, taskRepository } from "./infrastructure/composition.js";
export {
  fetchAssistantEntries,
  observationGatewayForClient,
  resolveTaskGateway,
} from "./infrastructure/gateway.js";
export {
  claimRunFinalization,
  finishConfirmedCancellation,
  observeRun,
  persistRunState,
  resetRunObserversForTests,
  stopRunObservers,
  stopServerObservers,
  writeFinalizedRun,
} from "./infrastructure/run-observer.js";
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
export { registerOpencodeCancelTask } from "./presentation/mcp/cancel-task.js";
export { registerOpencodeContinueTask } from "./presentation/mcp/continue-task.js";
export { registerOpencodeGetTaskResult } from "./presentation/mcp/get-task-result.js";
export { registerOpencodeGetTaskStatus } from "./presentation/mcp/get-task-status.js";
export { registerOpencodeStartTask } from "./presentation/mcp/start-task.js";
export { registerOpencodeWaitForTask } from "./presentation/mcp/wait-for-task.js";
