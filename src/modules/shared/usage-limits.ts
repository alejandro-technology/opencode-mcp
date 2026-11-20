import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { getDb } from "./db/index.js";
import { quotaSnapshots } from "./db/schema.js";

/** Live subscription status: the plan and the real shared-allowance meters. */
export const STATUS_URL = "https://opencode.ai/console/api/go/status";
/** Public model catalog: per-plan monthly usage and real token prices. */
export const MODELS_URL = "https://opencode.ai/inference/go/v1/models";
/** Citation shown wherever the snapshot is rendered. */
export const USAGE_LIMITS_SOURCE_URL = STATUS_URL;

/**
 * The meters are live numbers that move with every request, so a fresh
 * snapshot is only trusted for a minute. `OPENCODE_MCP_LIMITS_TTL_MS`
 * overrides the default.
 */
const DEFAULT_TTL_MS = 60_000;
const FETCH_TIMEOUT_MS = 10_000;
const CACHE_FILE_NAME = "usage-limits.json";
const QUOTA_SNAPSHOT_ID = "opencode-go";

/** 1 USD = 100 cents = 100,000,000 microCents (the API's accounting unit). */
const MICROCENTS_PER_USD = 100_000_000;

const PLAN_IDS: readonly GoPlanId[] = ["go", "go-plus", "go-teams"];

/** Provider id under which opencode's `/connect` stores the OpenCode Go key. */
const GO_PROVIDER_ID = "opencode-go";

/** Output price (USD per 1M tokens) at or below which a model is a workhorse. */
export const HIGH_VOLUME_MAX_OUTPUT = 0.75;
/** Output price at or below which a model is standard rather than scarce. */
const BALANCED_MAX_OUTPUT = 3;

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

const TIER_ORDER: readonly QuotaTier[] = ["high-volume", "free", "balanced", "scarce"];

// Keyed by the exact `tier` value that opencode_list_agents reports per model,
// so the reading agent can match the JSON value to its guidance literally.
const TIER_GUIDE: Record<QuotaTier, string> = {
  "high-volume":
    "output ≤ $0.75 per 1M tokens — cheapest per request: exploration, mechanical edits, boilerplate, docs, tests, simple fixes",
  free: "$0 (free model) — zero budget cost; use freely for high-volume work",
  balanced: "output $0.75–$3 per 1M tokens — standard features, non-trivial debugging, code review",
  scarce:
    "output > $3 per 1M tokens — architecture, cross-cutting refactors, hard debugging; use only for the step that needs it",
};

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

/**
 * The account's OpenCode Go API key, when available. Precedence: the
 * `OPENCODE_GO_API_KEY` environment variable wins over the credential opencode
 * itself stores when the user connects OpenCode Go via `/connect`. The Go
 * status endpoint authenticates with it; the model catalog is public but also
 * accepts it.
 */
export function getGoApiKey(): string | undefined {
  const fromEnv = process.env.OPENCODE_GO_API_KEY?.trim();
  if (fromEnv) return fromEnv;

  return readAuthFileKey();
}

/**
 * Resolve opencode's credential store, `~/.local/share/opencode/auth.json`.
 *
 * Precedence: `XDG_DATA_HOME` > `~/.local/share`, always under an `opencode/`
 * directory. Read lazily so tests can redirect it.
 */
export function getAuthFilePath(): string {
  const xdg = process.env.XDG_DATA_HOME?.trim();
  const base = xdg ? xdg : join(homedir(), ".local", "share");
  return join(base, "opencode", "auth.json");
}

function readAuthFileKey(): string | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(getAuthFilePath(), "utf8"));
    if (!isRecord(parsed)) return undefined;
    const entry = parsed[GO_PROVIDER_ID];
    if (typeof entry === "string") return trimmedKey(entry);
    // opencode writes API credentials as { type: "api", key }; oauth entries
    // carry tokens instead of a key, so they are not usable here.
    if (!isRecord(entry) || entry.type !== "api") return undefined;
    return typeof entry.key === "string" ? trimmedKey(entry.key) : undefined;
  } catch {
    // A missing auth.json, malformed JSON or unreadable permissions all mean
    // the same thing: no stored key; callers degrade to the unconfigured state.
    return undefined;
  }
}

function trimmedKey(value: string): string | undefined {
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * Resolve where the snapshot is persisted.
 *
 * Precedence: `OPENCODE_MCP_CACHE_DIR` > `XDG_CACHE_HOME` > `~/.cache`, always
 * under an `opencode-mcp/` subdirectory. Read lazily so tests can redirect it.
 */
export function getCachePath(): string {
  const override = process.env.OPENCODE_MCP_CACHE_DIR?.trim();
  if (override) return join(override, CACHE_FILE_NAME);

  const xdg = process.env.XDG_CACHE_HOME?.trim();
  const base = xdg ? xdg : join(homedir(), ".cache");
  return join(base, "opencode-mcp", CACHE_FILE_NAME);
}

/** Snapshot lifetime in ms; `OPENCODE_MCP_LIMITS_TTL_MS` overrides the default. */
export function getCacheTtlMs(): number {
  const raw = process.env.OPENCODE_MCP_LIMITS_TTL_MS?.trim();
  if (!raw) return DEFAULT_TTL_MS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return DEFAULT_TTL_MS;
  return parsed;
}

/**
 * Return the OpenCode Go usage limits, fetching the live endpoints at most
 * once per TTL window.
 *
 * A fresh cache entry short-circuits the network. On a fetch or parse failure
 * a stale cache entry is still returned, so an offline start degrades to the
 * previous numbers instead of no numbers at all. Returns `null` only when
 * there is neither a usable cache nor a usable response.
 */
export async function getUsageLimits(): Promise<UsageLimits | null> {
  const cached = readSnapshot();
  if (cached && !isStale(cached)) return cached;

  const fetched = await fetchUsageLimits(getGoApiKey(), cached?.models ?? null);
  if (!fetched) return cached;

  const limits: UsageLimits = {
    source: USAGE_LIMITS_SOURCE_URL,
    fetchedAt: new Date().toISOString(),
    ...fetched,
  };
  writeCache(limits);
  writeDbSnapshot(limits);
  return limits;
}

/** The freshest usable snapshot across the JSON file cache and the DB row. */
function readSnapshot(): UsageLimits | null {
  const file = readCache();
  const db = readDbSnapshot();
  if (!db) return file;
  if (!file) return db;

  const dbFetched = Date.parse(db.fetchedAt);
  const fileFetched = Date.parse(file.fetchedAt);
  if (Number.isNaN(dbFetched)) return file;
  if (Number.isNaN(fileFetched)) return db;
  return dbFetched >= fileFetched ? db : file;
}

function readDbSnapshot(): UsageLimits | null {
  try {
    const row = getDb()
      .select()
      .from(quotaSnapshots)
      .where(eq(quotaSnapshots.id, QUOTA_SNAPSHOT_ID))
      .get();
    if (!row || !Array.isArray(row.models)) return null;
    return {
      source: row.source,
      fetchedAt: row.fetchedAt,
      plan: row.plan ?? null,
      allowance: row.allowance ?? null,
      allowanceReason: row.allowanceReason ?? null,
      models: row.models,
    };
  } catch {
    // The DB is an optional extra cache: an unavailable database must leave
    // the JSON file path as the only persistence layer.
    return null;
  }
}

function writeDbSnapshot(limits: UsageLimits): void {
  try {
    getDb()
      .insert(quotaSnapshots)
      .values({
        id: QUOTA_SNAPSHOT_ID,
        source: limits.source,
        fetchedAt: limits.fetchedAt,
        plan: limits.plan,
        allowance: limits.allowance,
        allowanceReason: limits.allowanceReason,
        models: limits.models,
      })
      .onConflictDoUpdate({
        target: quotaSnapshots.id,
        set: {
          source: limits.source,
          fetchedAt: limits.fetchedAt,
          plan: limits.plan,
          allowance: limits.allowance,
          allowanceReason: limits.allowanceReason,
          models: limits.models,
        },
      })
      .run();
  } catch {
    // The DB is an optional extra cache: a read-only or unavailable database
    // must leave the JSON file path as the only persistence layer.
  }
}

function isStale(limits: UsageLimits): boolean {
  const fetchedAt = Date.parse(limits.fetchedAt);
  if (Number.isNaN(fetchedAt)) return true;
  return Date.now() - fetchedAt >= getCacheTtlMs();
}

type FreshLimits = Omit<UsageLimits, "source" | "fetchedAt">;

/**
 * Fetch the live status and the model catalog in parallel.
 *
 * The status endpoint needs the account key; without one it is skipped and
 * only the public catalog is fetched, so the per-model quotas still work. When
 * only one of the two succeeds, the fresh half is combined with the stale
 * models from the cache instead of throwing the good half away. Returns
 * `null` when neither endpoint produced usable data.
 */
async function fetchUsageLimits(
  apiKey: string | undefined,
  cachedModels: ModelQuota[] | null,
): Promise<FreshLimits | null> {
  const [statusPayload, modelsPayload] = await Promise.all([
    apiKey ? fetchJson(STATUS_URL, apiKey) : Promise.resolve(null),
    fetchJson(MODELS_URL, apiKey),
  ]);

  const status = statusPayload ? parseStatus(statusPayload) : null;
  const models = modelsPayload ? parseModels(modelsPayload) : null;
  if (!status && !models) return null;

  return {
    plan: status?.plan ?? null,
    allowance: status?.allowance ?? null,
    allowanceReason: status ? null : allowanceReason(apiKey !== undefined),
    models: models ?? cachedModels ?? [],
  };
}

function allowanceReason(hasApiKey: boolean): string {
  return hasApiKey
    ? "the Go status endpoint was unreachable or unrecognised"
    : "no OpenCode Go key found (OPENCODE_GO_API_KEY or opencode's auth.json)";
}

async function fetchJson(url: string, apiKey: string | undefined): Promise<unknown | null> {
  try {
    const headers: Record<string, string> = { accept: "application/json" };
    if (apiKey) headers.authorization = `Bearer ${apiKey}`;
    const response = await fetch(url, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers,
    });
    if (!response.ok) return null;
    return (await response.json()) as unknown;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * Pull the plan and the allowance meters out of the Go status payload.
 * Returns `null` when the payload carries no recognizable meters object, so
 * an API change falls back to the cache instead of injecting garbage.
 */
export function parseStatus(
  payload: unknown,
): { plan: GoPlanId | null; allowance: AllowanceMeters } | null {
  if (!isRecord(payload)) return null;
  const meters =
    isRecord(payload.access) && isRecord(payload.access.meters) ? payload.access.meters : null;
  if (!meters) return null;

  return {
    plan: PLAN_IDS.find((id) => payload.product === id) ?? null,
    allowance: {
      fiveHour: parseMeter(meters.fiveHour),
      week: parseMeter(meters.week),
      month: parseMeter(meters.month),
    },
  };
}

function parseMeter(raw: unknown): AllowanceWindow | null {
  if (!isRecord(raw)) return null;
  const limit = microCentsToUsd(raw.limitMicroCents);
  const used = microCentsToUsd(raw.usedMicroCents);
  if (limit === null || used === null || typeof raw.resetsAt !== "string") return null;
  return {
    used,
    limit,
    startsAt: typeof raw.startsAt === "string" ? raw.startsAt : null,
    resetsAt: raw.resetsAt,
  };
}

function microCentsToUsd(value: unknown): number | null {
  const parsed =
    typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  if (!Number.isFinite(parsed)) return null;
  return parsed / MICROCENTS_PER_USD;
}

/**
 * Pull the per-model quotas out of the Go model catalog payload. Returns
 * `null` when the payload is not a recognizable model list, so an API change
 * falls back to the cache instead of injecting garbage.
 */
export function parseModels(payload: unknown): ModelQuota[] | null {
  if (!isRecord(payload) || !Array.isArray(payload.data)) return null;

  const models: ModelQuota[] = [];
  for (const entry of payload.data) {
    if (!isRecord(entry) || typeof entry.id !== "string") continue;
    const go = isRecord(entry.go) ? entry.go : null;
    const usage = go && isRecord(go.monthly_usage) ? parseMonthlyUsage(go.monthly_usage) : null;
    const prices = tokenPrices(entry);
    models.push({
      model: entry.id,
      monthlyUsage: usage,
      inputPerMTok: prices.input,
      outputPerMTok: prices.output,
      tier: quotaTier(prices),
    });
  }
  return models;
}

function parseMonthlyUsage(raw: Record<string, unknown>): {
  go: number | null;
  goPlus: number | null;
  goTeams: number | null;
} {
  const count = (key: string): number | null => (typeof raw[key] === "number" ? raw[key] : null);
  return { go: count("go"), goPlus: count("go-plus"), goTeams: count("go-teams") };
}

function tokenPrices(entry: Record<string, unknown>): {
  input: number | null;
  output: number | null;
} {
  const text = isRecord(entry.cost) && isRecord(entry.cost.text) ? entry.cost.text : null;
  const price = (side: string): number | null => {
    const token = text ? text[side] : null;
    return isRecord(token) && typeof token.price === "number" ? token.price : null;
  };
  return { input: price("input"), output: price("output") };
}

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

function readCache(): UsageLimits | null {
  try {
    const parsed = JSON.parse(readFileSync(getCachePath(), "utf8")) as UsageLimits;
    if (typeof parsed?.fetchedAt !== "string" || !Array.isArray(parsed?.models)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeCache(limits: UsageLimits): void {
  const path = getCachePath();
  try {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, `${JSON.stringify(limits, null, 2)}\n`, "utf8");
  } catch {
    // A read-only cache directory must not stop the server from starting; the
    // only cost is re-fetching on the next boot.
  }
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

/**
 * Render the live half of the quota guidance: where the numbers came from and
 * the real shared allowance every model spends against.
 *
 * The per-model numbers deliberately stay OUT of the instructions —
 * opencode_list_agents reports them per model, keyed by the real model id,
 * which is the only form the agent can act on.
 */
export function formatUsageLimits(limits: UsageLimits): string {
  const lines = [
    `OpenCode Go allowance — source: ${limits.source} (checked ${limits.fetchedAt.slice(0, 10)})`,
  ];

  if (limits.plan && limits.allowance) {
    lines.push(`Plan: ${limits.plan}.`);
    lines.push(...renderMeters(limits.allowance));
  } else {
    lines.push(
      `Live meters unavailable: ${limits.allowanceReason ?? "no allowance reported"}.`,
      "Connect OpenCode Go in opencode (/connect) or set OPENCODE_GO_API_KEY to report the real plan and meters.",
    );
  }

  lines.push(
    "One shared dollar allowance across all models — an expensive model drains it in far fewer requests.",
  );
  return lines.join("\n");
}

function renderMeters(meters: AllowanceMeters): string[] {
  const rows: string[] = [];
  const specs: readonly (readonly [keyof AllowanceMeters, string])[] = [
    ["month", "Month"],
    ["week", "Week"],
    ["fiveHour", "5h window"],
  ];
  for (const [key, label] of specs) {
    const window = meters[key];
    if (!window) continue;
    rows.push(
      `- ${label}: ${usd(window.used)} used of ${usd(window.limit)} (resets ${window.resetsAt})`,
    );
  }
  return rows;
}

function usd(value: number): string {
  return `$${value.toFixed(2)}`;
}

/** Render the static tier legend, one line per `tier` value list_agents emits. */
export function formatTierGuide(): string {
  return TIER_ORDER.map((tier) => `- ${tier}: ${TIER_GUIDE[tier]}`).join("\n");
}
