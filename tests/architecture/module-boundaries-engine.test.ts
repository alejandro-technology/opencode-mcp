import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir as osTmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  analyzeModules,
  type BoundaryEnv,
  checkImport,
  classifyTarget,
  discoverModules,
  extractSpecifiers,
  findCycles,
  resolveSpecifier,
  type Target,
} from "../../src/test-utils/module-boundaries-engine.js";

const createdRoots: string[] = [];

afterEach(() => {
  let root = createdRoots.pop();
  while (root !== undefined) {
    rmSync(root, { recursive: true, force: true });
    root = createdRoots.pop();
  }
});

function createFixtureRoot(): {
  root: string;
  env: BoundaryEnv;
  write: (relPath: string, content: string) => void;
} {
  const root = mkdtempSync(join(osTmpdir(), "opencode-mcp-arch-"));
  createdRoots.push(root);
  const env: BoundaryEnv = { repoRoot: root, modulesDir: join(root, "modules") };
  return {
    root,
    env,
    write: (relPath, content) => {
      const filePath = join(root, relPath);
      mkdirSync(dirname(filePath), { recursive: true });
      writeFileSync(filePath, content);
    },
  };
}

describe("extractSpecifiers", () => {
  it("captures static, type-only, bare, dynamic and re-export specifiers, deduplicated", () => {
    const code = [
      'import { a } from "./a.js";',
      'import type { B } from "./b.js";',
      'const mod = await import("./c.js");',
      'export { d } from "./d.js";',
      'export * from "./e.js";',
      'import "./f.js";',
      'let g: import("./g.js").G;',
      'import { a2 } from "./a.js";',
    ].join("\n");
    expect(extractSpecifiers(code)).toEqual({
      specifiers: ["./a.js", "./b.js", "./c.js", "./d.js", "./e.js", "./f.js", "./g.js"],
      diagnostics: [],
    });
  });

  it("ignores import-like text inside comments, strings and template text", () => {
    const code = [
      '// import { a } from "./a.js";',
      '/* import { b } from "./b.js"; */',
      'const s = "import { c } from \\"./c.js\\";";',
      "const t = `import { d } from './d.js';`;",
      'const ok = import("./real.js");',
    ].join("\n");
    const extraction = extractSpecifiers(code);
    expect(extraction.specifiers).toEqual(["./real.js"]);
    expect(extraction.diagnostics).toEqual([]);
  });

  it("captures specifiers inside template substitutions", () => {
    const code = "const t = `pre $" + '{await import("./in-subst.js")} post`;';
    expect(extractSpecifiers(code)).toEqual({
      specifiers: ["./in-subst.js"],
      diagnostics: [],
    });
  });

  it("detects imports after problematic regex literals", () => {
    const cases = [
      "const cls = /[/*\"']*/;", // class containing /, *, ", '
      'const quoted = /a"b/;', // quote outside any class
      "const tick = /a`b/;", // backtick in body
      "const commentish = /a\\*b/;", // star before closing slash
    ];
    for (const prefix of cases) {
      const extraction = extractSpecifiers(`${prefix}\nimport "./after.js";\n`);
      expect(extraction.specifiers, prefix).toEqual(["./after.js"]);
      expect(extraction.diagnostics, prefix).toEqual([]);
    }
  });

  it("treats a never-closing slash as division and keeps following imports", () => {
    const code = 'const half = total / 2;\nimport "./div.js";\n';
    expect(extractSpecifiers(code)).toEqual({
      specifiers: ["./div.js"],
      diagnostics: [],
    });
  });

  it("fails closed with diagnostics on ambiguous regex-like spans, still finding later imports", () => {
    const postfix = extractSpecifiers('const q = x++ / "y" /;\nimport "./after.js";\n');
    expect(postfix.specifiers).toEqual(["./after.js"]);
    expect(postfix.diagnostics).toHaveLength(1);
    expect(postfix.diagnostics[0]).toContain("ambiguous regex-like span");
    const swallowed = extractSpecifiers('const r = a + / 2; import "./lost.js";\n');
    expect(swallowed.specifiers).toEqual([]);
    expect(swallowed.diagnostics).toHaveLength(2);
    expect(swallowed.diagnostics[0]).toContain("ambiguous regex-like span");
    expect(swallowed.diagnostics[1]).toContain("ambiguous regex-like span");
  });
});

describe("discoverModules", () => {
  it("discovers target modules including root files, layer files and nested dirs", () => {
    const fx = createFixtureRoot();
    fx.write("modules/tasks/domain/pure.ts", "export {};");
    fx.write("modules/tasks/index.ts", "export {};");
    fx.write("modules/tasks/helpers/deep.ts", "export {};");
    fx.write("modules/servers/infrastructure/client.ts", "export {};");
    fx.write("modules/tools/index.ts", "export {};");
    fx.write("modules/platform/index.ts", "export {};");
    fx.write("modules/notes.txt", "not typescript");
    const modules = discoverModules(fx.env);
    expect([...modules.keys()].sort()).toEqual(["platform", "servers", "tasks", "tools"]);
    expect(modules.get("tasks")).toEqual([
      join(fx.env.modulesDir, "tasks/domain/pure.ts"),
      join(fx.env.modulesDir, "tasks/helpers/deep.ts"),
      join(fx.env.modulesDir, "tasks/index.ts"),
    ]);
    expect(modules.get("servers")).toEqual([
      join(fx.env.modulesDir, "servers/infrastructure/client.ts"),
    ]);
  });

  it("ignores directories without TypeScript files", () => {
    const fx = createFixtureRoot();
    fx.write("modules/notes/readme.md", "no typescript here");
    expect([...discoverModules(fx.env).keys()]).toEqual([]);
  });
});

describe("classifyTarget", () => {
  it("classifies module layers, module roots and outside paths", () => {
    const fx = createFixtureRoot();
    fx.write("modules/tasks/domain/x.ts", "");
    fx.write("modules/tasks/index.ts", "");
    fx.write("modules/shared/y.ts", "");
    fx.write("outside/z.ts", "");
    const modulesDir = fx.env.modulesDir;
    expect(classifyTarget(join(modulesDir, "tasks/domain/x.ts"), fx.env)).toEqual({
      kind: "module",
      module: "tasks",
      layer: "domain",
    });
    expect(classifyTarget(join(modulesDir, "tasks/index.ts"), fx.env)).toEqual({
      kind: "module",
      module: "tasks",
      layer: null,
    });
    expect(classifyTarget(join(modulesDir, "shared/y.ts"), fx.env)).toEqual({
      kind: "module",
      module: "shared",
      layer: null,
    });
    expect(classifyTarget(join(fx.root, "outside/z.ts"), fx.env)).toEqual({ kind: "outside" });
  });
});

describe("resolveSpecifier", () => {
  it("resolves NodeNext relative specifiers and rejects externals and misses", () => {
    const fx = createFixtureRoot();
    fx.write("modules/tasks/domain/a.ts", "");
    fx.write("modules/tasks/domain/sub/index.ts", "");
    const importer = join(fx.env.modulesDir, "tasks/domain/importer.ts");
    expect(resolveSpecifier("./a.js", importer)).toBe(join(fx.env.modulesDir, "tasks/domain/a.ts"));
    expect(resolveSpecifier("./a", importer)).toBe(join(fx.env.modulesDir, "tasks/domain/a.ts"));
    expect(resolveSpecifier("./sub", importer)).toBe(
      join(fx.env.modulesDir, "tasks/domain/sub/index.ts"),
    );
    expect(resolveSpecifier("../application/x.js", importer)).toBeNull();
    expect(resolveSpecifier("zod", importer)).toBeNull();
  });
});

describe("checkImport", () => {
  const fx = createFixtureRoot();
  const external: Target = { kind: "external" };

  it("flags frameworks only from domain/application files", () => {
    const domainFile = join(fx.env.modulesDir, "tasks/domain/x.ts");
    expect(
      checkImport(domainFile, "tasks", "domain", "zod", external, fx.env).map((v) => v.rule),
    ).toEqual(["isolated-layers-no-frameworks"]);
    expect(
      checkImport(
        domainFile,
        "tasks",
        "domain",
        "@modelcontextprotocol/sdk/server/mcp.js",
        external,
        fx.env,
      ),
    ).toHaveLength(1);
    expect(
      checkImport(domainFile, "tasks", "domain", "drizzle-orm/sqlite-core", external, fx.env),
    ).toHaveLength(1);
    expect(checkImport(domainFile, "tasks", "domain", "node:path", external, fx.env)).toEqual([]);
    expect(checkImport(domainFile, "tasks", null, "zod", external, fx.env)).toEqual([]);
  });

  it("keeps domain/application free of own-module infrastructure/presentation", () => {
    const ownInfra: Target = { kind: "module", module: "tasks", layer: "infrastructure" };
    const ownPresentation: Target = { kind: "module", module: "tasks", layer: "presentation" };
    const domainFile = join(fx.env.modulesDir, "tasks/domain/x.ts");
    const appFile = join(fx.env.modulesDir, "tasks/application/x.ts");
    expect(
      checkImport(
        domainFile,
        "tasks",
        "domain",
        "../infrastructure/client.js",
        ownInfra,
        fx.env,
      ).map((v) => v.rule),
    ).toEqual(["isolated-layers-no-infra-presentation"]);
    expect(
      checkImport(
        appFile,
        "tasks",
        "application",
        "../presentation/tool.js",
        ownPresentation,
        fx.env,
      ).map((v) => v.rule),
    ).toEqual(["isolated-layers-no-infra-presentation"]);
  });

  it("restricts cross-module imports to public contracts from any layer, roots included", () => {
    const betaInfra: Target = { kind: "module", module: "beta", layer: "infrastructure" };
    const betaDomain: Target = { kind: "module", module: "beta", layer: "domain" };
    const betaRoot: Target = { kind: "module", module: "beta", layer: null };
    const domainFile = join(fx.env.modulesDir, "alpha/domain/x.ts");
    expect(
      checkImport(
        domainFile,
        "alpha",
        "domain",
        "../../beta/infrastructure/c.js",
        betaInfra,
        fx.env,
      ).map((v) => v.rule),
    ).toEqual(["isolated-layers-no-infra-presentation", "cross-module-only-public-contracts"]);
    expect(
      checkImport(domainFile, "alpha", "domain", "../../beta/domain/c.js", betaDomain, fx.env),
    ).toEqual([]);
    expect(
      checkImport(
        join(fx.env.modulesDir, "alpha/index.ts"),
        "alpha",
        null,
        "../beta/index.js",
        betaRoot,
        fx.env,
      ),
    ).toEqual([]);
    const infraFile = join(fx.env.modulesDir, "alpha/infrastructure/x.ts");
    expect(
      checkImport(
        infraFile,
        "alpha",
        "infrastructure",
        "../../beta/infrastructure/c.js",
        betaInfra,
        fx.env,
      ).map((v) => v.rule),
    ).toEqual(["cross-module-only-public-contracts"]);
  });

  it("exempts outside targets", () => {
    const domainFile = join(fx.env.modulesDir, "tasks/domain/x.ts");
    expect(
      checkImport(domainFile, "tasks", "domain", "../../index.js", { kind: "outside" }, fx.env),
    ).toEqual([]);
  });
});

describe("findCycles", () => {
  it("detects a two-module cycle and accepts a DAG", () => {
    const cycle = new Map<string, Set<string>>([
      ["alpha", new Set(["beta"])],
      ["beta", new Set(["alpha"])],
    ]);
    expect(findCycles(cycle)).toEqual([["alpha", "beta"]]);
    const dag = new Map<string, Set<string>>([
      ["a", new Set(["b"])],
      ["b", new Set(["c"])],
    ]);
    expect(findCycles(dag)).toEqual([]);
  });

  it("does not report a type-only back-reference from the shared kernel", () => {
    const fx = createFixtureRoot();
    fx.write(
      "modules/platform/domain/payload.ts",
      'import type { Contract } from "../../tasks/domain/contract.js";\nexport type Row = { report: Contract | null };\n',
    );
    fx.write("modules/tasks/domain/contract.ts", "export type Contract = boolean;\n");
    fx.write(
      "modules/tasks/infrastructure/store.ts",
      'import { getDb } from "../../platform/index.js";\nexport const store = getDb;\n',
    );
    fx.write(
      "modules/platform/index.ts",
      'export { getDb } from "./infrastructure/persistence/sqlite/db.js";\n',
    );
    fx.write(
      "modules/platform/infrastructure/persistence/sqlite/db.ts",
      "export const getDb = 1;\n",
    );
    const analysis = analyzeModules(fx.env);
    expect(analysis.cycles).toEqual([]);
    expect([...analysis.modules.keys()].sort()).toEqual(["platform", "tasks"]);
  });

  it("still detects cycles between regular modules", () => {
    const fx = createFixtureRoot();
    fx.write(
      "modules/alpha/domain/x.ts",
      'import type { y } from "../../beta/domain/y.js";\nexport const x = y;\n',
    );
    fx.write(
      "modules/beta/domain/y.ts",
      'import type { x } from "../../alpha/domain/x.js";\nexport const y = x;\n',
    );
    const analysis = analyzeModules(fx.env);
    expect(analysis.cycles).toEqual([["alpha", "beta"]]);
  });
});

describe("analyzeModules", () => {
  it("reports violations, cycles and diagnostics across fixture modules", () => {
    const fx = createFixtureRoot();
    fx.write(
      "modules/alpha/domain/pure.ts",
      'import { v } from "../../beta/infrastructure/client.js";\nexport const pure = v;\n',
    );
    fx.write(
      "modules/alpha/application/use.ts",
      'import { z } from "zod";\nimport type { Beta } from "../beta/domain/contract.js";\nexport const u = z;\n',
    );
    fx.write(
      "modules/beta/infrastructure/client.ts",
      'import type { pure } from "../../alpha/domain/pure.js";\nexport const v = 1;\n',
    );
    fx.write("modules/beta/domain/contract.ts", "export type Beta = boolean;\n");
    fx.write(
      "modules/gamma/index.ts",
      'import { w } from "../alpha/domain/pure.js";\nexport const g = w;\n',
    );
    const analysis = analyzeModules(fx.env);
    expect([...analysis.modules.keys()].sort()).toEqual(["alpha", "beta", "gamma"]);
    expect(analysis.diagnostics).toEqual([]);
    const rules = analysis.violations.map((v) => `${v.file}:${v.rule}`);
    expect(rules).toContain("modules/alpha/domain/pure.ts:isolated-layers-no-infra-presentation");
    expect(rules).toContain("modules/alpha/domain/pure.ts:cross-module-only-public-contracts");
    expect(rules).toContain("modules/alpha/application/use.ts:isolated-layers-no-frameworks");
    expect(analysis.cycles).toEqual([["alpha", "beta"]]);
  });

  it("stays clean on a rule-abiding DAG of modules", () => {
    const fx = createFixtureRoot();
    fx.write("modules/a/domain/x.ts", "export const x = 1;\n");
    fx.write(
      "modules/b/application/y.ts",
      'import { x } from "../a/domain/x.js";\nexport const y = x;\n',
    );
    fx.write(
      "modules/c/index.ts",
      'import { y } from "../b/application/y.js";\nexport const c = y;\n',
    );
    const analysis = analyzeModules(fx.env);
    expect([...analysis.modules.keys()].sort()).toEqual(["a", "b", "c"]);
    expect(analysis.violations).toEqual([]);
    expect(analysis.diagnostics).toEqual([]);
    expect(analysis.cycles).toEqual([]);
  });

  it("surfaces fail-closed diagnostics from module files", () => {
    const fx = createFixtureRoot();
    fx.write("modules/alpha/domain/tricky.ts", 'const q = x++ / "y" /;\nexport const t = q;\n');
    const analysis = analyzeModules(fx.env);
    expect(analysis.diagnostics).toHaveLength(1);
    expect(analysis.diagnostics[0]).toContain(
      "modules/alpha/domain/tricky.ts: ambiguous regex-like span",
    );
  });
});
