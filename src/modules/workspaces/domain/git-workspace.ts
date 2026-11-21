/**
 * Pure Git-workspace contracts: the runtime handle shape, runner boundary,
 * option payloads and the typed error model shared by the use cases, the Git
 * adapter and the cleanup decision rules.
 *
 * No Node, database or process access belongs in this layer.
 */
export type GitRunner = (cwd: string, args: string[]) => Promise<string>;

export type GitWorkspace = {
  id: string;
  sourceDirectory: string;
  repositoryDirectory: string;
  worktreeDirectory: string;
  executionDirectory: string;
  baseCommit: string;
  sourceDirty: boolean;
  managed: true;
};

export type CreateGitWorkspaceOptions = {
  baseRef?: string;
  serverId?: string;
  /** Internal test seam; production callers should use the managed cache parent. */
  workspaceParent?: string;
  /** Internal command boundary for deterministic failure-path tests. */
  gitRunner?: GitRunner;
  /** Internal executable override for testing missing-Git behavior. */
  gitExecutable?: string;
};

export type RemoveGitWorkspaceOptions = { discardChanges?: boolean };

export type GitWorkspaceErrorCode =
  | "git_unavailable"
  | "not_repository"
  | "invalid_base_ref"
  | "missing_execution_directory"
  | "provision_failed"
  | "not_owned"
  | "tampered"
  | "dirty"
  | "remove_failed";

export class GitWorkspaceError extends Error {
  constructor(
    public readonly code: GitWorkspaceErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "GitWorkspaceError";
  }
}
