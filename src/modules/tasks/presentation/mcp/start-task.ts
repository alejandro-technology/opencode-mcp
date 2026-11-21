import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { jsonError, jsonResult } from "../../../shared/mcp-result.js";
import { validateRelativeCwd, validateRelativePath } from "../../../verification/index.js";
import type { StartTaskInput } from "../../application/dispatch-ports.js";
import { startTask } from "../../application/start-task.js";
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
 * Presentation adapter for `opencode_start_task` (Fase 6C).
 *
 * The start dispatch lives in `tasks/application/start-task.ts`; this file
 * only declares the MCP schema and maps the outcome onto MCP results.
 */
export function registerOpencodeStartTask(server: McpServer) {
  server.registerTool(
    "opencode_start_task",
    {
      description:
        "Delegate a task to an OpenCode agent: create a session and start the prompt without waiting for it to finish",
      inputSchema: {
        server_id: z.string().describe("Id of the server instance to run the task on"),
        directory: z
          .string()
          .optional()
          .describe("Project directory, relative to the server directory unless absolute"),
        workspace_mode: z
          .enum(["shared", "worktree"])
          .default("shared")
          .describe(
            "Use the selected directory directly or create an isolated managed Git worktree",
          ),
        base_ref: z
          .string()
          .optional()
          .describe("Committed Git base for workspace_mode=worktree (default HEAD)"),
        prompt: z.string().describe("Prompt/instructions for the agent"),
        agent: z
          .string()
          .optional()
          .describe(
            "Agent name to delegate to (e.g. 'build', 'plan'). Discover available agents with opencode_list_agents. Omit to use the server's default agent",
          ),
        model: z
          .string()
          .optional()
          .describe(
            "Model override as 'providerID/modelID', copied verbatim from opencode_list_agents output — never guess or construct the id from a model's display name. Overrides the agent's pre-assigned model for this task only. An unknown model is rejected with status 'unknown_model' and the list of available models",
          ),
        expected_changes: z.array(expectedChangeSchema).optional(),
        checks: z.array(checkSchema).optional(),
      },
    },
    async (input: StartTaskInput) => {
      const outcome = await startTask(taskDispatchPorts, input);
      return outcome.kind === "error" ? jsonError(outcome.payload) : jsonResult(outcome.payload);
    },
  );
}
