import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { getMaxToolTimeoutMs, jsonError, jsonResult } from "../../../platform/index.js";
import { waitForTasks } from "../../application/wait-for-tasks.js";
import { taskQueryPorts } from "../../infrastructure/composition.js";

const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_POLL_INTERVAL_MS = 2_500;

/**
 * Presentation adapter for `opencode_wait_for_task` (Fase 6B).
 *
 * The wait loop lives in `tasks/application/wait-for-tasks.ts`; this file only
 * declares the MCP schema, resolves the server-side clamp, and maps the
 * outcome onto MCP results.
 */
export function registerOpencodeWaitForTask(server: McpServer) {
  server.registerTool(
    "opencode_wait_for_task",
    {
      description:
        "Long-poll one or more delegated tasks until they finish or the timeout elapses. Use mode 'all' to wait for all tasks, or 'any' to return as soon as one completes. Running tasks include progress by default (partial output, the in-flight tool, and how long it has been running); set include_progress to false to omit it, or true to also enrich unfinished tasks right before returning.",
      inputSchema: {
        task_ids: z.string().array().min(1).describe("IDs of tasks to wait for"),
        mode: z
          .enum(["all", "any"])
          .default("all")
          .describe("'all': return when all tasks finish, 'any': return when one finishes"),
        timeout_ms: z
          .number()
          .optional()
          .describe(`Max time to wait in milliseconds (default ${DEFAULT_TIMEOUT_MS})`),
        poll_interval_ms: z
          .number()
          .optional()
          .describe(
            `Time between status checks in milliseconds (default ${DEFAULT_POLL_INTERVAL_MS})`,
          ),
        until: z
          .enum(["execution", "report"])
          .optional()
          .describe("Wait for execution (default) or finalized execution report"),
        include_progress: z
          .boolean()
          .optional()
          .describe(
            "Progress is included by default for running tasks. Set false to omit it; set true to also best-effort enrich unfinished tasks right before returning, without extending the wait deadline",
          ),
      },
    },
    async ({
      task_ids,
      mode = "all",
      timeout_ms,
      poll_interval_ms,
      include_progress,
      until = "execution",
    }) => {
      const outcome = await waitForTasks(taskQueryPorts, {
        task_ids,
        mode,
        timeout_ms,
        poll_interval_ms,
        include_progress,
        until,
        max_timeout_ms: getMaxToolTimeoutMs(),
      });
      return outcome.kind === "error" ? jsonError(outcome.payload) : jsonResult(outcome.payload);
    },
  );
}
