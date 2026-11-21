import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  getAuthFilePath,
  getGoApiKey,
} from "../../../../src/modules/usage/infrastructure/go-credentials.js";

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
