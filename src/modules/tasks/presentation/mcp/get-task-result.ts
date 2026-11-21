import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { jsonError, jsonResult } from "../../../platform/index.js";
import { getTaskResult } from "../../application/get-task-result.js";
import { taskQueryPorts } from "../../infrastructure/composition.js";

/**
 * Presentation adapter for `opencode_get_task_result` (Fase 6B).
 *
 * The result query lives in `tasks/application/get-task-result.ts`; this file
 * only declares the MCP schema and maps the outcome onto MCP results.
 */
export function registerOpencodeGetTaskResult(server: McpServer) {
  server.registerTool(
    "opencode_get_task_result",
    {
      description: "Get a task result and its finalized execution report",
      inputSchema: {
        task_id: z.string().describe("Id of the task to fetch the result for"),
        run_id: z
          .string()
          .optional()
          .describe("Historical run id; defaults to the task's current run"),
      },
    },
    async ({ task_id, run_id }) => {
      const outcome = await getTaskResult(taskQueryPorts, { task_id, run_id });
      return outcome.kind === "error" ? jsonError(outcome.payload) : jsonResult(outcome.payload);
    },
  );
}
