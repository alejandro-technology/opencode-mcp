/**
 * Default clamp low enough that a `wait_for_task` long-poll always returns its
 * graceful `timed_out` payload to callers whose MCP client aborts long-running
 * tool requests before the tool can answer (observed with OpenCode hosts and
 * the official MCP Inspector clients; responses arrived late with
 * `MCP error -32001: Request timed out` at 100s+, so 55s leaves headroom).
 * Raise it via `MCP_TOOL_TIMEOUT` only when the calling host demonstrably
 * tolerates longer tool requests.
 */
const DEFAULT_MAX_TIMEOUT_MS = 55_000;

/**
 * Default maximum nesting depth for opencode-mcp delegation chains.
 *
 * Depth 0 is the outer host driving this MCP process. The MCP processes that
 * serve agents inside the OpenCode servers it spawns inherit depth 1, so the
 * default of 1 allows one delegation level and makes those delegated agents
 * terminal (their `opencode_*` tools are not registered).
 */
export const DEFAULT_MAX_DELEGATION_DEPTH = 1;

/**
 * Resolve the configurable max clamp (ms) for tool wait timeouts.
 *
 * Precedence: the `MCP_TOOL_TIMEOUT` environment variable wins over an
 * `MCP_TOOL_TIMEOUT=<ms>` CLI arg, which wins over the built-in default of
 * 55000ms. Invalid/non-numeric values fall back to the default.
 *
 * Reads `process.env` / `process.argv` lazily on each call so tests can vary
 * them between invocations without module re-import tricks.
 */
export function getMaxToolTimeoutMs(): number {
  const fromEnv = parsePositiveInt(process.env.MCP_TOOL_TIMEOUT);
  if (fromEnv !== undefined) return fromEnv;

  const argPrefix = "MCP_TOOL_TIMEOUT=";
  const argEntry = process.argv.find((arg) => arg.startsWith(argPrefix));
  if (argEntry !== undefined) {
    const fromArg = parsePositiveInt(argEntry.slice(argPrefix.length));
    if (fromArg !== undefined) return fromArg;
  }

  return DEFAULT_MAX_TIMEOUT_MS;
}

/**
 * Resolve the max nesting depth for delegation chains.
 *
 * Precedence mirrors `MCP_TOOL_TIMEOUT`: `OPENCODE_MCP_MAX_DELEGATION_DEPTH`
 * env var > `OPENCODE_MCP_MAX_DELEGATION_DEPTH=<n>` CLI arg > default (1).
 * Invalid/non-positive values fall back to the default.
 */
export function getMaxDelegationDepth(): number {
  const fromEnv = parsePositiveInt(process.env.OPENCODE_MCP_MAX_DELEGATION_DEPTH);
  if (fromEnv !== undefined) return fromEnv;

  const argPrefix = "OPENCODE_MCP_MAX_DELEGATION_DEPTH=";
  const argEntry = process.argv.find((arg) => arg.startsWith(argPrefix));
  if (argEntry !== undefined) {
    const fromArg = parsePositiveInt(argEntry.slice(argPrefix.length));
    if (fromArg !== undefined) return fromArg;
  }

  return DEFAULT_MAX_DELEGATION_DEPTH;
}

/**
 * Current MCP process delegation depth.
 *
 * The value is inherited from the OpenCode server process this MCP process
 * was spawned by; an outer host starts at depth 0. Invalid values read as 0.
 */
export function getDelegationDepth(): number {
  return parseNonNegativeInt(process.env.OPENCODE_MCP_DEPTH) ?? 0;
}

/**
 * Ancestor OpenCode server ids in the current delegation chain.
 *
 * The last entry is the server hosting this MCP process when it runs inside a
 * delegated agent; an empty chain means this is the outer host process.
 */
export function getDelegationChain(): string[] {
  const raw = process.env.OPENCODE_MCP_CHAIN;
  if (raw === undefined) return [];
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

/** True when this process has reached the configured maximum depth. */
export function isTerminalDelegationDepth(): boolean {
  return getDelegationDepth() >= getMaxDelegationDepth();
}

function parsePositiveInt(value: string | undefined): number | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined;
  return parsed;
}

function parseNonNegativeInt(value: string | undefined): number | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return undefined;
  return parsed;
}
