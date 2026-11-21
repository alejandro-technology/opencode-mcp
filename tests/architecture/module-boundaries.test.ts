import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { analyzeModules, type BoundaryEnv } from "../../src/test-utils/module-boundaries-engine.js";

/**
 * Fase 0 guardrail: keeps new layered modules (src/modules/<module>/<layer>/)
 * inside the boundary rules documented in module-boundaries-engine.ts. The
 * engine is exercised unit-wise (rules, cycles, discovery, lexer) in
 * module-boundaries-engine.test.ts; this file pins the real repository.
 */

const REAL_ENV: BoundaryEnv = {
  repoRoot: resolve(dirname(fileURLToPath(import.meta.url)), "../.."),
  modulesDir: resolve(dirname(fileURLToPath(import.meta.url)), "../../src/modules"),
};

describe("module boundaries (this repository)", () => {
  const analysis = analyzeModules(REAL_ENV);

  it("discovers target modules automatically and skips legacy modules", () => {
    const discovered = [...analysis.modules.keys()].sort();
    expect(discovered).not.toContain("tools");
    expect(discovered).not.toContain("shared");
  });

  it("keeps domain/application free of frameworks and infrastructure/presentation imports", () => {
    expect(
      analysis.violations,
      `boundary violations:\n${JSON.stringify(analysis.violations, null, 2)}`,
    ).toEqual([]);
  });

  it("extracts imports fail-closed (no ambiguous lexer spans)", () => {
    expect(
      analysis.diagnostics,
      `ambiguous lexer spans:\n${analysis.diagnostics.join("\n")}`,
    ).toEqual([]);
  });

  it("has no dependency cycles between target modules (import type included)", () => {
    expect(analysis.cycles, `cycles:\n${JSON.stringify(analysis.cycles, null, 2)}`).toEqual([]);
  });
});
