import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { jsonError, jsonResult } from "../../../shared/mcp-result.js";
import { startServer } from "../../composition.js";

export function registerOpencodeStartServer(server: McpServer) {
  server.registerTool(
    "opencode_start_server",
    {
      description:
        "Start a headless OpenCode server instance rooted in the working directory of this MCP process. For session-scoped MCP spawns that is the calling session's directory, not necessarily the repository root — read the returned 'directory' field to know the actual launch root",
      inputSchema: {
        port: z
          .number()
          .optional()
          .describe(
            "Port to bind the server on (default 4096). If it is already taken, the next port is tried automatically and the response reports the one actually bound",
          ),
        external_directory: z
          .enum(["read-only", "allow", "deny"])
          .optional()
          .describe(
            "External-directory policy override for this server instance ('read-only' permits reads outside the tree while keeping commands inside it free; 'allow' permits everything; 'deny' walls off the outside). Overrides OPENCODE_MCP_EXTERNAL_DIR and the default",
          ),
      },
    },
    async ({ port, external_directory }) => {
      const outcome = await startServer({ port, externalDirectory: external_directory });
      if (outcome.status === "error") {
        return jsonError({ status: "error", message: outcome.message });
      }
      return jsonResult({
        server_id: outcome.serverId,
        baseUrl: outcome.baseUrl,
        base_url: outcome.baseUrl,
        directory: outcome.directory,
        status: "running",
        permissions: {
          external_directory: outcome.policy,
          auto_approved: true,
        },
        existing_active_servers: outcome.existingActiveServers,
      });
    },
  );
}
