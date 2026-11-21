import { describe, expect, it } from "vitest";
import { quotaByModelId, quotaTier } from "../../../../src/modules/usage/domain/quota.js";
import { limitsFixture } from "../fixtures.js";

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
