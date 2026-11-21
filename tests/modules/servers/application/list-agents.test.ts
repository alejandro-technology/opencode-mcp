import { describe, expect, it } from "vitest";
import { listAgents } from "../../../../src/modules/servers/application/list-agents.js";
import { createAgentsClient } from "../../../../src/modules/servers/infrastructure/agents-client.js";

describe("listAgents use case", () => {
  it("returns not_found when the client factory can no longer resolve the server", async () => {
    const outcome = await listAgents(
      {
        registry: {
          get: () => ({ serverId: "srv", baseUrl: "http://127.0.0.1:4096", close: () => {} }),
        },
        directories: { resolve: async () => ({ status: "ok", directory: "/tmp" }) },
        clients: { create: () => undefined },
        usage: {
          getLimits: async () => null,
          quotaByModelId: () => new Map(),
          getRollingUsageSummary: () => ({ ledger_runs: 0 }) as never,
        },
      },
      { serverId: "srv" },
    );

    expect(outcome).toEqual({ status: "not_found" });
  });
});

describe("createAgentsClient", () => {
  it("returns undefined for an unregistered server", () => {
    expect(createAgentsClient("missing", "/tmp")).toBeUndefined();
  });
});
