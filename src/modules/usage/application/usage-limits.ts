import type { AllowanceMeters, GoPlanId, ModelQuota, UsageLimits } from "../domain/quota.js";

/** The plan and the real shared-allowance meters, parsed at the network edge. */
export type GoStatusSnapshot = {
  plan: GoPlanId | null;
  allowance: AllowanceMeters;
};

/** Port: the live Go endpoints, fetched and parsed by the infrastructure edge. */
export type GoQuotaEndpoints = {
  /** Citation URL shown wherever a fetched snapshot is rendered. */
  readonly sourceUrl: string;
  /** The status endpoint; `null` when it is unreachable or unrecognizable. */
  status: (apiKey: string | undefined) => Promise<GoStatusSnapshot | null>;
  /** The public model catalog; `null` when it is unreachable or unrecognizable. */
  models: (apiKey: string | undefined) => Promise<ModelQuota[] | null>;
};

/** Port: durable snapshot persistence across the JSON file cache and the DB. */
export type UsageSnapshotStore = {
  read: () => UsageLimits | null;
  write: (limits: UsageLimits) => void;
};

/** Port: the account's OpenCode Go API key, when one is available. */
export type GoCredentials = {
  getApiKey: () => string | undefined;
};

/** Dependencies of the usage-limits use case, injected by the composition root. */
export type UsageLimitsPorts = {
  endpoints: GoQuotaEndpoints;
  store: UsageSnapshotStore;
  credentials: GoCredentials;
  /** Snapshot lifetime in ms; resolved per call so env overrides apply lazily. */
  ttlMs: () => number;
};

/**
 * Return the OpenCode Go usage limits, fetching the live endpoints at most
 * once per TTL window.
 *
 * A fresh cache entry short-circuits the network. On a fetch or parse failure
 * a stale cache entry is still returned, so an offline start degrades to the
 * previous numbers instead of no numbers at all. Returns `null` only when
 * there is neither a usable cache nor a usable response.
 */
export async function getUsageLimits(ports: UsageLimitsPorts): Promise<UsageLimits | null> {
  const cached = ports.store.read();
  if (cached && !isStale(cached, ports.ttlMs())) return cached;

  const apiKey = ports.credentials.getApiKey();
  const [status, models] = await Promise.all([
    apiKey ? ports.endpoints.status(apiKey) : Promise.resolve(null),
    ports.endpoints.models(apiKey),
  ]);
  if (!status && !models) return cached;

  const limits: UsageLimits = {
    source: ports.endpoints.sourceUrl,
    fetchedAt: new Date().toISOString(),
    plan: status?.plan ?? null,
    allowance: status?.allowance ?? null,
    allowanceReason: status ? null : allowanceReason(apiKey !== undefined),
    models: models ?? cached?.models ?? [],
  };
  ports.store.write(limits);
  return limits;
}

function isStale(limits: UsageLimits, ttlMs: number): boolean {
  const fetchedAt = Date.parse(limits.fetchedAt);
  if (Number.isNaN(fetchedAt)) return true;
  return Date.now() - fetchedAt >= ttlMs;
}

function allowanceReason(hasApiKey: boolean): string {
  return hasApiKey
    ? "the Go status endpoint was unreachable or unrecognised"
    : "no OpenCode Go key found (OPENCODE_GO_API_KEY or opencode's auth.json)";
}
