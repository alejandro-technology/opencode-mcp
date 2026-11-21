/**
 * Use case: manage an existing workspace — session association, task
 * association, dispatch counters and metadata lookup.
 *
 * The only cross-layer orchestration is session registration: it verifies the
 * workspace is active and owned by this process, that the server still
 * exists, and only then attaches the session and its permission scope.
 */
import type { WorkspaceMetadata } from "../domain/workspace-metadata.js";
import type { WorkspacePorts, WorkspaceStorePort } from "./ports.js";

export function registerWorkspaceSession(
  ports: WorkspacePorts,
  workspaceId: string,
  sessionId: string,
): boolean {
  const record = ports.store.activeRecord(workspaceId);
  if (!record) return false;
  const server = ports.permissions.getServer(record.serverId);
  if (!server) return false;
  ports.git.describe(record.handle);
  record.attachSession(sessionId);
  ports.permissions.registerSession(
    record.serverId,
    record.handle.executionDirectory,
    sessionId,
    server.permissionPolicy,
  );
  return true;
}

export function associateWorkspaceTask(
  store: WorkspaceStorePort,
  workspaceId: string,
  taskId: string,
): boolean {
  return store.associateTask(workspaceId, taskId);
}

export function workspaceTaskIds(store: WorkspaceStorePort, workspaceId: string): string[] {
  return store.taskIds(workspaceId);
}

export function acquireWorkspaceDispatch(
  store: WorkspaceStorePort,
  workspaceId: string | undefined,
): (() => void) | undefined {
  return store.acquireDispatch(workspaceId);
}

export function workspaceMetadataOf(
  store: WorkspaceStorePort,
  workspaceId: string,
): WorkspaceMetadata | undefined {
  return store.metadata(workspaceId);
}
