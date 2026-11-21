/**
 * Composition root of the workspaces module.
 *
 * The only place where application use cases are wired to concrete
 * infrastructure. It binds the task-registry functions as the
 * cleanup task port — that dependency stays out of the application layer. The
 * import resolves through the transitory `shared/task-registry` re-export
 * shim (the registry itself lives in `modules/tasks/infrastructure` since
 * Fase 6A): importing the tasks facade from here would create a
 * tasks<->workspaces module cycle, which the Fase 0 guardrail forbids.
 */
import {
  getServer,
  registerPermissionSession,
  stopPermissionScope,
  unregisterPermissionSession,
} from "../servers/index.js";
import { getTask, releaseTaskDispatch, reserveTaskDispatch } from "../shared/task-registry.js";
import {
  type CleanupWorkspaceInput,
  type CleanupWorkspaceOutcome,
  cleanupWorkspace as cleanupWorkspaceUseCase,
  removeWorkspace as removeWorkspaceUseCase,
} from "./application/cleanup-workspace.js";
import { createWorkspace as createWorkspaceUseCase } from "./application/create-workspace.js";
import type { WorkspacePorts } from "./application/ports.js";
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
 * Wired cleanup task port; exported for direct branch coverage in tests.
 *
 * The task-registry functions are dereferenced lazily: since Fase 6C the tasks
 * composition binds its workspace ports through this facade, so evaluation can
 * reach here while the tasks facade is still mid-cycle; live bindings are
 * resolved at call time instead of being captured eagerly.
 */
export const cleanupTaskRegistry = {
  reserveDispatch: (taskId: string) => reserveTaskDispatch(taskId),
  releaseDispatch: (taskId: string) => releaseTaskDispatch(taskId),
  get: (taskId: string) => getTask(taskId),
  setWorkspace: (taskId: string, metadata: WorkspaceMetadata | undefined) => {
    const task = getTask(taskId);
    if (task && metadata) task.workspace = metadata;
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
