/**
 * Use case: clean up a managed workspace.
 *
 * Validates task ownership and run finalization through the task-registry
 * port, holds whole-workspace cleanup leases against new dispatches, removes
 * the Git worktree through the Git adapter and unregisters permission scopes
 * only after a confirmed removal.
 */
import { checkCleanupTask, cleanupStatusForError } from "../domain/cleanup-decision.js";
import type { WorkspaceMetadata } from "../domain/workspace-metadata.js";
import type {
  CleanupTaskRegistryPort,
  GitWorkspacePort,
  WorkspacePermissionsPort,
  WorkspaceStorePort,
} from "./ports.js";

export type CleanupWorkspaceInput = {
  workspace_id: string;
  discard_changes?: boolean;
};

export type CleanupWorkspaceOutcome =
  | { kind: "removed"; workspace: WorkspaceMetadata | undefined }
  | { kind: "error"; status: string; message?: string; task_id?: string; run_id?: string };

export type CleanupWorkspacePorts = {
  git: GitWorkspacePort;
  store: WorkspaceStorePort;
  permissions: WorkspacePermissionsPort;
  tasks: CleanupTaskRegistryPort;
};

/**
 * Remove an already-reserved workspace. Requires the cleanup lease to still
 * be held. Finalizes the removal immediately after the worktree itself was
 * removed, then unregisters the associated sessions' permission scopes; a
 * later scope failure can no longer leave the in-memory record active while
 * the durable row is already removed.
 */
export async function removeWorkspace(
  ports: {
    git: GitWorkspacePort;
    store: WorkspaceStorePort;
    permissions: WorkspacePermissionsPort;
  },
  workspaceId: string,
  discardChanges: boolean,
): Promise<void> {
  const reservation = ports.store.requireCleanupReservation(workspaceId);
  await ports.git.remove(reservation.handle, { discardChanges });
  reservation.finalize();
  ports.permissions.unregisterSessions(
    reservation.serverId,
    reservation.executionDirectory,
    reservation.sessionIds,
  );
  ports.permissions.stopScope(reservation.serverId, reservation.executionDirectory);
}

export async function cleanupWorkspace(
  ports: CleanupWorkspacePorts,
  input: CleanupWorkspaceInput,
): Promise<CleanupWorkspaceOutcome> {
  const workspaceId = input.workspace_id;
  const initial = ports.store.metadata(workspaceId);
  if (!initial) return { kind: "error", status: "workspace_not_found" };
  if (initial.state === "removed") {
    return { kind: "removed", workspace: initial };
  }

  const taskIds = ports.store.taskIds(workspaceId);
  const reserved: string[] = [];
  for (const taskId of taskIds) {
    if (!ports.tasks.reserveDispatch(taskId)) {
      for (const held of reserved) ports.tasks.releaseDispatch(held);
      return { kind: "error", status: "dispatch_in_progress" };
    }
    reserved.push(taskId);
  }

  const cleanup = ports.store.reserveCleanup(workspaceId);
  if (!cleanup) {
    for (const held of reserved) ports.tasks.releaseDispatch(held);
    return { kind: "error", status: "workspace_busy" };
  }

  try {
    for (const taskId of taskIds) {
      const rejection = checkCleanupTask(ports.tasks.get(taskId), workspaceId);
      if (rejection) {
        if (rejection.status === "workspace_ownership_mismatch") {
          return { kind: "error", status: rejection.status };
        }
        return {
          kind: "error",
          status: rejection.status,
          task_id: taskId,
          run_id: rejection.run_id,
        };
      }
    }

    await removeWorkspace(ports, workspaceId, input.discard_changes ?? false);
    const removed = ports.store.metadata(workspaceId);
    for (const taskId of taskIds) ports.tasks.setWorkspace(taskId, removed);
    return { kind: "removed", workspace: removed };
  } catch (error) {
    return {
      kind: "error",
      status: cleanupStatusForError(error),
      message: error instanceof Error ? error.message : String(error),
    };
  } finally {
    ports.store.releaseCleanup(workspaceId);
    for (const taskId of reserved) ports.tasks.releaseDispatch(taskId);
  }
}
