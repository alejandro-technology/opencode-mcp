import { type Config, createOpencodeServer } from "@opencode-ai/sdk";
import {
  getDelegationChain,
  getDelegationDepth,
  getMaxDelegationDepth,
} from "../../platform/index.js";
import type { LaunchedServer } from "../domain/server.js";

const DEFAULT_PORT = 4096;
/** Extra spawn time beyond the SDK's own 5s default; cold starts can be slow. */
const SPAWN_TIMEOUT_MS = 10_000;
/** How many ports in total are tried (preferred and consecutive fallbacks). */
const PORT_ATTEMPTS = 3;

/**
 * Spawn the server on the requested port, walking to the next one when it is
 * already in use. Nested chains hit this constantly: two MCP instances both
 * default to 4096, and the second spawn used to fail with a bare exit-code
 * error that callers had no basis to retry.
 */
export async function launchOnFreePort(request: {
  serverId: string;
  port?: number;
  config: Config;
}): Promise<LaunchedServer> {
  const preferred = request.port ?? DEFAULT_PORT;
  const childEnv = {
    OPENCODE_MCP_DEPTH: String(getDelegationDepth() + 1),
    OPENCODE_MCP_CHAIN: [...getDelegationChain(), request.serverId].join(","),
    // Resolve the max once here so descendants see the same value even when
    // the outer host configured it through argv rather than env.
    OPENCODE_MCP_MAX_DELEGATION_DEPTH: String(getMaxDelegationDepth()),
  };
  let lastError: unknown;
  for (let attempt = 0; attempt < PORT_ATTEMPTS; attempt++) {
    const port = preferred + attempt;
    try {
      const instance = await withDelegationEnv(childEnv, () =>
        createOpencodeServer({
          hostname: "127.0.0.1",
          port,
          timeout: SPAWN_TIMEOUT_MS,
          config: request.config,
        }),
      );
      return instance;
    } catch (error) {
      lastError = error;
    }
  }
  const message =
    lastError instanceof Error
      ? `${lastError.message}. Tried ports ${preferred}..${preferred + PORT_ATTEMPTS - 1} and none started; retry with a explicit free 'port' if this persists`
      : "all attempted ports failed to start an OpenCode server";
  throw lastError instanceof Error ? new Error(message) : lastError;
}

/**
 * Set the child-only delegation env vars around the synchronous spawn side of
 * `createOpencodeServer` (`process.env` is read before its first await), then
 * restore this process' own values immediately.
 */
function withDelegationEnv<T>(env: Record<string, string>, run: () => Promise<T>): Promise<T> {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(env)) {
    previous.set(key, process.env[key]);
    process.env[key] = value;
  }
  try {
    return run();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}
