import { vi } from "vitest";
import type { ModelQuota, UsageLimits } from "../../../src/modules/usage/domain/quota.js";
import {
  MODELS_URL,
  STATUS_URL,
  USAGE_LIMITS_SOURCE_URL,
} from "../../../src/modules/usage/infrastructure/go-endpoints.js";

export { MODELS_URL, STATUS_URL, USAGE_LIMITS_SOURCE_URL };

export const STATUS_PAYLOAD = {
  subscriberUserId: "user_01M614KJ2XEE9NB9ETNYRZV1QY",
  product: "go-plus",
  access: {
    meters: {
      fiveHour: {
        startsAt: "2026-11-20T12:39:53.000Z",
        resetsAt: "2026-11-20T17:39:53.000Z",
        limitMicroCents: "4800000000",
        usedMicroCents: "179046384",
      },
      week: {
        startsAt: "2026-11-16T00:00:00.000Z",
        resetsAt: "2026-11-23T00:00:00.000Z",
        limitMicroCents: "12000000000",
        usedMicroCents: "548923101",
      },
      month: {
        resetsAt: "2026-12-03T12:43:31.000Z",
        limitMicroCents: "24000000000",
        usedMicroCents: "6885043821",
      },
    },
  },
};

export const MODELS_PAYLOAD = {
  object: "list",
  data: [
    {
      id: "deepseek-v4.1-flash",
      go: { monthly_usage: { go: 100, "go-plus": 200, "go-teams": 105 } },
      cost: { text: { input: { price: 0.15 }, output: { price: 0.6 } }, multipliers: [] },
    },
    {
      id: "glm-5.3",
      go: { monthly_usage: { go: 500, "go-plus": 1000, "go-teams": 505 } },
      cost: { text: { input: { price: 1.4 }, output: { price: 4.4 } } },
    },
    {
      id: "beam-free",
      go: { monthly_usage: null },
      cost: { text: { input: { price: 0 }, output: { price: 0 } } },
    },
  ],
};

export function limitsFixture(overrides: Partial<UsageLimits> = {}): UsageLimits {
  return {
    source: USAGE_LIMITS_SOURCE_URL,
    fetchedAt: new Date().toISOString(),
    plan: "go-plus",
    allowance: {
      fiveHour: {
        used: 1.79046384,
        limit: 48,
        startsAt: "2026-11-20T12:39:53.000Z",
        resetsAt: "2026-11-20T17:39:53.000Z",
      },
      week: {
        used: 5.48923101,
        limit: 120,
        startsAt: "2026-11-16T00:00:00.000Z",
        resetsAt: "2026-11-23T00:00:00.000Z",
      },
      month: {
        used: 68.85043821,
        limit: 240,
        startsAt: null,
        resetsAt: "2026-12-03T12:43:31.000Z",
      },
    },
    allowanceReason: null,
    models: [
      {
        model: "deepseek-v4.1-flash",
        monthlyUsage: { go: 100, goPlus: 200, goTeams: 105 },
        inputPerMTok: 0.15,
        outputPerMTok: 0.6,
        tier: "high-volume",
      },
      {
        model: "glm-5.3",
        monthlyUsage: { go: 500, goPlus: 1000, goTeams: 505 },
        inputPerMTok: 1.4,
        outputPerMTok: 4.4,
        tier: "scarce",
      },
      {
        model: "beam-free",
        monthlyUsage: null,
        inputPerMTok: 0,
        outputPerMTok: 0,
        tier: "free",
      },
    ],
    ...overrides,
  };
}

/** `undefined` = the endpoint is unreachable; `null` = a non-ok response. */
export function dispatchFetch(status: unknown, models: unknown): ReturnType<typeof vi.fn> {
  const respond = (body: unknown) =>
    body === null ? { ok: false, json: async () => ({}) } : { ok: true, json: async () => body };
  return vi.fn(async (url: unknown) => {
    if (url === STATUS_URL) {
      if (status === undefined) throw new Error("status offline");
      return respond(status);
    }
    if (url === MODELS_URL) {
      if (models === undefined) throw new Error("models offline");
      return respond(models);
    }
    throw new Error(`unexpected fetch url: ${String(url)}`);
  });
}

export function singleModelLimits(model: string, fetchedAt: string): UsageLimits {
  return limitsFixture({
    fetchedAt,
    models: [
      {
        model,
        monthlyUsage: null,
        inputPerMTok: 1,
        outputPerMTok: 4,
        tier: "scarce",
      } as ModelQuota,
    ],
  });
}
