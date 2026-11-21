import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { jsonError, jsonResult } from "../../../shared/mcp-result.js";
import { cancelTask } from "../../application/cancel-task.js";
import type { CancelTaskInput } from "../../application/dispatch-ports.js";
import { taskDispatchPorts } from "../../infrastructure/composition.js";

/**
 * Presentation adapter for `opencode_cancel_task` (Fase 6C).
 *
 * The cancellation lives in `tasks/application/cancel-task.ts`; this file
 * only declares the MCP schema and maps the outcome onto MCP results.
 */
export function registerOpencodeCancelTask(server: McpServer) {
  server.registerTool(
    "opencode_cancel_task",
    {
      description: "Cancel a delegated task by aborting its OpenCode session",
      inputSchema: {
        task_id: z.string().describe("Id of the task to cancel"),
      },
    },
    async (input: CancelTaskInput) => {
      const outcome = await cancelTask(taskDispatchPorts, input);
      return outcome.kind === "error" ? jsonError(outcome.payload) : jsonResult(outcome.payload);
    },
  );
}
