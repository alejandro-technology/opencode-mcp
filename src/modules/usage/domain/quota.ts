/** Pure OpenCode Go plan/allowance and per-model quota contracts. */
export type GoPlanId = "go" | "go-plus" | "go-teams";

export type AllowanceWindow = {
  /** Allowance dollars already consumed inside the current window. */
  used: number;
  /** Allowance dollars the current window grants in total. */
  limit: number;
  /** ISO timestamp of when the window opened, when the API reports one. */
  startsAt: string | null;
  /** ISO timestamp of when the window resets. */
  resetsAt: string;
};

export type AllowanceMeters = {
  fiveHour: AllowanceWindow | null;
  week: AllowanceWindow | null;
  month: AllowanceWindow | null;
};

/** How costly one request is against the shared allowance, cheapest first. */
export type QuotaTier = "high-volume" | "free" | "balanced" | "scarce";

export type ModelQuota = {
  /** Model id as the Go catalog and the `opencode-go` provider spell it. */
  model: string;
  /** Allowance dollars a month of typical exclusive use consumes, per plan; `null` for free models. */
  monthlyUsage: { go: number | null; goPlus: number | null; goTeams: number | null } | null;
  /** Real token price, USD per 1M input tokens. */
  inputPerMTok: number | null;
  /** Real token price, USD per 1M output tokens. */
  outputPerMTok: number | null;
  tier: QuotaTier | null;
};

export type UsageLimits = {
  source: string;
  /** ISO timestamp of the fetch that produced this snapshot. */
  fetchedAt: string;
  plan: GoPlanId | null;
  allowance: AllowanceMeters | null;
  /** Why the meters are absent, so callers can tell the user what to fix. */
  allowanceReason: string | null;
  models: ModelQuota[];
};

/** Output price (USD per 1M tokens) at or below which a model is a workhorse. */
export const HIGH_VOLUME_MAX_OUTPUT = 0.75;
/** Output price at or below which a model is standard rather than scarce. */
const BALANCED_MAX_OUTPUT = 3;

/**
 * Bucket a model by its real output token price. Thresholds live here only.
 * Returns `null` when the catalog lists no prices for the model.
 */
export function quotaTier(prices: {
  input: number | null;
  output: number | null;
}): QuotaTier | null {
  const output = prices.output ?? prices.input;
  if (output === null) return null;
  if (prices.input === 0 && prices.output === 0) return "free";
  if (output <= HIGH_VOLUME_MAX_OUTPUT) return "high-volume";
  if (output <= BALANCED_MAX_OUTPUT) return "balanced";
  return "scarce";
}

/**
 * Index the snapshot by exact model id: the Go catalog ids are the same ids an
 * OpenCode server reports for the `opencode-go` provider (e.g.
 * `glm-5.3-flash`). Ids with no row (models on other providers) are simply
 * absent, which callers report as "no published quota".
 */
export function quotaByModelId(limits: UsageLimits): Map<string, ModelQuota> {
  const index = new Map<string, ModelQuota>();
  for (const model of limits.models) {
    index.set(model.model, model);
  }
  return index;
}
