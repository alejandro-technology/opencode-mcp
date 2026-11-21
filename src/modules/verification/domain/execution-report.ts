/**
 * Pure verification/report contracts.
 *
 * WorkspaceSnapshot keeps its file hashes in an in-memory Map, so it is not
 * JSON-serializable as-is; persistence flattens it into workspace_baselines
 * rows. No Node, database, or process access belongs in this layer.
 */
export type ExpectedChange = { path: string; change: "created" | "modified" | "deleted" };
export type VerificationCheck = {
  executable: string;
  argv: string[];
  cwd?: string;
  timeout_ms?: number;
};
export type WorkspaceSnapshot = { root: string; files: Map<string, string> };
export type FileChange = ExpectedChange & { evidence: "workspace_delta" };
export type VerificationState =
  | "not_requested"
  | "pending"
  | "running"
  | "passed"
  | "failed"
  | "unavailable"
  | "cancelled";
export type CheckResult = {
  executable: string;
  argv: string[];
  exit_code: number | null;
  /** Signal name as reported by the OS; `null` persists as JSON `null`. */
  signal: string | null;
  duration_ms: number;
  stdout: string;
  stderr: string;
  stdout_truncated: boolean;
  stderr_truncated: boolean;
  timed_out?: boolean;
  termination_confirmed?: boolean;
  error?: string;
};
export type ExecutionReport = {
  changes: FileChange[];
  verification: { state: VerificationState; checks: CheckResult[]; execution_state?: string };
  diagnostics: string[];
  evidence: {
    source: "workspace_delta";
    inventory_scope:
      | "recursive_except_git_node_modules_and_generated_build_dirs_plus_explicit_paths"
      | "recursive_except_git_and_node_modules_plus_explicit_paths";
    complete: boolean;
    errors: string[];
    attribution: "uncertain_shared_workspace";
  };
};
