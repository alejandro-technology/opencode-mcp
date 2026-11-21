import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { jsonError, jsonResult } from "../../../shared/mcp-result.js";
import type {
  CleanupWorkspaceInput,
  CleanupWorkspaceOutcome,
} from "../../application/cleanup-workspace.js";

export type CleanupWorkspaceFn = (input: CleanupWorkspaceInput) => Promise<CleanupWorkspaceOutcome>;

/**
 * Register the cleanup tool. The cleanup use case is injected because its
 * task-dispatch reservation still lives in legacy `shared/task-registry.ts`
 * and is wired by the composition root, so this file imports no legacy
 * runtime module (only the shared result mapper, a transitional exception).
 */
export function registerOpencodeCleanupWorkspace(server: McpServer, cleanup: CleanupWorkspaceFn) {
  server.registerTool(
    "opencode_cleanup_workspace",
    {
      description: "Remove a managed Git workspace after its task reports are finalized",
      inputSchema: {
        workspace_id: z.string().describe("Owned workspace_id returned by opencode_start_task"),
        discard_changes: z
          .boolean()
          .optional()
          .describe("Explicitly discard changes inside this owned worktree"),
      },
    },
    async ({ workspace_id, discard_changes = false }) => {
      const outcome = await cleanup({ workspace_id, discard_changes });
      if (outcome.kind === "removed") {
        return jsonResult({ workspace_id, status: "removed", workspace: outcome.workspace });
      }
      return jsonError({
        workspace_id,
        ...(outcome.task_id !== undefined ? { task_id: outcome.task_id } : {}),
        ...(outcome.run_id !== undefined ? { run_id: outcome.run_id } : {}),
        status: outcome.status,
        ...(outcome.message !== undefined ? { message: outcome.message } : {}),
      });
    },
  );
}
