import type { GoQuotaEndpoints, GoStatusSnapshot } from "../application/usage-limits.js";
import type { ModelQuota } from "../domain/quota.js";
import { parseModels, parseStatus } from "./go-parsers.js";

/** Live subscription status: the plan and the real shared-allowance meters. */
export const STATUS_URL = "https://opencode.ai/console/api/go/status";
/** Public model catalog: per-plan monthly usage and real token prices. */
export const MODELS_URL = "https://opencode.ai/inference/go/v1/models";
/** Citation shown wherever the snapshot is rendered. */
export const USAGE_LIMITS_SOURCE_URL = STATUS_URL;

const FETCH_TIMEOUT_MS = 10_000;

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

async function fetchGoStatus(apiKey: string | undefined): Promise<GoStatusSnapshot | null> {
  const payload = await fetchJson(STATUS_URL, apiKey);
  return payload === null ? null : parseStatus(payload);
}

async function fetchGoModels(apiKey: string | undefined): Promise<ModelQuota[] | null> {
  const payload = await fetchJson(MODELS_URL, apiKey);
  return payload === null ? null : parseModels(payload);
}

/** The single live-endpoint instance wired into the application ports. */
export const goQuotaEndpoints: GoQuotaEndpoints = {
  sourceUrl: USAGE_LIMITS_SOURCE_URL,
  status: fetchGoStatus,
  models: fetchGoModels,
};
