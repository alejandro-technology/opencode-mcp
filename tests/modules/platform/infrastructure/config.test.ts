import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  getDelegationChain,
  getDelegationDepth,
  getMaxDelegationDepth,
  getMaxToolTimeoutMs,
  isTerminalDelegationDepth,
} from "../../../../src/modules/platform/infrastructure/config.js";

const originalArgv = [...process.argv];
const DELEGATION_ENV_KEYS = [
  "OPENCODE_MCP_DEPTH",
  "OPENCODE_MCP_CHAIN",
  "OPENCODE_MCP_MAX_DELEGATION_DEPTH",
] as const;

function clearDelegationEnv(): void {
  for (const key of DELEGATION_ENV_KEYS) delete process.env[key];
}

describe("getMaxToolTimeoutMs", () => {
  beforeEach(() => {
    delete process.env.MCP_TOOL_TIMEOUT;
    process.argv = [...originalArgv];
  });

  afterEach(() => {
    delete process.env.MCP_TOOL_TIMEOUT;
    process.argv = [...originalArgv];
  });

  it("falls back to the default (55000) when nothing is set", () => {
    expect(getMaxToolTimeoutMs()).toBe(55_000);
  });

  it("reads the value from the MCP_TOOL_TIMEOUT env var", () => {
    process.env.MCP_TOOL_TIMEOUT = "1200000";
    expect(getMaxToolTimeoutMs()).toBe(1_200_000);
  });

  it("reads the value from an MCP_TOOL_TIMEOUT=<ms> argv entry", () => {
    process.argv = [...originalArgv, "MCP_TOOL_TIMEOUT=45000"];
    expect(getMaxToolTimeoutMs()).toBe(45_000);
  });

  it("prefers the env var over argv when both are present", () => {
    process.env.MCP_TOOL_TIMEOUT = "1200000";
    process.argv = [...originalArgv, "MCP_TOOL_TIMEOUT=45000"];
    expect(getMaxToolTimeoutMs()).toBe(1_200_000);
  });

  it("falls back to the default for a non-numeric env var", () => {
    process.env.MCP_TOOL_TIMEOUT = "not-a-number";
    expect(getMaxToolTimeoutMs()).toBe(55_000);
  });

  it("falls back to the default for a non-positive env var", () => {
    process.env.MCP_TOOL_TIMEOUT = "-5";
    expect(getMaxToolTimeoutMs()).toBe(55_000);
  });

  it("falls back to the default for a non-numeric argv value", () => {
    process.argv = [...originalArgv, "MCP_TOOL_TIMEOUT=nope"];
    expect(getMaxToolTimeoutMs()).toBe(55_000);
  });

  it("falls back to the default when the env var is an empty string", () => {
    process.env.MCP_TOOL_TIMEOUT = "";
    expect(getMaxToolTimeoutMs()).toBe(55_000);
  });
});

describe("getMaxDelegationDepth", () => {
  beforeEach(() => {
    clearDelegationEnv();
    process.argv = [...originalArgv];
  });

  afterEach(() => {
    clearDelegationEnv();
    process.argv = [...originalArgv];
  });

  it("falls back to the default (1) when nothing is set", () => {
    expect(getMaxDelegationDepth()).toBe(1);
  });

  it("reads the value from the OPENCODE_MCP_MAX_DELEGATION_DEPTH env var", () => {
    process.env.OPENCODE_MCP_MAX_DELEGATION_DEPTH = "3";
    expect(getMaxDelegationDepth()).toBe(3);
  });

  it("reads the value from an OPENCODE_MCP_MAX_DELEGATION_DEPTH=<n> argv entry", () => {
    process.argv = [...originalArgv, "OPENCODE_MCP_MAX_DELEGATION_DEPTH=2"];
    expect(getMaxDelegationDepth()).toBe(2);
  });

  it("prefers the env var over argv when both are present", () => {
    process.env.OPENCODE_MCP_MAX_DELEGATION_DEPTH = "4";
    process.argv = [...originalArgv, "OPENCODE_MCP_MAX_DELEGATION_DEPTH=2"];
    expect(getMaxDelegationDepth()).toBe(4);
  });

  it("falls back to the default for non-numeric, non-positive, or empty values", () => {
    process.env.OPENCODE_MCP_MAX_DELEGATION_DEPTH = "not-a-number";
    expect(getMaxDelegationDepth()).toBe(1);
    process.env.OPENCODE_MCP_MAX_DELEGATION_DEPTH = "-5";
    expect(getMaxDelegationDepth()).toBe(1);
    process.env.OPENCODE_MCP_MAX_DELEGATION_DEPTH = "";
    expect(getMaxDelegationDepth()).toBe(1);
    process.argv = [...originalArgv, "OPENCODE_MCP_MAX_DELEGATION_DEPTH=nope"];
    delete process.env.OPENCODE_MCP_MAX_DELEGATION_DEPTH;
    expect(getMaxDelegationDepth()).toBe(1);
  });
});

describe("getDelegationDepth", () => {
  beforeEach(() => {
    clearDelegationEnv();
    process.argv = [...originalArgv];
  });

  afterEach(() => {
    clearDelegationEnv();
    process.argv = [...originalArgv];
  });

  it("defaults to 0 for the outer host process", () => {
    expect(getDelegationDepth()).toBe(0);
  });

  it("reads a non-negative OPENCODE_MCP_DEPTH value", () => {
    process.env.OPENCODE_MCP_DEPTH = "2";
    expect(getDelegationDepth()).toBe(2);
  });

  it("treats non-numeric, negative, or empty values as 0", () => {
    process.env.OPENCODE_MCP_DEPTH = "nope";
    expect(getDelegationDepth()).toBe(0);
    process.env.OPENCODE_MCP_DEPTH = "-1";
    expect(getDelegationDepth()).toBe(0);
    process.env.OPENCODE_MCP_DEPTH = "";
    expect(getDelegationDepth()).toBe(0);
  });
});

describe("getDelegationChain", () => {
  beforeEach(() => {
    clearDelegationEnv();
    process.argv = [...originalArgv];
  });

  afterEach(() => {
    clearDelegationEnv();
    process.argv = [...originalArgv];
  });

  it("returns an empty chain for the outer host process", () => {
    expect(getDelegationChain()).toEqual([]);
  });

  it("splits, trims, and drops empty chain entries", () => {
    process.env.OPENCODE_MCP_CHAIN = " server-a , , server-b ";
    expect(getDelegationChain()).toEqual(["server-a", "server-b"]);
  });

  it("returns an empty chain for an empty value", () => {
    process.env.OPENCODE_MCP_CHAIN = "";
    expect(getDelegationChain()).toEqual([]);
  });
});

describe("isTerminalDelegationDepth", () => {
  beforeEach(() => {
    clearDelegationEnv();
    process.argv = [...originalArgv];
  });

  afterEach(() => {
    clearDelegationEnv();
    process.argv = [...originalArgv];
  });

  it("is false for the outer host at the default max depth", () => {
    expect(isTerminalDelegationDepth()).toBe(false);
  });

  it("is true once depth reaches the default max depth", () => {
    process.env.OPENCODE_MCP_DEPTH = "1";
    expect(isTerminalDelegationDepth()).toBe(true);
  });

  it("honors a raised max depth and only turns terminal at that depth", () => {
    process.env.OPENCODE_MCP_DEPTH = "1";
    process.env.OPENCODE_MCP_MAX_DELEGATION_DEPTH = "2";
    expect(isTerminalDelegationDepth()).toBe(false);
    process.env.OPENCODE_MCP_DEPTH = "2";
    expect(isTerminalDelegationDepth()).toBe(true);
  });
});
