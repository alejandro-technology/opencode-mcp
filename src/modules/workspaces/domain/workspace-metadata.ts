/**
 * Pure workspace descriptor shared by tasks, workspaces and persistence.
 *
 * Runtime workspace handles (Git runners, cleanup leases, symbols, controllers)
 * deliberately stay in the legacy workspace infrastructure.
 */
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
