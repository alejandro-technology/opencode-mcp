import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { jsonError, jsonResult } from "../../../platform/index.js";
import { listServers } from "../../composition.js";

export function registerOpencodeListServers(server: McpServer) {
  server.registerTool(
    "opencode_list_servers",
    {
      description:
        "List OpenCode servers with optional limit, since, and until ISO-8601 date filters. Live servers are always included regardless of filters or limit; stopped servers are newest-first for selection and the response is ordered by started_at. Call this BEFORE opencode_start_server to find active servers/ports and avoid duplicate spawns.",
      inputSchema: {
        limit: z.number().int().min(1).max(200).optional().default(20),
        since: z.string().optional(),
        until: z.string().optional(),
      },
    },
    async (input) => {
      const outcome = await listServers(input);
      return "status" in outcome && outcome.status === "error"
        ? jsonError(outcome)
        : jsonResult(outcome);
    },
  );
}
