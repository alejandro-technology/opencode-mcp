import type { ExecutionUsageSnapshot } from "../../usage/domain/usage.js";

/** Serialized task result cached for repeat reads (persisted as JSON). */
export type CachedTaskResult = {
  task_id: string;
  run_id: string;
  status: string;
  result: string | null;
  error?: string;
  message?: string;
  usage?: ExecutionUsageSnapshot;
  progress?: {
    text_snippet: string;
    tool_calls_completed: number;
    mutating_tool_calls?: number;
    files_touched?: string[];
    current_tool?: string;
    current_tool_status?: string;
  };
};
