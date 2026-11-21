import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { jsonError, jsonResult } from "../../../shared/mcp-result.js";
import type { StopServerOutcome } from "../../domain/index.js";

export type StopServerFn = (serverId: string) => Promise<StopServerOutcome>;

/**
 * Register the stop tool. The stop use case is injected because its observer
 * drain still lives in legacy `shared/run-observer.ts`; the legacy adapter
 * wraps this registration, so this file imports no legacy runtime module
 * (only the shared result mapper, which is a transitional exception).
 */
export function registerOpencodeStopServer(server: McpServer, stop: StopServerFn) {
  server.registerTool(
    "opencode_stop_server",
    {
      description: "Stop a running OpenCode server instance",
      inputSchema: {
        server_id: z.string().describe("Id of the server instance to stop"),
      },
    },
    async ({ server_id }) => {
      const outcome = await stop(server_id);
      if (outcome.status === "not_found") {
        return jsonError({
          server_id,
          status: "not_found",
          message:
            "server_id is not registered in this MCP process; only ids returned by opencode_start_server can be stopped here",
        });
      }
      if (outcome.status === "cleanup_pending") {
        return jsonError({
          server_id,
          status: "cleanup_pending",
          message:
            "Check process termination could not be confirmed; server and workspace lease remain active. Retry opencode_stop_server after cleanup settles.",
        });
      }
      return jsonResult({ server_id, status: "stopped" });
    },
  );
}
