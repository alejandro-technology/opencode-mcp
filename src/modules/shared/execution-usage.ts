import type { AssistantObservation } from "../platform/domain/assistant-observation.js";
import type {
  ExecutionUsageReport,
  UsageBreakdown,
  UsageMetric,
  UsageSummary,
} from "../usage/domain/usage.js";

export type {
  ExecutionUsageReport,
  ExecutionUsageSnapshot,
  UsageBreakdown,
  UsageMetric,
  UsageMetricName,
  UsageSummary,
} from "../usage/domain/usage.js";

type MetricKey = "input" | "output" | "reasoning" | "cache_read" | "cache_write" | "reported_cost";
type MessageInfo = AssistantObservation["info"];

const METRICS: readonly MetricKey[] = [
  "input",
  "output",
  "reasoning",
  "cache_read",
  "cache_write",
  "reported_cost",
];

function finiteMetric(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function metric(values: Array<number | null>): UsageMetric {
  let value: number | null = values.length === 0 ? null : 0;
  let missingMessages = 0;
  for (const item of values) {
    if (item === null) {
      missingMessages += 1;
      value = null;
    } else if (value !== null) {
      value += item;
    }
  }
  return {
    value,
    complete: missingMessages === 0 && values.length > 0,
    missing_messages: missingMessages,
  };
}

function metricValue(info: MessageInfo, key: MetricKey): number | null {
  if (key === "reported_cost") return finiteMetric(info.cost);
  const tokens = info.tokens;
  if (typeof tokens !== "object" || tokens === null) return null;
  const tokenFields = tokens as Record<string, unknown>;
  if (key === "cache_read" || key === "cache_write") {
    const cache = tokenFields.cache;
    return typeof cache === "object" && cache !== null
      ? finiteMetric((cache as Record<string, unknown>)[key === "cache_read" ? "read" : "write"])
      : null;
  }
  return finiteMetric(tokenFields[key]);
}

function summarize(entries: readonly AssistantObservation[]): UsageSummary {
  const unique = new Map<string, MessageInfo>();
  let anonymousIndex = 0;
  for (const entry of entries) {
    const info = entry.info;
    const id =
      typeof info.id === "string" && info.id.length > 0
        ? info.id
        : `__anonymous_${anonymousIndex++}`;
    unique.set(id, info);
  }
  const messages = [...unique.values()];
  const makeMetrics = (items: MessageInfo[]) =>
    Object.fromEntries(
      METRICS.map((key) => [key, metric(items.map((item) => metricValue(item, key)))]),
    ) as Pick<UsageSummary, MetricKey>;
  const groups = new Map<string, MessageInfo[]>();
  for (const item of messages) {
    const provider =
      typeof item.providerID === "string" && item.providerID ? item.providerID : null;
    const model = typeof item.modelID === "string" && item.modelID ? item.modelID : null;
    const key = JSON.stringify([provider, model]);
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  const breakdown: UsageBreakdown[] = [...groups.entries()].map(([key, items]) => {
    const [provider_id, model_id] = JSON.parse(key) as [string | null, string | null];
    return { provider_id, model_id, message_count: items.length, ...makeMetrics(items) };
  });
  return { message_count: messages.length, ...makeMetrics(messages), breakdown };
}

/** Aggregate only direct assistant-message INFO metrics; parts are deliberately ignored. */
export function buildExecutionUsage(
  entries: readonly AssistantObservation[],
  currentMessageID?: string | null,
): ExecutionUsageReport {
  const session = summarize(entries);
  const run =
    typeof currentMessageID === "string"
      ? summarize(entries.filter((entry) => entry.info.parentID === currentMessageID))
      : null;
  return {
    currency: null,
    cost_label: "reported_by_opencode_not_invoiced_cost",
    scope: {
      session_messages: "all_direct_assistant_messages_passed",
      run_messages: "direct_assistant_messages_parented_to_current_user_message",
      descendants_included: false,
      subagent_sessions_included: false,
    },
    run,
    session,
  };
}
