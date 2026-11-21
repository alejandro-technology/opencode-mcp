import type { AllowanceMeters, AllowanceWindow, GoPlanId, ModelQuota } from "../domain/quota.js";
import { quotaTier } from "../domain/quota.js";

/** 1 USD = 100 cents = 100,000,000 microCents (the API's accounting unit). */
const MICROCENTS_PER_USD = 100_000_000;

const PLAN_IDS: readonly GoPlanId[] = ["go", "go-plus", "go-teams"];

export function isRecord(value: unknown): value is Record<string, unknown> {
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
