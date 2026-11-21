import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { jsonError, jsonResult } from "../../../shared/mcp-result.js";
import { validateRelativeCwd, validateRelativePath } from "../../../verification/index.js";
import { continueTask } from "../../application/continue-task.js";
import type { ContinueTaskInput } from "../../application/dispatch-ports.js";
import { taskDispatchPorts } from "../../infrastructure/composition.js";

const expectedChangeSchema = z.object({
  path: z.string().refine(validateRelativePath),
  change: z.enum(["created", "modified", "deleted"]),
});
const checkSchema = z.object({
  executable: z.string().min(1),
  argv: z.array(z.string()),
  cwd: z.string().refine(validateRelativeCwd).optional(),
  timeout_ms: z.number().int().positive().max(300_000).optional(),
});

/**
 * Presentation adapter for `opencode_continue_task` (Fase 6C).
 *
 * The continuation dispatch lives in `tasks/application/continue-task.ts`;
 * this file only declares the MCP schema and maps the outcome onto MCP
 * results.
 */
export function registerOpencodeContinueTask(server: McpServer) {
  server.registerTool(
    "opencode_continue_task",
    {
      description: "Send a follow-up prompt to an existing delegated task's session",
      inputSchema: {
        task_id: z
          .string()
          .describe("Id of the task whose session should receive the follow-up prompt"),
        prompt: z.string().describe("Follow-up prompt/instructions for the agent"),
        agent: z
          .string()
          .optional()
          .describe(
            "Agent name to delegate to (e.g. 'build', 'plan'). Discover available agents with opencode_list_agents. Omit to use the session's current agent",
          ),
        model: z
          .string()
          .optional()
          .describe(
            "Model override as 'providerID/modelID' (e.g. 'opencode-go/glm-5.2'). Overrides the agent's pre-assigned model for this follow-up only. Discover available models with opencode_list_agents",
          ),
        expected_changes: z.array(expectedChangeSchema).optional(),
        checks: z.array(checkSchema).optional(),
      },
    },
    async (input: ContinueTaskInput) => {
      const outcome = await continueTask(taskDispatchPorts, input);
      return outcome.kind === "error" ? jsonError(outcome.payload) : jsonResult(outcome.payload);
    },
  );
}
