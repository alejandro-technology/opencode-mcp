/** Pure direct-message usage contracts produced from assistant observations. */
export type UsageMetricName =
  | "input"
  | "output"
  | "reasoning"
  | "cache_read"
  | "cache_write"
  | "reported_cost";

export type UsageMetric = {
  value: number | null;
  complete: boolean;
  missing_messages: number;
};

export type UsageBreakdown = {
  provider_id: string | null;
  model_id: string | null;
  message_count: number;
  input: UsageMetric;
  output: UsageMetric;
  reasoning: UsageMetric;
  cache_read: UsageMetric;
  cache_write: UsageMetric;
  reported_cost: UsageMetric;
};

export type UsageSummary = {
  message_count: number;
  input: UsageMetric;
  output: UsageMetric;
  reasoning: UsageMetric;
  cache_read: UsageMetric;
  cache_write: UsageMetric;
  reported_cost: UsageMetric;
  breakdown: UsageBreakdown[];
};

export type ExecutionUsageReport = {
  currency: null;
  cost_label: "reported_by_opencode_not_invoiced_cost";
  scope: {
    session_messages: "all_direct_assistant_messages_passed";
    run_messages: "direct_assistant_messages_parented_to_current_user_message";
    descendants_included: false;
    subagent_sessions_included: false;
  };
  run: UsageSummary | null;
  session: UsageSummary;
};

export type ExecutionUsageSnapshot = {
  captured_at: string;
  snapshot_kind: "live_observation" | "run_finalization";
  /** Null when the SDK message snapshot could not be fetched. */
  report: ExecutionUsageReport | null;
  diagnostic?: string;
};
