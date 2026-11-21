import { describe, expect, it } from "vitest";
import {
  parseModels,
  parseStatus,
} from "../../../../src/modules/usage/infrastructure/go-parsers.js";
import { MODELS_PAYLOAD, STATUS_PAYLOAD } from "../fixtures.js";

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
