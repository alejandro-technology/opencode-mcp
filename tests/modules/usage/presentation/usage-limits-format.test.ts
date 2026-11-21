import { describe, expect, it } from "vitest";
import { USAGE_LIMITS_SOURCE_URL } from "../../../../src/modules/usage/infrastructure/go-endpoints.js";
import {
  formatTierGuide,
  formatUsageLimits,
} from "../../../../src/modules/usage/presentation/usage-limits-format.js";
import { limitsFixture } from "../fixtures.js";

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
