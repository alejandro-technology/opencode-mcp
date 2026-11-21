import type { WorkspaceMetadata } from "../../workspaces/domain/workspace-metadata.js";
import type { TaskRunRecord } from "./task-run.js";

/**
 * Persisted task aggregate.
 *
 * Runtime-only flags such as the in-process dispatch reservation stay in the
 * legacy registry extension; see tasks/domain/task-run.ts for the same split on
 * runs.
 */
export interface TaskRecord {
  taskId: string;
  serverId: string;
  sessionId: string;
  /** Epoch ms when the task was started; used to detect tasks that never produced output. */
  createdAt?: number;
  /**
   * Epoch ms when the task was cancelled. Without it an aborted session whose
   * last assistant message carries a completed timestamp reports `completed`,
   * which is indistinguishable from a task that finished on its own.
   */
  cancelledAt?: number;
  /** Accepted prompt history; additive metadata for later reporting and usage. */
  runs?: TaskRunRecord[];
  /** Current run id, used to scope all lifecycle reads. */
  currentRunId?: string;
  /** Canonical directory inherited by the server process. */
  directory?: string;
  workspace?: WorkspaceMetadata;
  workspaceId?: string;
}

export type TaskDispatchSnapshot = {
  currentRunId?: string;
  createdAt?: number;
  cancelledAt?: number;
};
