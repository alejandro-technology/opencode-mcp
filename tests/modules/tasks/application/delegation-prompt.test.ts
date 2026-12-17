import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  delegationContextFor,
  injectDelegationContext,
  renderDelegatedPrompt,
} from "../../../../src/modules/tasks/application/delegation-prompt.js";

function clearDelegationEnv(): void {
  delete process.env.OPENCODE_MCP_DEPTH;
  delete process.env.OPENCODE_MCP_CHAIN;
  delete process.env.OPENCODE_MCP_MAX_DELEGATION_DEPTH;
}

describe("delegation prompt context", () => {
  beforeEach(clearDelegationEnv);
  afterEach(clearDelegationEnv);

  it("marks a first-level delegated task as terminal under the default max depth", () => {
    const context = delegationContextFor("server-a");

    expect(context).toEqual({
      depth: 1,
      maxDepth: 1,
      chain: ["server-a"],
      terminal: true,
    });
    const rendered = renderDelegatedPrompt("do the thing", context);
    expect(rendered).toContain("do the thing\n\n[opencode-mcp delegation context]");
    expect(rendered).toContain("delegation_depth: 1");
    expect(rendered).toContain("max_delegation_depth: 1");
    expect(rendered).toContain("chain: server-a (you)");
    expect(rendered).toContain("opencode_* tools are disabled for this task");
    expect(rendered).toContain("perform the task directly");
  });

  it("renders ancestor server ids and the current server as the chain", () => {
    process.env.OPENCODE_MCP_DEPTH = "1";
    process.env.OPENCODE_MCP_CHAIN = "server-a";
    process.env.OPENCODE_MCP_MAX_DELEGATION_DEPTH = "2";

    const context = delegationContextFor("server-b");

    expect(context).toEqual({
      depth: 2,
      maxDepth: 2,
      chain: ["server-a", "server-b"],
      terminal: true,
    });
    const rendered = renderDelegatedPrompt("continue", context);
    expect(rendered).toContain("chain: server-a -> server-b (you)");
    expect(rendered).toContain("delegation_depth: 2");
  });

  it("still allows deeper delegation below a raised maximum depth", () => {
    process.env.OPENCODE_MCP_MAX_DELEGATION_DEPTH = "2";

    const context = delegationContextFor("server-a");

    expect(context.terminal).toBe(false);
    const rendered = injectDelegationContext("work", "server-a");
    expect(rendered).toContain("Delegation is permitted only if strictly necessary");
    expect(rendered).toContain("maximum delegation depth (2)");
  });
});
