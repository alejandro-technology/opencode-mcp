/**
 * Pure cleanup decision rules: which task/run blocks a workspace cleanup and
 * how workspace errors map onto tool statuses.
 */
import { GitWorkspaceError } from "./git-workspace.js";

export type CleanupTaskRunView = {
  run_id: string;
  reportReady?: boolean;
  workspaceLease?: unknown;
  dispatchState?: string;
};

export type CleanupTaskView = {
  workspaceId?: string;
  runs?: CleanupTaskRunView[];
};

export type CleanupTaskRejection = {
  status: "workspace_ownership_mismatch" | "workspace_task_active";
  run_id?: string;
};

export function unfinishedRun(run: CleanupTaskRunView): boolean {
  return (
    !run.reportReady || run.workspaceLease !== undefined || run.dispatchState === "dispatching"
  );
}

export function checkCleanupTask(
  task: CleanupTaskView | undefined,
  workspaceId: string,
): CleanupTaskRejection | undefined {
  if (!task || task.workspaceId !== workspaceId) {
    return { status: "workspace_ownership_mismatch" };
  }
  const run = (task.runs ?? []).find(unfinishedRun);
  if (run) return { status: "workspace_task_active", run_id: run.run_id };
  return undefined;
}

export function cleanupStatusForError(error: unknown): string {
  return error instanceof GitWorkspaceError ? error.code : "cleanup_failed";
}
