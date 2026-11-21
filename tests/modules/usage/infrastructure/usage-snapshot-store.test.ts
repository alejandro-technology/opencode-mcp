import { homedir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  getCachePath,
  getCacheTtlMs,
} from "../../../../src/modules/usage/infrastructure/usage-snapshot-store.js";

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
