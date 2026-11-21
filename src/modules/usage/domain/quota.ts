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
