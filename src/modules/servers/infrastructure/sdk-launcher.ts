import { type Config, createOpencodeServer } from "@opencode-ai/sdk";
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
  port?: number;
  config: Config;
}): Promise<LaunchedServer> {
  const preferred = request.port ?? DEFAULT_PORT;
  let lastError: unknown;
  for (let attempt = 0; attempt < PORT_ATTEMPTS; attempt++) {
    const port = preferred + attempt;
    try {
      const instance = await createOpencodeServer({
        hostname: "127.0.0.1",
        port,
        timeout: SPAWN_TIMEOUT_MS,
        config: request.config,
      });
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
