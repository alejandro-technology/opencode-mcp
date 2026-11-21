import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getDb,
  getRawDb,
  resetDbForTests,
} from "../../../src/modules/platform/infrastructure/persistence/sqlite/index.js";
import { quotaSnapshots } from "../../../src/modules/platform/infrastructure/persistence/sqlite/schema.js";
import type { UsageLimits } from "../../../src/modules/usage/domain/quota.js";
import { getUsageLimits } from "../../../src/modules/usage/index.js";
import {
  dispatchFetch,
  limitsFixture,
  MODELS_PAYLOAD,
  MODELS_URL,
  STATUS_PAYLOAD,
  STATUS_URL,
  singleModelLimits,
  USAGE_LIMITS_SOURCE_URL,
} from "./fixtures.js";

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
