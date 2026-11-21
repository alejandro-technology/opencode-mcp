import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  registerOpencodeListAgents,
  registerOpencodeListServers,
  registerOpencodeStartServer,
} from "../servers/index.js";
// Task command presentations (Fase 6C) live in the tasks module now.
import {
  registerOpencodeCancelTask,
  registerOpencodeContinueTask,
  registerOpencodeStartTask,
} from "../tasks/index.js";
import { cleanupWorkspace, registerOpencodeCleanupWorkspace } from "../workspaces/index.js";
// Tools
import { registerOpencodeGetTaskResult } from "./get_task_result.js";
import { registerOpencodeGetTaskStatus } from "./get_task_status.js";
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
