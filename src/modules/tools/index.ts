import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { isTerminalDelegationDepth } from "../platform/index.js";
import {
  registerOpencodeListAgents,
  registerOpencodeListServers,
  registerOpencodeStartServer,
  registerOpencodeStopServer,
  stopTrackedServer,
} from "../servers/index.js";
import {
  registerOpencodeCancelTask,
  registerOpencodeContinueTask,
  registerOpencodeGetTaskResult,
  registerOpencodeGetTaskStatus,
  registerOpencodeStartTask,
  registerOpencodeWaitForTask,
  stopServerObservers,
} from "../tasks/index.js";
import { cleanupWorkspace, registerOpencodeCleanupWorkspace } from "../workspaces/index.js";

/**
 * Pure tool registry (Fase 7): declares every `opencode_*` tool in a fixed
 * order by delegating to each module's MCP presentation. The only wiring here
 * is the stop-server observer drain, injected from the tasks facade — the
 * servers module cannot import it without a servers<->tasks cycle.
 */
export function registerTools(server: McpServer) {
  // Terminal delegation depth: expose no opencode_* tools at all, so a
  // delegated agent at the maximum nesting level cannot recurse.
  if (isTerminalDelegationDepth()) return;
  registerOpencodeStartServer(server);
  registerOpencodeStopServer(server, (serverId) =>
    stopTrackedServer(serverId, { stopServer: stopServerObservers }),
  );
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
