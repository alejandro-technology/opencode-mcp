/**
 * Ports of the workspaces application layer.
 *
 * The use cases depend only on these interfaces; the composition root binds
 * them to the Git-worktree adapter, the SQLite-backed workspace registry, the
 * servers module permission scope functions and the legacy task registry.
 */
import type { ExternalDirectoryPolicy } from "../../servers/domain/permissions.js";
import type { CleanupTaskView } from "../domain/cleanup-decision.js";
import type {
  CreateGitWorkspaceOptions,
  GitWorkspace,
  RemoveGitWorkspaceOptions,
} from "../domain/git-workspace.js";
import type { WorkspaceMetadata } from "../domain/workspace-metadata.js";

/** Port: real Git worktree execution (create, ownership describe, remove). */
export interface GitWorkspacePort {
  create(sourcePath: string, options?: CreateGitWorkspaceOptions): Promise<GitWorkspace>;
  describe(handle: GitWorkspace): GitWorkspace;
  remove(handle: GitWorkspace, options?: RemoveGitWorkspaceOptions): Promise<{ status: "removed" }>;
}

/** A registered managed workspace as seen by the application layer. */
export type WorkspaceRecordView = {
  serverId: string;
  handle: GitWorkspace;
  /** Attach a session to the record this view was derived from. */
  attachSession(sessionId: string): void;
};

/** Everything needed to complete or undo a reserved workspace cleanup. */
export type CleanupReservation = {
  handle: GitWorkspace;
  taskIds: string[];
  serverId: string;
  executionDirectory: string;
  sessionIds: string[];
  /** Mark the record this reservation was derived from as removed. */
  finalize(): void;
};

/**
 * Port: durable workspace state — persistence, task/session association,
 * dispatch counters and cleanup leases. The single records map lives behind
 * this port in the infrastructure layer.
 */
export interface WorkspaceStorePort {
  register(handle: GitWorkspace, serverId: string): void;
  metadata(workspaceId: string): WorkspaceMetadata | undefined;
  taskIds(workspaceId: string): string[];
  associateTask(workspaceId: string, taskId: string): boolean;
  activeRecord(workspaceId: string): WorkspaceRecordView | undefined;
  acquireDispatch(workspaceId: string | undefined): (() => void) | undefined;
  reserveCleanup(workspaceId: string): CleanupReservation | undefined;
  releaseCleanup(workspaceId: string): void;
  /** Throws when no cleanup lease is held for this workspace. */
  requireCleanupReservation(workspaceId: string): CleanupReservation;
}

/**
 * Port: permission scopes routed by server, directory and session. Backed by
 * the servers module facade; kept as a port so the use cases stay decoupled.
 */
export interface WorkspacePermissionsPort {
  getServer(serverId: string): { permissionPolicy?: ExternalDirectoryPolicy } | undefined;
  registerSession(
    serverId: string,
    executionDirectory: string,
    sessionId: string,
    policy?: ExternalDirectoryPolicy,
  ): void;
  unregisterSessions(
    serverId: string,
    executionDirectory: string,
    sessionIds: readonly string[],
  ): void;
  stopScope(serverId: string, executionDirectory: string): void;
}

/** Port: task registry seam for cleanup validations, bound via bindCleanupTaskPort. */
export interface CleanupTaskRegistryPort {
  reserveDispatch(taskId: string): boolean;
  releaseDispatch(taskId: string): void;
  get(taskId: string): CleanupTaskView | undefined;
  setWorkspace(taskId: string, metadata: WorkspaceMetadata | undefined): void;
}

/** Complete port bundle for the workspace lifecycle use cases. */
export interface WorkspacePorts {
  git: GitWorkspacePort;
  store: WorkspaceStorePort;
  permissions: WorkspacePermissionsPort;
}
