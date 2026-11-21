/**
 * Composition root of the workspaces module.
 *
 * The only place where application use cases are wired to concrete
 * infrastructure. It binds the cleanup task port through `bindCleanupTaskPort`
 * — that dependency stays out of the application layer. The tasks composition
 * (`modules/tasks/infrastructure/composition.ts`) performs the binding at
 * import time: importing the tasks facade from here would create a
 * tasks<->workspaces module cycle, which the Fase 0 guardrail forbids.
 */
import {
  getServer,
  registerPermissionSession,
  stopPermissionScope,
  unregisterPermissionSession,
} from "../servers/index.js";
import {
  type CleanupWorkspaceInput,
  type CleanupWorkspaceOutcome,
  cleanupWorkspace as cleanupWorkspaceUseCase,
  removeWorkspace as removeWorkspaceUseCase,
} from "./application/cleanup-workspace.js";
import { createWorkspace as createWorkspaceUseCase } from "./application/create-workspace.js";
import type { CleanupTaskRegistryPort, WorkspacePorts } from "./application/ports.js";
import {
  acquireWorkspaceDispatch,
  associateWorkspaceTask,
  registerWorkspaceSession,
  workspaceMetadataOf,
  workspaceTaskIds,
} from "./application/workspace-lifecycle.js";
import type { WorkspaceMetadata } from "./domain/workspace-metadata.js";
import { gitWorktreeAdapter, resetGitWorkspaceForTests } from "./infrastructure/git-worktree.js";
import {
  releaseWorkspaceCleanup,
  reserveWorkspaceCleanup,
  resetWorkspaceManagerForTests,
  workspaceStore,
} from "./infrastructure/workspace-registry.js";

const workspacePorts: WorkspacePorts = {
  git: gitWorktreeAdapter,
  store: workspaceStore,
  permissions: {
    getServer,
    registerSession: registerPermissionSession,
    unregisterSessions: (serverId, executionDirectory, sessionIds) => {
      for (const sessionId of sessionIds) {
        unregisterPermissionSession(serverId, executionDirectory, sessionId);
      }
    },
    stopScope: stopPermissionScope,
  },
};

/**
 * Bound cleanup task port; the tasks composition binds it at import time via
 * `bindCleanupTaskPort` (see the module doc comment for the cycle rationale).
 */
let cleanupTaskPort: CleanupTaskRegistryPort = undefined as unknown as CleanupTaskRegistryPort;

export function bindCleanupTaskPort(port: CleanupTaskRegistryPort): void {
  cleanupTaskPort = port;
}

/**
 * Cleanup task port forwarded to the cleanup use case; exported for direct
 * branch coverage in tests. Every call goes through the bound port so the
 * live task-registry functions are resolved at call time.
 */
export const cleanupTaskRegistry: CleanupTaskRegistryPort = {
  reserveDispatch: (taskId: string) => cleanupTaskPort.reserveDispatch(taskId),
  releaseDispatch: (taskId: string) => cleanupTaskPort.releaseDispatch(taskId),
  get: (taskId: string) => cleanupTaskPort.get(taskId),
  setWorkspace: (taskId: string, metadata: WorkspaceMetadata | undefined) => {
    cleanupTaskPort.setWorkspace(taskId, metadata);
  },
};

export function createManagedWorkspace(
  serverId: string,
  sourceDirectory: string,
  baseRef?: string,
): Promise<WorkspaceMetadata> {
  return createWorkspaceUseCase(workspacePorts, serverId, sourceDirectory, baseRef);
}

export function registerManagedWorkspaceSession(workspaceId: string, sessionId: string): boolean {
  return registerWorkspaceSession(workspacePorts, workspaceId, sessionId);
}

export function associateManagedWorkspaceTask(workspaceId: string, taskId: string): boolean {
  return associateWorkspaceTask(workspaceStore, workspaceId, taskId);
}

export function managedWorkspaceTaskIds(workspaceId: string): string[] {
  return workspaceTaskIds(workspaceStore, workspaceId);
}

export function acquireManagedWorkspaceDispatch(
  workspaceId: string | undefined,
): (() => void) | undefined {
  return acquireWorkspaceDispatch(workspaceStore, workspaceId);
}

export function workspaceMetadata(workspaceId: string) {
  return workspaceMetadataOf(workspaceStore, workspaceId);
}

export function reserveManagedWorkspaceCleanup(workspaceId: string) {
  return reserveWorkspaceCleanup(workspaceId);
}

export function releaseManagedWorkspaceCleanup(workspaceId: string): void {
  releaseWorkspaceCleanup(workspaceId);
}

export function removeManagedWorkspace(
  workspaceId: string,
  discardChanges: boolean,
): Promise<void> {
  return removeWorkspaceUseCase(workspacePorts, workspaceId, discardChanges);
}

export function cleanupWorkspace(input: CleanupWorkspaceInput): Promise<CleanupWorkspaceOutcome> {
  return cleanupWorkspaceUseCase({ ...workspacePorts, tasks: cleanupTaskRegistry }, input);
}

export type { CleanupWorkspaceInput, CleanupWorkspaceOutcome };
export { resetGitWorkspaceForTests, resetWorkspaceManagerForTests };
