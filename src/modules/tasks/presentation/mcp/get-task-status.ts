import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { jsonError, jsonResult } from "../../../platform/index.js";
import { getTaskStatus } from "../../application/get-task-status.js";
import { taskQueryPorts } from "../../infrastructure/composition.js";

/**
 * Presentation adapter for `opencode_get_task_status` (Fase 6B).
 *
 * The status query lives in `tasks/application/get-task-status.ts`; this file
 * only declares the MCP schema and maps the outcome onto MCP results.
 */
export function registerOpencodeGetTaskStatus(server: McpServer) {
  server.registerTool(
    "opencode_get_task_status",
    {
      description:
        "Get the current status of a delegated task. Progress is included by default: partial output, the in-flight tool, and how long it has been running. Set include_progress to false to omit it.",
      inputSchema: {
        task_id: z.string().describe("Id of the task to check"),
        run_id: z
          .string()
          .optional()
          .describe("Historical run id; defaults to the task's current run"),
        include_progress: z
          .boolean()
          .optional()
          .describe(
            "Include partial output and current tool progress (default true); set false to omit progress",
          ),
      },
    },
    async ({ task_id, run_id, include_progress }) => {
      const outcome = await getTaskStatus(taskQueryPorts, { task_id, run_id, include_progress });
      return outcome.kind === "error" ? jsonError(outcome.payload) : jsonResult(outcome.payload);
    },
  );
}
