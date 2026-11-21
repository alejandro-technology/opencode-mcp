import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  registerOpencodeListAgents,
  registerOpencodeListServers,
  registerOpencodeStartServer,
} from "../servers/index.js";
import { cleanupWorkspace, registerOpencodeCleanupWorkspace } from "../workspaces/index.js";
// Tools
import { registerOpencodeCancelTask } from "./cancel_task.js";
import { registerOpencodeContinueTask } from "./continue_task.js";
import { registerOpencodeGetTaskResult } from "./get_task_result.js";
import { registerOpencodeGetTaskStatus } from "./get_task_status.js";
import { registerOpencodeStartTask } from "./start_task.js";
import { registerOpencodeStopServer } from "./stop_server.js";
import { registerOpencodeWaitForTask } from "./wait_for_task.js";

export function registerTools(server: McpServer) {
  registerOpencodeStartServer(server);
  registerOpencodeStopServer(server);
  registerOpencodeListAgents(server);
  registerOpencodeListServers(server);
  registerOpencodeStartTask(server);
  registerOpencodeGetTaskStatus(server);
  registerOpencodeGetTaskResult(server);
  registerOpencodeWaitForTask(server);
  registerOpencodeContinueTask(server);
  registerOpencodeCancelTask(server);
  registerOpencodeCleanupWorkspace(server, cleanupWorkspace);
}
