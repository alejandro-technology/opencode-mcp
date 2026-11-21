import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  registerOpencodeStopServer as registerOpencodeStopServerTool,
  stopTrackedServer,
} from "../servers/index.js";
import { stopServerObservers } from "../shared/run-observer.js";

/**
 * Legacy adapter for `opencode_stop_server` (Fase 4B).
 *
 * The stop use case now lives in `servers/application` and its presentation in
 * `servers/presentation/mcp`; this file only injects the drain that still lives
 * in legacy `shared/run-observer.ts`. Importing that observer from the servers
 * module would create the cycle servers/index → run-observer → opencode-client
 * → servers/index, so it stays here until the run observer relocation
 * (Fase 6/7).
 */
export function registerOpencodeStopServer(server: McpServer) {
  registerOpencodeStopServerTool(server, (serverId) =>
    stopTrackedServer(serverId, { stopServer: stopServerObservers }),
  );
}
