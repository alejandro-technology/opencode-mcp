/**
 * Public surface and composition root of the usage module.
 *
 * Consumers (the shared MCP instructions, list_agents) import from here; the
 * single ports instance below is the only place where infrastructure
 * implementations are wired into the application use case.
 */
import {
  getUsageLimits as obtainUsageLimits,
  type UsageLimitsPorts,
} from "./application/usage-limits.js";
import type {
  AllowanceMeters,
  AllowanceWindow,
  GoPlanId,
  ModelQuota,
  QuotaTier,
  UsageLimits,
} from "./domain/quota.js";
import { quotaByModelId } from "./domain/quota.js";
import { goCredentials } from "./infrastructure/go-credentials.js";
import { goQuotaEndpoints } from "./infrastructure/go-endpoints.js";
import {
  getRollingUsageSummary,
  type RollingUsageSummary,
  type UsageLedgerEntry,
  upsertUsageLedger,
} from "./infrastructure/usage-ledger.js";
import { getCacheTtlMs, usageSnapshotStore } from "./infrastructure/usage-snapshot-store.js";
import { formatTierGuide, formatUsageLimits } from "./presentation/usage-limits-format.js";

const ports: UsageLimitsPorts = {
  endpoints: goQuotaEndpoints,
  store: usageSnapshotStore,
  credentials: goCredentials,
  ttlMs: getCacheTtlMs,
};

/**
 * Return the OpenCode Go usage limits, fetching the live endpoints at most
 * once per TTL window; see the application use case for the fallback rules.
 */
export function getUsageLimits(): Promise<UsageLimits | null> {
  return obtainUsageLimits(ports);
}

export type {
  AllowanceMeters,
  AllowanceWindow,
  GoPlanId,
  ModelQuota,
  QuotaTier,
  RollingUsageSummary,
  UsageLedgerEntry,
  UsageLimits,
};
export {
  formatTierGuide,
  formatUsageLimits,
  getRollingUsageSummary,
  quotaByModelId,
  upsertUsageLedger,
};
