import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { jsonResult } from "../../../shared/mcp-result.js";
import { listServers } from "../../composition.js";

export function registerOpencodeListServers(server: McpServer) {
  server.registerTool(
    "opencode_list_servers",
    {
      description:
        "List every OpenCode server known to this host (active and stopped) with its base URL, port, directory, owner, liveness, and task/session aggregates. Call this BEFORE opencode_start_server to find active servers/ports and avoid duplicate spawns.",
      inputSchema: {},
    },
    async () => {
      return jsonResult(await listServers());
    },
  );
}
