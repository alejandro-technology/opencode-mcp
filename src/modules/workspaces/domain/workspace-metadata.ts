/**
 * Pure workspace descriptor shared by tasks, workspaces and persistence, plus
 * the pure mappers from runtime handles to descriptor payloads.
 *
 * Runtime workspace handles (Git runners, cleanup leases, symbols, controllers)
 * live in the workspaces infrastructure, never in this layer.
 */
import type { GitWorkspace } from "./git-workspace.js";

export type WorkspaceMetadata = {
  workspace_id?: string;
  mode: "shared" | "worktree";
  source_directory: string;
  execution_directory: string;
  managed: boolean;
  base_commit?: string;
  source_dirty?: boolean;
  state?: "active" | "removed";
};

export function sharedWorkspaceMetadata(directory: string): WorkspaceMetadata {
  return {
    mode: "shared",
    source_directory: directory,
    execution_directory: directory,
    managed: false,
    state: "active",
  };
}

export function workspaceMetadataFromHandle(
  handle: GitWorkspace,
  state: "active" | "removed",
): WorkspaceMetadata {
  return {
    workspace_id: handle.id,
    mode: "worktree",
    source_directory: handle.sourceDirectory,
    execution_directory: handle.executionDirectory,
    managed: true,
    base_commit: handle.baseCommit,
    source_dirty: handle.sourceDirty,
    state,
  };
}
