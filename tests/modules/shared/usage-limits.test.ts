import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb, getRawDb, resetDbForTests } from "../../../src/modules/shared/db/index.js";
import { quotaSnapshots } from "../../../src/modules/shared/db/schema.js";
import {
  formatTierGuide,
  formatUsageLimits,
  getAuthFilePath,
  getCachePath,
  getCacheTtlMs,
  getGoApiKey,
  getUsageLimits,
  MODELS_URL,
  type ModelQuota,
  parseModels,
  parseStatus,
  quotaByModelId,
  quotaTier,
  STATUS_URL,
  USAGE_LIMITS_SOURCE_URL,
  type UsageLimits,
} from "../../../src/modules/shared/usage-limits.js";

const STATUS_PAYLOAD = {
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

const MODELS_PAYLOAD = {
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

function limitsFixture(overrides: Partial<UsageLimits> = {}): UsageLimits {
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
function dispatchFetch(status: unknown, models: unknown): ReturnType<typeof vi.fn> {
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

describe("getCachePath", () => {
  const envKeys = ["OPENCODE_MCP_CACHE_DIR", "XDG_CACHE_HOME"] as const;
  const saved = new Map<string, string | undefined>();

  beforeEach(() => {
    for (const key of envKeys) {
      saved.set(key, process.env[key]);
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of envKeys) {
      const value = saved.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("prefers OPENCODE_MCP_CACHE_DIR", () => {
    process.env.OPENCODE_MCP_CACHE_DIR = "/custom/dir";
    expect(getCachePath()).toBe(join("/custom/dir", "usage-limits.json"));
  });

  it("falls back to XDG_CACHE_HOME when the override is blank", () => {
    process.env.OPENCODE_MCP_CACHE_DIR = "   ";
    process.env.XDG_CACHE_HOME = "/xdg/cache";
    expect(getCachePath()).toBe(join("/xdg/cache", "opencode-mcp", "usage-limits.json"));
  });

  it("falls back to ~/.cache when nothing is configured", () => {
    expect(getCachePath()).toBe(join(homedir(), ".cache", "opencode-mcp", "usage-limits.json"));
  });
});

describe("getCacheTtlMs", () => {
  afterEach(() => {
    delete process.env.OPENCODE_MCP_LIMITS_TTL_MS;
  });

  it("defaults to one minute, because the meters are live numbers", () => {
    expect(getCacheTtlMs()).toBe(60_000);
  });

  it("honours a numeric override", () => {
    process.env.OPENCODE_MCP_LIMITS_TTL_MS = "1000";
    expect(getCacheTtlMs()).toBe(1000);
  });

  it("ignores non-numeric and negative overrides", () => {
    process.env.OPENCODE_MCP_LIMITS_TTL_MS = "soon";
    expect(getCacheTtlMs()).toBe(60_000);
    process.env.OPENCODE_MCP_LIMITS_TTL_MS = "-5";
    expect(getCacheTtlMs()).toBe(60_000);
  });
});

describe("getGoApiKey", () => {
  const envKey = "OPENCODE_GO_API_KEY";
  const savedEnvKey = process.env[envKey];
  const savedDataHome = process.env.XDG_DATA_HOME;
  let dataHome: string;

  beforeEach(() => {
    dataHome = mkdtempSync(join(tmpdir(), "opencode-mcp-auth-"));
    process.env.XDG_DATA_HOME = dataHome;
    delete process.env[envKey];
  });

  afterEach(() => {
    if (savedEnvKey === undefined) delete process.env[envKey];
    else process.env[envKey] = savedEnvKey;
    if (savedDataHome === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = savedDataHome;
    rmSync(dataHome, { recursive: true, force: true });
  });

  function seedAuthJson(content: unknown | string): void {
    const file = join(dataHome, "opencode", "auth.json");
    mkdirSync(join(dataHome, "opencode"), { recursive: true });
    const body = typeof content === "string" ? content : JSON.stringify(content);
    writeFileSync(file, body, "utf8");
  }

  it("returns the configured key, which wins over opencode's auth.json", () => {
    process.env[envKey] = "oc_sk_env";
    seedAuthJson({ "opencode-go": { type: "api", key: "oc_sk_file" } });
    expect(getGoApiKey()).toBe("oc_sk_env");
  });

  it("reads the opencode-go credential opencode stores in auth.json", () => {
    seedAuthJson({ "opencode-go": { type: "api", key: "  oc_sk_file  " } });
    expect(getGoApiKey()).toBe("oc_sk_file");
  });

  it("accepts a bare-string credential entry", () => {
    seedAuthJson({ "opencode-go": "oc_sk_bare" });
    expect(getGoApiKey()).toBe("oc_sk_bare");
  });

  it("ignores oauth entries, unknown types and unusable keys", () => {
    seedAuthJson({
      anthropic: { type: "oauth", access: "token", refresh: "token" },
      "opencode-go": { type: "oauth", access: "token" },
    });
    expect(getGoApiKey()).toBeUndefined();

    seedAuthJson({ "opencode-go": { type: "well-known", key: "oc_sk_x" } });
    expect(getGoApiKey()).toBeUndefined();

    seedAuthJson({ "opencode-go": { type: "api", key: 42 } });
    expect(getGoApiKey()).toBeUndefined();

    seedAuthJson({ "opencode-go": { type: "api", key: "   " } });
    expect(getGoApiKey()).toBeUndefined();
  });

  it("treats a blank env value as unconfigured and falls through to auth.json", () => {
    process.env[envKey] = "   ";
    seedAuthJson({ "opencode-go": { type: "api", key: "oc_sk_file" } });
    expect(getGoApiKey()).toBe("oc_sk_file");
  });

  it("degrades to undefined when the auth.json is missing or unreadable", () => {
    expect(getGoApiKey()).toBeUndefined();
  });

  it("degrades to undefined on malformed or non-object auth.json", () => {
    seedAuthJson("{ not json");
    expect(getGoApiKey()).toBeUndefined();

    seedAuthJson("null");
    expect(getGoApiKey()).toBeUndefined();

    seedAuthJson("[]");
    expect(getGoApiKey()).toBeUndefined();
  });
});

describe("getAuthFilePath", () => {
  const savedDataHome = process.env.XDG_DATA_HOME;

  afterEach(() => {
    if (savedDataHome === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = savedDataHome;
  });

  it("prefers XDG_DATA_HOME", () => {
    process.env.XDG_DATA_HOME = "/custom/data";
    expect(getAuthFilePath()).toBe(join("/custom/data", "opencode", "auth.json"));
  });

  it("falls back to ~/.local/share when nothing is configured", () => {
    delete process.env.XDG_DATA_HOME;
    expect(getAuthFilePath()).toBe(join(homedir(), ".local", "share", "opencode", "auth.json"));
  });
});

describe("parseStatus", () => {
  it("extracts the plan and converts the meters from microCents to USD", () => {
    const parsed = parseStatus(STATUS_PAYLOAD);

    expect(parsed?.plan).toBe("go-plus");
    expect(parsed?.allowance.fiveHour).toEqual({
      used: 1.79046384,
      limit: 48,
      startsAt: "2026-11-20T12:39:53.000Z",
      resetsAt: "2026-11-20T17:39:53.000Z",
    });
    expect(parsed?.allowance.week).toEqual({
      used: 5.48923101,
      limit: 120,
      startsAt: "2026-11-16T00:00:00.000Z",
      resetsAt: "2026-11-23T00:00:00.000Z",
    });
    expect(parsed?.allowance.month).toEqual({
      used: 68.85043821,
      limit: 240,
      startsAt: null,
      resetsAt: "2026-12-03T12:43:31.000Z",
    });
  });

  it("accepts numeric microCents as well as strings", () => {
    const parsed = parseStatus({
      product: "go",
      access: {
        meters: {
          month: {
            resetsAt: "2026-12-01T00:00:00.000Z",
            limitMicroCents: 6000000000,
            usedMicroCents: 100,
          },
        },
      },
    });

    expect(parsed?.plan).toBe("go");
    expect(parsed?.allowance.month?.limit).toBe(60);
    expect(parsed?.allowance.month?.used).toBe(0.000001);
    expect(parsed?.allowance.fiveHour).toBeNull();
  });

  it("reports a null plan for an unknown product id", () => {
    const parsed = parseStatus({ ...STATUS_PAYLOAD, product: "go-max" });
    expect(parsed?.plan).toBeNull();
    expect(parsed?.allowance.month?.limit).toBe(240);
  });

  it("returns null for a non-object payload", () => {
    expect(parseStatus("nope")).toBeNull();
    expect(parseStatus(null)).toBeNull();
  });

  it("returns null when the access meters are missing", () => {
    expect(parseStatus({ product: "go-plus" })).toBeNull();
    expect(parseStatus({ product: "go-plus", access: {} })).toBeNull();
  });

  it("keeps null windows for missing or unrecognizable meter entries", () => {
    const parsed = parseStatus({
      product: "go-plus",
      access: { meters: { month: { limitMicroCents: "garbage", usedMicroCents: "1" } } },
    });

    expect(parsed).not.toBeNull();
    expect(parsed?.allowance.month).toBeNull();
    expect(parsed?.allowance.fiveHour).toBeNull();
  });

  it("rejects meter amounts that are neither numbers nor numeric strings", () => {
    const parsed = parseStatus({
      product: "go-plus",
      access: {
        meters: {
          month: {
            resetsAt: "2026-12-03T00:00:00.000Z",
            limitMicroCents: null,
            usedMicroCents: true,
          },
        },
      },
    });

    expect(parsed?.allowance.month).toBeNull();
  });

  it("rejects a window without a resetsAt timestamp", () => {
    const parsed = parseStatus({
      product: "go-plus",
      access: {
        meters: { month: { limitMicroCents: "24000000000", usedMicroCents: "1" } },
      },
    });

    expect(parsed?.allowance.month).toBeNull();
  });

  it("parses an empty meters object into all-null windows", () => {
    const parsed = parseStatus({ product: "go-plus", access: { meters: {} } });

    expect(parsed?.plan).toBe("go-plus");
    expect(parsed?.allowance).toEqual({ fiveHour: null, week: null, month: null });
  });
});

describe("parseModels", () => {
  it("extracts per-plan usage, token prices and tiers", () => {
    const parsed = parseModels(MODELS_PAYLOAD);

    expect(parsed).toEqual([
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
    ]);
  });

  it("returns null when the payload is not a model list", () => {
    expect(parseModels(null)).toBeNull();
    expect(parseModels({})).toBeNull();
    expect(parseModels({ data: "nope" })).toBeNull();
  });

  it("skips entries without an id", () => {
    const parsed = parseModels({ data: ["junk", { go: {} }, { id: "glm-5.3" }] });

    expect(parsed).toEqual([
      { model: "glm-5.3", monthlyUsage: null, inputPerMTok: null, outputPerMTok: null, tier: null },
    ]);
  });

  it("tolerates partial monthly usage maps and non-numeric prices", () => {
    const parsed = parseModels({
      data: [
        {
          id: "partial",
          go: { monthly_usage: { go: 5, "go-plus": "x" } },
          cost: { text: { input: { price: "0.1" }, output: { price: 1.2 } } },
        },
      ],
    });

    expect(parsed?.[0]).toEqual({
      model: "partial",
      monthlyUsage: { go: 5, goPlus: null, goTeams: null },
      inputPerMTok: null,
      outputPerMTok: 1.2,
      tier: "balanced",
    });
  });

  it("tolerates entries without a cost block", () => {
    const parsed = parseModels({ data: [{ id: "no-cost", go: { monthly_usage: { go: 1 } } }] });

    expect(parsed?.[0]).toEqual({
      model: "no-cost",
      monthlyUsage: { go: 1, goPlus: null, goTeams: null },
      inputPerMTok: null,
      outputPerMTok: null,
      tier: null,
    });
  });

  it("returns an empty list for an empty catalog", () => {
    expect(parseModels({ data: [] })).toEqual([]);
  });
});

describe("quotaTier", () => {
  it("buckets a model by its real output token price", () => {
    expect(quotaTier({ input: 0.15, output: 0.6 })).toBe("high-volume");
    expect(quotaTier({ input: 1.4, output: 0.75 })).toBe("high-volume");
    expect(quotaTier({ input: 0.2, output: 0.751 })).toBe("balanced");
    expect(quotaTier({ input: 0.95, output: 3 })).toBe("balanced");
    expect(quotaTier({ input: 3, output: 3.01 })).toBe("scarce");
    expect(quotaTier({ input: 1.4, output: 4.4 })).toBe("scarce");
  });

  it("treats zero-priced models as free", () => {
    expect(quotaTier({ input: 0, output: 0 })).toBe("free");
  });

  it("falls back to the input price when the output price is missing", () => {
    expect(quotaTier({ input: 0.5, output: null })).toBe("high-volume");
    expect(quotaTier({ input: 4, output: null })).toBe("scarce");
  });

  it("returns null when no price is listed", () => {
    expect(quotaTier({ input: null, output: null })).toBeNull();
  });
});

describe("quotaByModelId", () => {
  it("keys the snapshot by exact model id, no slug mangling", () => {
    const index = quotaByModelId(limitsFixture());

    expect(index.get("glm-5.3")?.outputPerMTok).toBe(4.4);
    expect(index.get("beam-free")?.tier).toBe("free");
    expect(index.get("GLM-5.3")).toBeUndefined();
    expect(index.get("glm-5-3")).toBeUndefined();
  });
});

describe("formatUsageLimits", () => {
  it("cites the source, the plan and the real meters", () => {
    const text = formatUsageLimits(limitsFixture({ fetchedAt: "2026-11-20T12:45:00.000Z" }));

    expect(text).toContain(
      `OpenCode Go allowance — source: ${USAGE_LIMITS_SOURCE_URL} (checked 2026-11-20)`,
    );
    expect(text).toContain("Plan: go-plus.");
    expect(text).toContain("- Month: $68.85 used of $240.00 (resets 2026-12-03T12:43:31.000Z)");
    expect(text).toContain("- Week: $5.49 used of $120.00 (resets 2026-11-23T00:00:00.000Z)");
    expect(text).toContain("- 5h window: $1.79 used of $48.00 (resets 2026-11-20T17:39:53.000Z)");
    expect(text).toContain(
      "One shared dollar allowance across all models — an expensive model drains it in far fewer requests.",
    );
  });

  it("renders only the windows the API reported", () => {
    const text = formatUsageLimits(
      limitsFixture({ allowance: { fiveHour: null, week: null, month: null } }),
    );

    expect(text).toContain("Plan: go-plus.");
    expect(text).not.toContain("- Month:");
  });

  it("leaves the per-model numbers out — list_agents reports them by model id", () => {
    const text = formatUsageLimits(limitsFixture());

    expect(text).not.toContain("deepseek-v4.1-flash");
    expect(text).not.toContain("0.6");
  });

  it("explains a missing key and how to fix it", () => {
    const text = formatUsageLimits(
      limitsFixture({
        plan: null,
        allowance: null,
        allowanceReason: "no OpenCode Go key found (OPENCODE_GO_API_KEY or opencode's auth.json)",
      }),
    );

    expect(text).toContain(
      "Live meters unavailable: no OpenCode Go key found (OPENCODE_GO_API_KEY or opencode's auth.json).",
    );
    expect(text).toContain("Connect OpenCode Go in opencode (/connect) or set OPENCODE_GO_API_KEY");
  });

  it("falls back to a generic wording when no reason is recorded", () => {
    const text = formatUsageLimits(
      limitsFixture({ plan: null, allowance: null, allowanceReason: null }),
    );

    expect(text).toContain("Live meters unavailable: no allowance reported.");
  });
});

describe("formatTierGuide", () => {
  it("lists every tier keyed by the exact value list_agents reports", () => {
    const guide = formatTierGuide();

    expect(guide).toContain("- high-volume: output ≤ $0.75 per 1M tokens — cheapest per request:");
    expect(guide).toContain("- balanced: output $0.75–$3 per 1M tokens —");
    expect(guide).toContain("- scarce: output > $3 per 1M tokens —");
    expect(guide).toContain("- free: $0 (free model)");
    expect(guide.split("\n")).toHaveLength(4);
  });
});

describe("getUsageLimits", () => {
  const originalDbEnv = process.env.OPENCODE_MCP_HISTORY_DB;
  const originalApiKey = process.env.OPENCODE_GO_API_KEY;
  const originalDataHome = process.env.XDG_DATA_HOME;
  let cacheDir: string;
  let dbRoot: string;
  let dataHome: string;

  beforeEach(() => {
    cacheDir = mkdtempSync(join(tmpdir(), "opencode-mcp-cache-"));
    dbRoot = mkdtempSync(join(tmpdir(), "opencode-mcp-usage-db-"));
    dataHome = mkdtempSync(join(tmpdir(), "opencode-mcp-auth-"));
    resetDbForTests();
    process.env.OPENCODE_MCP_CACHE_DIR = cacheDir;
    process.env.OPENCODE_MCP_HISTORY_DB = join(dbRoot, "history.sqlite");
    // An empty data home: no leaked real auth.json, no stored key fallback.
    process.env.XDG_DATA_HOME = dataHome;
    process.env.OPENCODE_GO_API_KEY = "oc_sk_test";
  });

  afterEach(() => {
    resetDbForTests();
    if (originalDbEnv === undefined) delete process.env.OPENCODE_MCP_HISTORY_DB;
    else process.env.OPENCODE_MCP_HISTORY_DB = originalDbEnv;
    if (originalApiKey === undefined) delete process.env.OPENCODE_GO_API_KEY;
    else process.env.OPENCODE_GO_API_KEY = originalApiKey;
    if (originalDataHome === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = originalDataHome;
    rmSync(cacheDir, { recursive: true, force: true });
    rmSync(dbRoot, { recursive: true, force: true });
    rmSync(dataHome, { recursive: true, force: true });
    delete process.env.OPENCODE_MCP_CACHE_DIR;
    delete process.env.OPENCODE_MCP_LIMITS_TTL_MS;
    vi.unstubAllGlobals();
  });

  function seedCache(limits: UsageLimits | string): void {
    const body = typeof limits === "string" ? limits : JSON.stringify(limits);
    writeFileSync(join(cacheDir, "usage-limits.json"), body, "utf8");
  }

  function seedDb(limits: UsageLimits): void {
    getDb()
      .insert(quotaSnapshots)
      .values({
        id: "opencode-go",
        source: limits.source,
        fetchedAt: limits.fetchedAt,
        plan: limits.plan,
        allowance: limits.allowance,
        allowanceReason: limits.allowanceReason,
        models: limits.models,
      })
      .run();
  }

  it("fetches both endpoints with the key, parses and persists the snapshot", async () => {
    const fetchMock = dispatchFetch(STATUS_PAYLOAD, MODELS_PAYLOAD);
    vi.stubGlobal("fetch", fetchMock);

    const limits = await getUsageLimits();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const call of fetchMock.mock.calls) {
      expect(call[0]).toBe(call[0] === STATUS_URL ? STATUS_URL : MODELS_URL);
      const headers = (call[1] as { headers: Record<string, string> }).headers;
      expect(headers.authorization).toBe("Bearer oc_sk_test");
      expect(headers.accept).toBe("application/json");
    }
    expect(limits?.source).toBe(USAGE_LIMITS_SOURCE_URL);
    expect(limits?.plan).toBe("go-plus");
    expect(limits?.allowance?.month).toEqual({
      used: 68.85043821,
      limit: 240,
      startsAt: null,
      resetsAt: "2026-12-03T12:43:31.000Z",
    });
    expect(limits?.allowanceReason).toBeNull();
    expect(limits?.models).toHaveLength(3);

    const persisted = JSON.parse(readFileSync(join(cacheDir, "usage-limits.json"), "utf8"));
    expect(persisted.models).toHaveLength(3);
    expect(persisted.plan).toBe("go-plus");
  });

  it("skips the status endpoint and reports the missing key when none is configured", async () => {
    delete process.env.OPENCODE_GO_API_KEY;
    const fetchMock = dispatchFetch(undefined, MODELS_PAYLOAD);
    vi.stubGlobal("fetch", fetchMock);

    const limits = await getUsageLimits();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(MODELS_URL);
    const headers = (fetchMock.mock.calls[0][1] as { headers: Record<string, string> }).headers;
    expect(headers.authorization).toBeUndefined();
    expect(limits?.plan).toBeNull();
    expect(limits?.allowance).toBeNull();
    expect(limits?.allowanceReason).toBe(
      "no OpenCode Go key found (OPENCODE_GO_API_KEY or opencode's auth.json)",
    );
    expect(limits?.models).toHaveLength(3);
  });

  it("falls back to opencode's auth.json when no env key is configured", async () => {
    delete process.env.OPENCODE_GO_API_KEY;
    mkdirSync(join(dataHome, "opencode"), { recursive: true });
    writeFileSync(
      join(dataHome, "opencode", "auth.json"),
      JSON.stringify({ "opencode-go": { type: "api", key: "oc_sk_authfile" } }),
      "utf8",
    );
    const fetchMock = dispatchFetch(STATUS_PAYLOAD, MODELS_PAYLOAD);
    vi.stubGlobal("fetch", fetchMock);

    const limits = await getUsageLimits();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const call of fetchMock.mock.calls) {
      const headers = (call[1] as { headers: Record<string, string> }).headers;
      expect(headers.authorization).toBe("Bearer oc_sk_authfile");
    }
    expect(limits?.plan).toBe("go-plus");
    expect(limits?.allowanceReason).toBeNull();
    expect(limits?.models).toHaveLength(3);
  });

  it("serves a fresh cache without touching the network", async () => {
    const fetchMock = dispatchFetch(undefined, undefined);
    vi.stubGlobal("fetch", fetchMock);
    seedCache(limitsFixture());

    const limits = await getUsageLimits();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(limits?.models[0].model).toBe("deepseek-v4.1-flash");
  });

  it("serves a cache with an empty model list — it is still real data", async () => {
    const fetchMock = dispatchFetch(undefined, undefined);
    vi.stubGlobal("fetch", fetchMock);
    seedCache(limitsFixture({ models: [] }));

    const limits = await getUsageLimits();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(limits?.models).toHaveLength(0);
  });

  it("refetches once the cache is older than the ttl", async () => {
    const fetchMock = dispatchFetch(STATUS_PAYLOAD, MODELS_PAYLOAD);
    vi.stubGlobal("fetch", fetchMock);
    seedCache(limitsFixture({ fetchedAt: new Date(Date.now() - 120_000).toISOString() }));

    await getUsageLimits();

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("treats an unparseable timestamp as stale", async () => {
    const fetchMock = dispatchFetch(STATUS_PAYLOAD, MODELS_PAYLOAD);
    vi.stubGlobal("fetch", fetchMock);
    seedCache(limitsFixture({ fetchedAt: "not-a-date" }));

    await getUsageLimits();

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("falls back to the stale snapshot when both fetches fail", async () => {
    vi.stubGlobal("fetch", dispatchFetch(undefined, undefined));
    seedCache(limitsFixture({ fetchedAt: "not-a-date" }));

    const limits = await getUsageLimits();

    expect(limits?.models[0].model).toBe("deepseek-v4.1-flash");
  });

  it("returns null when both fetches fail and nothing is cached", async () => {
    vi.stubGlobal("fetch", dispatchFetch(undefined, undefined));

    expect(await getUsageLimits()).toBeNull();
  });

  it("returns null when both responses are not ok and nothing is cached", async () => {
    vi.stubGlobal("fetch", dispatchFetch(null, null));

    expect(await getUsageLimits()).toBeNull();
  });

  it("returns null when both payloads are unrecognizable and nothing is cached", async () => {
    vi.stubGlobal("fetch", dispatchFetch({}, {}));

    expect(await getUsageLimits()).toBeNull();
  });

  it("combines fresh status with stale cached models when the catalog fetch fails", async () => {
    const fetchMock = dispatchFetch(STATUS_PAYLOAD, undefined);
    vi.stubGlobal("fetch", fetchMock);
    seedCache(limitsFixture({ fetchedAt: "not-a-date" }));

    const limits = await getUsageLimits();

    expect(limits?.plan).toBe("go-plus");
    expect(limits?.allowance?.month?.limit).toBe(240);
    expect(limits?.allowanceReason).toBeNull();
    expect(limits?.models[0].model).toBe("deepseek-v4.1-flash");
    expect(limits?.models[0].model).not.toBeUndefined();
  });

  it("falls back to an empty catalog when only the status succeeded without a cache", async () => {
    vi.stubGlobal("fetch", dispatchFetch(STATUS_PAYLOAD, undefined));

    const limits = await getUsageLimits();

    expect(limits?.plan).toBe("go-plus");
    expect(limits?.models).toHaveLength(0);
  });

  it("combines fresh models with the status-failure reason when the status fetch fails", async () => {
    vi.stubGlobal("fetch", dispatchFetch(undefined, MODELS_PAYLOAD));

    const limits = await getUsageLimits();

    expect(limits?.plan).toBeNull();
    expect(limits?.allowance).toBeNull();
    expect(limits?.allowanceReason).toBe("the Go status endpoint was unreachable or unrecognised");
    expect(limits?.models).toHaveLength(3);
  });

  it("ignores a corrupt or shape-invalid cache file", async () => {
    const fetchMock = dispatchFetch(STATUS_PAYLOAD, MODELS_PAYLOAD);
    vi.stubGlobal("fetch", fetchMock);

    seedCache("{ not json");
    expect((await getUsageLimits())?.models).toHaveLength(3);

    seedCache(JSON.stringify({ fetchedAt: 42, models: [] }));
    expect((await getUsageLimits())?.models).toHaveLength(3);

    seedCache(JSON.stringify({ fetchedAt: new Date().toISOString(), models: "nope" }));
    expect((await getUsageLimits())?.models).toHaveLength(3);
  });

  it("still returns limits when the cache directory cannot be written", async () => {
    process.env.OPENCODE_MCP_CACHE_DIR = join(cacheDir, "not-a-dir.txt", "nested");
    writeFileSync(join(cacheDir, "not-a-dir.txt"), "blocker", "utf8");
    vi.stubGlobal("fetch", dispatchFetch(STATUS_PAYLOAD, MODELS_PAYLOAD));

    expect((await getUsageLimits())?.models).toHaveLength(3);
  });

  it("persists a fetched snapshot into quota_snapshots", async () => {
    vi.stubGlobal("fetch", dispatchFetch(STATUS_PAYLOAD, MODELS_PAYLOAD));

    await getUsageLimits();

    const row = getRawDb()
      .prepare("SELECT * FROM quota_snapshots WHERE id = ?")
      .get("opencode-go") as {
      source: string;
      plan: string | null;
      allowance: string | null;
      allowance_reason: string | null;
      models: string;
    };

    expect(row.source).toBe(USAGE_LIMITS_SOURCE_URL);
    expect(row.plan).toBe("go-plus");
    expect(JSON.parse(row.allowance as string)).toEqual(limitsFixture().allowance);
    expect(row.allowance_reason).toBeNull();
    expect(JSON.parse(row.models)).toHaveLength(3);
  });

  it("persists the missing-meters reason into the snapshot", async () => {
    delete process.env.OPENCODE_GO_API_KEY;
    vi.stubGlobal("fetch", dispatchFetch(undefined, MODELS_PAYLOAD));

    await getUsageLimits();

    const row = getRawDb()
      .prepare("SELECT * FROM quota_snapshots WHERE id = ?")
      .get("opencode-go") as {
      plan: string | null;
      allowance: string | null;
      allowance_reason: string | null;
    };

    expect(row.plan).toBeNull();
    expect(row.allowance).toBeNull();
    expect(row.allowance_reason).toBe(
      "no OpenCode Go key found (OPENCODE_GO_API_KEY or opencode's auth.json)",
    );
  });

  it("upserts the quota snapshot instead of duplicating it on refresh", async () => {
    process.env.OPENCODE_MCP_LIMITS_TTL_MS = "0";
    const fetchMock = dispatchFetch(STATUS_PAYLOAD, MODELS_PAYLOAD);
    vi.stubGlobal("fetch", fetchMock);

    await getUsageLimits();
    await getUsageLimits();

    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(getRawDb().prepare("SELECT COUNT(*) AS count FROM quota_snapshots").get()).toEqual({
      count: 1,
    });
  });

  it("serves the DB snapshot after the file cache is cleared", async () => {
    vi.stubGlobal("fetch", dispatchFetch(STATUS_PAYLOAD, MODELS_PAYLOAD));
    await getUsageLimits();
    rmSync(join(cacheDir, "usage-limits.json"));

    const fetchMock = dispatchFetch(undefined, undefined);
    vi.stubGlobal("fetch", fetchMock);
    const limits = await getUsageLimits();

    expect(limits?.models).toHaveLength(3);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("serves the DB snapshot across a reset and reopen", async () => {
    vi.stubGlobal("fetch", dispatchFetch(STATUS_PAYLOAD, MODELS_PAYLOAD));
    await getUsageLimits();
    resetDbForTests();
    rmSync(join(cacheDir, "usage-limits.json"));

    const fetchMock = dispatchFetch(undefined, undefined);
    vi.stubGlobal("fetch", fetchMock);
    const limits = await getUsageLimits();

    expect(limits?.models).toHaveLength(3);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("prefers the DB snapshot when it is at least as fresh as the file cache", async () => {
    const now = Date.now();
    seedDb(singleModelLimits("DB Model", new Date(now).toISOString()));
    seedCache(singleModelLimits("File Model", new Date(now - 3_600_000).toISOString()));
    const fetchMock = dispatchFetch(undefined, undefined);
    vi.stubGlobal("fetch", fetchMock);

    const limits = await getUsageLimits();

    expect(limits?.models[0].model).toBe("DB Model");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("prefers a newer file cache over the DB snapshot", async () => {
    const now = Date.now();
    seedDb(singleModelLimits("DB Model", new Date(now - 7_200_000).toISOString()));
    seedCache(singleModelLimits("File Model", new Date(now).toISOString()));
    const fetchMock = dispatchFetch(undefined, undefined);
    vi.stubGlobal("fetch", fetchMock);

    const limits = await getUsageLimits();

    expect(limits?.models[0].model).toBe("File Model");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("uses the file cache when the DB fetched_at is unparseable", async () => {
    seedDb(singleModelLimits("DB Model", "not-a-date"));
    seedCache(singleModelLimits("File Model", new Date().toISOString()));
    const fetchMock = dispatchFetch(undefined, undefined);
    vi.stubGlobal("fetch", fetchMock);

    const limits = await getUsageLimits();

    expect(limits?.models[0].model).toBe("File Model");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("uses the DB snapshot when the file fetched_at is unparseable", async () => {
    seedDb(singleModelLimits("DB Model", new Date().toISOString()));
    seedCache(singleModelLimits("File Model", "not-a-date"));
    const fetchMock = dispatchFetch(undefined, undefined);
    vi.stubGlobal("fetch", fetchMock);

    const limits = await getUsageLimits();

    expect(limits?.models[0].model).toBe("DB Model");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("serves a DB snapshot without meters, plan included", async () => {
    seedDb(
      limitsFixture({
        plan: null,
        allowance: null,
        allowanceReason: "no OpenCode Go key found (OPENCODE_GO_API_KEY or opencode's auth.json)",
      }),
    );
    const fetchMock = dispatchFetch(undefined, undefined);
    vi.stubGlobal("fetch", fetchMock);

    const limits = await getUsageLimits();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(limits?.plan).toBeNull();
    expect(limits?.allowance).toBeNull();
    expect(limits?.allowanceReason).toBe(
      "no OpenCode Go key found (OPENCODE_GO_API_KEY or opencode's auth.json)",
    );
  });

  it("ignores a DB snapshot whose models JSON is not an array", async () => {
    getRawDb()
      .prepare(
        "INSERT INTO quota_snapshots (id, source, fetched_at, plan, allowance, allowance_reason, models) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        "opencode-go",
        USAGE_LIMITS_SOURCE_URL,
        new Date().toISOString(),
        null,
        null,
        null,
        "null",
      );
    vi.stubGlobal("fetch", dispatchFetch(null, null));

    expect(await getUsageLimits()).toBeNull();
  });

  it("falls back to the file cache when the database is unusable", async () => {
    const blocker = join(dbRoot, "blocker");
    writeFileSync(blocker, "not a directory", "utf8");
    resetDbForTests();
    process.env.OPENCODE_MCP_HISTORY_DB = join(blocker, "history.sqlite");
    vi.stubGlobal("fetch", dispatchFetch(STATUS_PAYLOAD, MODELS_PAYLOAD));

    const limits = await getUsageLimits();

    expect(limits?.models).toHaveLength(3);
    expect(readFileSync(join(cacheDir, "usage-limits.json"), "utf8")).toContain(
      "deepseek-v4.1-flash",
    );
  });
});

function singleModelLimits(model: string, fetchedAt: string): UsageLimits {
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
