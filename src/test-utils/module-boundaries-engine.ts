import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

/**
 * Engine behind the Fase 0 module-boundary guardrail (tests/architecture/).
 * Lives in src/test-utils so it ships in no build and carries no coverage
 * burden; it is parameterized by a BoundaryEnv so tests can point it at
 * temporary fixture trees outside src instead of the real repository.
 *
 * Rules enforced on every module (any directory under modulesDir):
 * - isolated-layers-no-frameworks: domain/application must not import the
 *   MCP SDK, the OpenCode SDK, Drizzle, better-sqlite3 or Zod.
 * - isolated-layers-no-infra-presentation: domain/application must not import
 *   infrastructure/presentation of any module (own or other).
 * - cross-module-only-public-contracts: imports from another target module may
 *   only hit its domain/application contracts or its root facade (layer null),
 *   never its infrastructure/presentation.
 * - cycles: the target-module import graph (type-only imports included) must
 *   stay acyclic, with one exception: the shared-kernel platform module is
 *   ignored as a cycle SOURCE. Platform's schema row types reference other
 *   modules' domain contracts via `import type` only (JSON column payloads),
 *   while those modules import platform's facade at runtime — a type-only
 *   back-reference cannot form a runtime cycle, so platform edges out are
 *   exempt while every other module still plays by the full rule.
 *
 * Since Fase 7 there is no legacy exemption: every module under modulesDir
 * (platform, presentation, servers, tasks, tools, usage, verification,
 * workspaces) is a target module and plays by the same rules.
 */

export const LAYERS = ["domain", "application", "infrastructure", "presentation"] as const;
export type Layer = (typeof LAYERS)[number];

/** Shared-kernel modules whose outbound edges are exempt from cycle detection. */
export const SHARED_KERNEL_MODULES = new Set(["platform"]);

export const ISOLATED_LAYERS: readonly Layer[] = ["domain", "application"];
export const BANNED_FRAMEWORKS = [
  "@modelcontextprotocol",
  "@opencode-ai",
  "drizzle-orm",
  "better-sqlite3",
  "zod",
];

export type BoundaryEnv = { repoRoot: string; modulesDir: string };

export type Violation = { rule: string; file: string; spec: string; detail: string };

export type Target =
  | { kind: "external" }
  | { kind: "outside" }
  | { kind: "module"; module: string; layer: Layer | null };

export type BoundaryAnalysis = {
  modules: Map<string, string[]>;
  violations: Violation[];
  diagnostics: string[];
  cycles: string[][];
};

const IDENTIFIER = /[A-Za-z0-9_$]/;
const REGEX_CONTEXT_CHARS = new Set([
  "(",
  "[",
  "{",
  ",",
  ";",
  "=",
  ":",
  "!",
  "?",
  "&",
  "|",
  "+",
  "-",
  "*",
  "%",
  "^",
  "~",
  "<",
  ">",
]);
const REGEX_CONTEXT_KEYWORDS = new Set([
  "return",
  "typeof",
  "instanceof",
  "in",
  "of",
  "new",
  "delete",
  "void",
  "case",
  "do",
  "else",
  "yield",
  "await",
  "throw",
]);
const IMPORT_ANCHORS = [/\bfrom\s*$/, /\bimport\s*\(\s*$/, /\bimport\s*$/];
const IMPORT_TEXT_IN_BODY = [/\bimport\b/, /\bfrom\s*["'`]/];

export function isLayer(value: string | undefined): value is Layer {
  return value !== undefined && (LAYERS as readonly string[]).includes(value);
}

function isWhitespace(c: string): boolean {
  return c === " " || c === "\t" || c === "\n" || c === "\r";
}

/** Scan an already-decided regex literal from its opening slash; null when it never closes on the line. */
function scanRegexLiteral(code: string, start: number): number | null {
  let inClass = false;
  for (let j = start + 1; j < code.length; j += 1) {
    const c = code[j];
    if (c === "\\") {
      j += 1;
      continue;
    }
    if (c === "\n") return null;
    if (c === "[") inClass = true;
    else if (c === "]") inClass = false;
    else if (c === "/" && !inClass) return j;
  }
  return null;
}

/**
 * Single-pass lexer that walks ESM/TS source and returns the module specifiers
 * of every import statement: static, `import type`, bare side-effect, dynamic
 * `import()` and `import("./x").T` type nodes. Comment text, plain strings,
 * template text and regex literal bodies never update the code tail, so
 * import-like text inside them is ignored, while specifiers inside template
 * substitutions are still captured.
 *
 * Regex-vs-division is decided by the previous significant token; a candidate
 * literal that never closes on its line self-corrects back to division, and
 * ambiguous decisions (postfix +/-, import-like text inside the body) fail
 * closed through diagnostics instead of silently swallowing later imports.
 */
export function extractSpecifiers(code: string): { specifiers: string[]; diagnostics: string[] } {
  const specifiers: string[] = [];
  const seen = new Set<string>();
  const diagnostics: string[] = [];
  const templateStack: number[] = [];
  let inString: string | null = null;
  let inTemplate = false;
  let pendingSpec = false;
  let tokenStart = -1;
  let codeTail = "";
  let lastSig = "";
  let lastWord = "";
  let i = 0;

  const pushSpec = (raw: string) => {
    const spec = raw.slice(1, -1);
    if (!seen.has(spec)) {
      seen.add(spec);
      specifiers.push(spec);
    }
  };
  const track = (c: string) => {
    if (IDENTIFIER.test(c)) {
      lastSig = c;
      lastWord += c;
      return;
    }
    if (isWhitespace(c)) return;
    lastSig = c;
    lastWord = "";
  };

  while (i < code.length) {
    const c = code[i];
    if (inString !== null) {
      if (c === "\\") {
        i += 2;
        continue;
      }
      if (c === inString) {
        if (pendingSpec) pushSpec(code.slice(tokenStart, i + 1));
        inString = null;
        pendingSpec = false;
        codeTail = "";
        lastSig = c;
        lastWord = "";
      }
      i += 1;
      continue;
    }
    if (inTemplate) {
      if (c === "\\") {
        i += 2;
        continue;
      }
      if (c === "`") {
        inTemplate = false;
        codeTail = "";
        lastSig = "`";
        lastWord = "";
        i += 1;
        continue;
      }
      if (c === "$" && code[i + 1] === "{") {
        inTemplate = false;
        templateStack.push(0);
        codeTail = "";
        lastSig = "{";
        lastWord = "";
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }
    if (c === "/" && code[i + 1] === "/") {
      const newline = code.indexOf("\n", i);
      i = newline === -1 ? code.length : newline;
      continue;
    }
    if (c === "/" && code[i + 1] === "*") {
      const end = code.indexOf("*/", i + 2);
      i = end === -1 ? code.length : end + 2;
      continue;
    }
    if (c === '"' || c === "'") {
      pendingSpec = IMPORT_ANCHORS.some((anchor) => anchor.test(codeTail));
      inString = c;
      tokenStart = i;
      i += 1;
      continue;
    }
    if (c === "`") {
      inTemplate = true;
      i += 1;
      continue;
    }
    if (templateStack.length > 0 && (c === "{" || c === "}")) {
      if (c === "}" && templateStack[templateStack.length - 1] === 0) {
        templateStack.pop();
        inTemplate = true;
        codeTail = "";
        i += 1;
        continue;
      }
      if (c === "}") templateStack[templateStack.length - 1] -= 1;
      else templateStack[templateStack.length - 1] += 1;
      codeTail += c;
      lastSig = c;
      lastWord = "";
      i += 1;
      continue;
    }
    if (c === "/") {
      const regexLike =
        REGEX_CONTEXT_KEYWORDS.has(lastWord) ||
        (lastSig !== "" && REGEX_CONTEXT_CHARS.has(lastSig));
      if (regexLike) {
        const close = scanRegexLiteral(code, i);
        if (close !== null) {
          const body = code.slice(i + 1, close);
          if (lastSig === "+" || lastSig === "-") {
            const line = code.slice(0, i).split("\n").length;
            diagnostics.push(
              `ambiguous regex-like span at line ${line}: ${JSON.stringify(code.slice(i, close + 1).slice(0, 60))}`,
            );
          }
          if (IMPORT_TEXT_IN_BODY.some((pattern) => pattern.test(body))) {
            const line = code.slice(0, i).split("\n").length;
            diagnostics.push(
              `ambiguous regex-like span at line ${line}: ${JSON.stringify(body.slice(0, 60))}`,
            );
          }
          let end = close + 1;
          while (end < code.length && IDENTIFIER.test(code[end])) end += 1;
          i = end;
          codeTail = "";
          lastSig = "/";
          lastWord = "";
          continue;
        }
      }
      codeTail += "/";
      lastSig = "/";
      lastWord = "";
      i += 1;
      continue;
    }
    codeTail += c;
    track(c);
    i += 1;
  }
  return { specifiers, diagnostics };
}

export function isBannedFramework(spec: string): boolean {
  return BANNED_FRAMEWORKS.some((name) => spec === name || spec.startsWith(`${name}/`));
}

/** Resolve a relative NodeNext specifier (.js -> .ts, bare -> .ts / index.ts); null for externals and misses. */
export function resolveSpecifier(spec: string, importer: string): string | null {
  if (!spec.startsWith(".")) return null;
  const base = resolve(dirname(importer), spec);
  const candidates = base.endsWith(".js")
    ? [`${base.slice(0, -3)}.ts`]
    : [`${base}.ts`, join(base, "index.ts")];
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

function splitFromModulesDir(
  file: string,
  env: BoundaryEnv,
): { module: string; second: string | undefined } | null {
  const rel = relative(env.modulesDir, file);
  if (rel.startsWith("..")) return null;
  const [module, second] = rel.split(/[\\/]/);
  return { module, second };
}

export function classifyTarget(resolved: string, env: BoundaryEnv): Target {
  const split = splitFromModulesDir(resolved, env);
  if (split === null) return { kind: "outside" };
  return {
    kind: "module",
    module: split.module,
    layer: isLayer(split.second) ? split.second : null,
  };
}

export function layerOfFile(file: string, env: BoundaryEnv): Layer | null {
  const target = classifyTarget(file, env);
  return target.kind === "module" ? target.layer : null;
}

export function checkImport(
  file: string,
  fromModule: string,
  fromLayer: Layer | null,
  spec: string,
  target: Target,
  env: BoundaryEnv,
): Violation[] {
  const hits: Violation[] = [];
  const displayFile = relative(env.repoRoot, file);
  const isolated = fromLayer !== null && ISOLATED_LAYERS.includes(fromLayer);
  if (target.kind === "external") {
    if (isolated && isBannedFramework(spec)) {
      hits.push({
        rule: "isolated-layers-no-frameworks",
        file: displayFile,
        spec,
        detail: `${fromLayer} must not import frameworks (${BANNED_FRAMEWORKS.join(", ")})`,
      });
    }
    return hits;
  }
  if (target.kind !== "module") return hits;
  if ((target.layer === "infrastructure" || target.layer === "presentation") && isolated) {
    hits.push({
      rule: "isolated-layers-no-infra-presentation",
      file: displayFile,
      spec,
      detail: `${fromLayer} of "${fromModule}" must not import ${target.layer}`,
    });
  }
  if (
    (target.layer === "infrastructure" || target.layer === "presentation") &&
    target.module !== fromModule
  ) {
    hits.push({
      rule: "cross-module-only-public-contracts",
      file: displayFile,
      spec,
      detail: `only ${ISOLATED_LAYERS.join("/")} contracts of "${target.module}" may be imported across modules`,
    });
  }
  return hits;
}

function listTsFiles(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const entryPath = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...listTsFiles(entryPath));
    else if (entry.isFile() && entry.name.endsWith(".ts")) found.push(entryPath);
  }
  return found;
}

/** Discover target modules: every directory under modulesDir holding .ts files (root files included). */
export function discoverModules(env: BoundaryEnv): Map<string, string[]> {
  const modules = new Map<string, string[]>();
  if (!existsSync(env.modulesDir)) return modules;
  for (const entry of readdirSync(env.modulesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const files = listTsFiles(join(env.modulesDir, entry.name));
    if (files.length > 0) modules.set(entry.name, files.sort());
  }
  return modules;
}

/** Tarjan SCC over the target-module import graph; any SCC with 2+ members is a cycle. */
export function findCycles(adjacency: Map<string, Set<string>>): string[][] {
  const nodes = new Set<string>();
  for (const [from, targets] of adjacency) {
    nodes.add(from);
    for (const to of targets) nodes.add(to);
  }
  const indices = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const cycles: string[][] = [];
  let counter = 0;

  const strongConnect = (node: string): void => {
    indices.set(node, counter);
    low.set(node, counter);
    counter += 1;
    stack.push(node);
    onStack.add(node);
    for (const next of adjacency.get(node) ?? []) {
      if (!indices.has(next)) {
        strongConnect(next);
        low.set(node, Math.min(low.get(node) ?? 0, low.get(next) ?? 0));
      } else if (onStack.has(next)) {
        low.set(node, Math.min(low.get(node) ?? 0, indices.get(next) ?? 0));
      }
    }
    if (low.get(node) === indices.get(node)) {
      const component: string[] = [];
      let member = stack.pop();
      while (member !== undefined) {
        onStack.delete(member);
        component.push(member);
        if (member === node) break;
        member = stack.pop();
      }
      if (component.length > 1) cycles.push(component.sort());
    }
  };

  for (const node of [...nodes].sort()) {
    if (!indices.has(node)) strongConnect(node);
  }
  return cycles;
}

export function analyzeModules(env: BoundaryEnv): BoundaryAnalysis {
  const modules = discoverModules(env);
  const violations: Violation[] = [];
  const diagnostics: string[] = [];
  const adjacency = new Map<string, Set<string>>();
  for (const [module, files] of modules) {
    for (const file of files) {
      const fromLayer = layerOfFile(file, env);
      const extraction = extractSpecifiers(readFileSync(file, "utf8"));
      diagnostics.push(
        ...extraction.diagnostics.map((d) => `${relative(env.repoRoot, file)}: ${d}`),
      );
      for (const spec of extraction.specifiers) {
        const resolved = resolveSpecifier(spec, file);
        const target =
          resolved === null ? { kind: "external" as const } : classifyTarget(resolved, env);
        violations.push(...checkImport(file, module, fromLayer, spec, target, env));
        if (
          target.kind === "module" &&
          target.module !== module &&
          !SHARED_KERNEL_MODULES.has(module)
        ) {
          const targets = adjacency.get(module) ?? new Set<string>();
          targets.add(target.module);
          adjacency.set(module, targets);
        }
      }
    }
  }
  return { modules, violations, diagnostics, cycles: findCycles(adjacency) };
}
