import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { jsonError, jsonResult } from "../../../shared/mcp-result.js";
import { listAgents } from "../../composition.js";

const NOT_FOUND_MESSAGE =
  "server_id is not registered in this MCP process; call opencode_start_server and use the server_id it returned";

export function registerOpencodeListAgents(server: McpServer) {
  server.registerTool(
    "opencode_list_agents",
    {
      description:
        "List agents (native and custom) and available models/providers on an OpenCode server instance",
      inputSchema: {
        server_id: z.string().describe("Id of the server instance to query"),
        directory: z
          .string()
          .optional()
          .describe("Project directory, relative to the server directory unless absolute"),
      },
    },
    async ({ server_id, directory }) => {
      const outcome = await listAgents({ serverId: server_id, directory });
      switch (outcome.status) {
        case "ok":
          return jsonResult(outcome.payload);
        case "not_found":
          return jsonError({
            server_id,
            status: "not_found",
            message: NOT_FOUND_MESSAGE,
          });
        case "invalid_directory":
          return jsonError({
            server_id,
            status: "invalid_directory",
            directory: outcome.directory,
            message: outcome.message,
          });
        case "error":
          return jsonError({ server_id, status: "error", message: outcome.message });
      }
    },
  );
}
