import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDelegateTaskInstructions } from "../../../../src/modules/presentation/mcp/instructions.js";
import type { UsageLimits } from "../../../../src/modules/usage/domain/quota.js";

const { getUsageLimitsMock } = vi.hoisted(() => ({
  getUsageLimitsMock: vi.fn<() => Promise<UsageLimits | null>>(),
}));

vi.mock("../../../../src/modules/usage/index.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../src/modules/usage/index.js")>();
  return { ...actual, getUsageLimits: getUsageLimitsMock };
});

const LIMITS: UsageLimits = {
  source: "https://opencode.ai/console/api/go/status",
  fetchedAt: "2026-11-20T12:45:00.000Z",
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
    month: { used: 68.85043821, limit: 240, startsAt: null, resetsAt: "2026-12-03T12:43:31.000Z" },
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
  ],
};

describe("createDelegateTaskInstructions", () => {
  beforeEach(() => {
    getUsageLimitsMock.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("tells the agent to build ids only from list_agents output", async () => {
    getUsageLimitsMock.mockResolvedValue(LIMITS);

    const instructions = await createDelegateTaskInstructions();

    expect(instructions).toContain(
      "models.providers[].provider + '/' + models.providers[].models[].id",
    );
    expect(instructions).toContain("both copied verbatim");
    expect(instructions).toContain("unknown_model");
    expect(instructions).toContain(
      "Usage reports aggregate only direct assistant-message INFO metrics",
    );
    expect(instructions).toContain(
      "Historical results retain the usage snapshot captured at run finalization",
    );
  });

  it("embeds the live plan, meters and tier legend", async () => {
    getUsageLimitsMock.mockResolvedValue(LIMITS);

    const instructions = await createDelegateTaskInstructions();

    expect(instructions).toContain("checked 2026-11-20");
    expect(instructions).toContain("Plan: go-plus.");
    expect(instructions).toContain("- Month: $68.85 used of $240.00");
    expect(instructions).toContain("- high-volume: output ≤ $0.75 per 1M tokens");
    expect(instructions).toContain("- scarce: output > $3 per 1M tokens");
  });

  it("describes the quota fields list_agents reports", async () => {
    getUsageLimitsMock.mockResolvedValue(LIMITS);

    const instructions = await createDelegateTaskInstructions();

    expect(instructions).toContain(
      "monthly_usage (allowance dollars a month of typical use of that model burns)",
    );
    expect(instructions).toContain("input_per_mtok/output_per_mtok (real USD per 1M tokens)");
  });

  it("does not restate the per-model quotas that list_agents already reports", async () => {
    getUsageLimitsMock.mockResolvedValue(LIMITS);

    const instructions = await createDelegateTaskInstructions();

    expect(instructions).not.toContain("deepseek-v4.1-flash");
    expect(instructions).not.toContain("1000");
    // The tier-to-task mapping must appear exactly once.
    expect(instructions.match(/exploration/g)).toHaveLength(1);
  });

  it("returns terminal delegation instructions without fetching usage limits", async () => {
    vi.stubEnv("OPENCODE_MCP_DEPTH", "1");
    vi.stubEnv("OPENCODE_MCP_MAX_DELEGATION_DEPTH", "1");
    vi.stubEnv("OPENCODE_MCP_CHAIN", "srv-a,srv-b");

    const instructions = await createDelegateTaskInstructions();

    expect(getUsageLimitsMock).not.toHaveBeenCalled();
    expect(instructions).toContain("delegation_depth 1 of max 1");
    expect(instructions).toContain("chain: srv-a -> srv-b (you)");
    expect(instructions).toContain("opencode_* tools are disabled");
    expect(instructions).toContain("perform the task directly");
  });

  it("degrades to a quota-aware fallback when the limits cannot be resolved", async () => {
    getUsageLimitsMock.mockResolvedValue(null);

    const instructions = await createDelegateTaskInstructions();

    expect(instructions).toContain("OpenCode Go allowance — unavailable right now");
    // The tier legend is static, so it survives a failed fetch.
    expect(instructions).toContain("- balanced: output $0.75–$3 per 1M tokens");
    expect(instructions).toContain("opencode_wait_for_task");
  });
});
