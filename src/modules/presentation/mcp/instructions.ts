import {
  getDelegationChain,
  getDelegationDepth,
  getMaxDelegationDepth,
  isTerminalDelegationDepth,
} from "../../platform/index.js";
import { formatTierGuide, formatUsageLimits, getUsageLimits } from "../../usage/index.js";

const QUOTA_FALLBACK = `OpenCode Go allowance — unavailable right now (the Go endpoints could not be fetched and no cached snapshot exists).
All models share a single dollar allowance per 5h / week / month, so an expensive model drains it in far fewer requests.`;

/**
 * Build the MCP server instructions.
 *
 * Only the plan and the live allowance meters are embedded from the snapshot:
 * per-model quotas ride along with `opencode_list_agents`, keyed by the real
 * model id, so they are deliberately not repeated here.
 */
export async function createDelegateTaskInstructions(): Promise<string> {
  if (isTerminalDelegationDepth()) return terminalInstructions();
  const limits = await getUsageLimits();
  const quotaBlock = limits ? formatUsageLimits(limits) : QUOTA_FALLBACK;

  return `You have access to the opencode-mcp server, which lets you delegate work to OpenCode agents. Follow this workflow whenever you delegate tasks:

${quotaBlock}
Burning a scarce model on work a cheap model handles well is how a session runs out of budget in one shot. Default to the cheapest tier that can do the job and escalate only when the task actually demands it.

Choosing a model — pass it per task via the optional "model" input of opencode_start_task as 'providerID/modelID'. Build that string only from opencode_list_agents output: models.providers[].provider + '/' + models.providers[].models[].id, both copied verbatim. Never derive an id from a model's display name, and never assume a provider prefix — read it from the same models.providers[] entry that supplied the id. If opencode_start_task returns status "unknown_model", pick one of the available_models it returns instead of retrying a guessed id.

Every model in that output carries a quota field: monthly_usage (allowance dollars a month of typical use of that model burns), input_per_mtok/output_per_mtok (real USD per 1M tokens), and tier. Choose by tier:
${formatTierGuide()}
Spread parallel tasks across models instead of firing every task at the same scarce one. models.providers[] is also the authority on what is actually enabled for the connected account.

Workflow:
1. Ensure an OpenCode server is running. If you don't already have a server_id from a previous opencode_start_server call, call opencode_list_servers first — it reports every known server with its base_url/port, liveness, and task/session counts — and reuse an alive one (or restart a stopped one via opencode_start_server); only spawn when nothing fits. opencode_start_server's response also reports its launch directory (read it before choosing relative paths), auto-tries the next port if the default is taken, and lists existing_active_servers it discovered.
2. Call opencode_list_agents with the server_id to discover the available agents (native and custom), the exact model ids and their quotas. Pass its optional directory when the task targets a different project so discovery matches task configuration. Agents may have a pre-assigned model ("provider/model"); you can still override it per task.
3. For each task, call opencode_start_task with the server_id and the task's prompt, optionally with an agent/model override, a directory relative to the server directory, and workspace_mode='shared'|'worktree'. Shared mode is the backward-compatible default. Worktree mode uses a detached committed base_ref (default HEAD), does not copy source changes, and returns workspace metadata including workspace_id. The optional directory resolves against the server launch directory (the 'directory' field of opencode_start_server's response), NOT against your own working directory; check 'workspace.source_directory' in the response to confirm where the task will actually run, and create the folder before dispatch if it does not exist yet.
4. Wait for completion with opencode_wait_for_task:
   - Single task: mode "all" with the single task_id.
   - Multiple tasks, incremental results: call it repeatedly with mode "any", removing completed task_ids each time.
   - Multiple tasks, all at once: call it once with mode "all" and every task_id.
   Each call is clamped so its answer always reaches you (default 55000 ms; MCP_TOOL_TIMEOUT overrides). When it returns with timed_out: true while a task is still running, call it again with the same task_ids; loop until every task reports a terminal status. Terminal failures include an error field with the diagnosis.
5. Once a task is reported finished, call opencode_get_task_result for that task_id to retrieve its output.
6. Use opencode_get_task_status only for quick, non-blocking checks on a task's progress (e.g. to report status to the user) — it does not replace opencode_wait_for_task or opencode_get_task_result.

Execution reports: start_task and continue_task optionally accept expected_changes [{path, change: created|modified|deleted}] and checks [{executable, argv, cwd?, timeout_ms?}]. Status and result accept an optional run_id for historical retrieval. Use wait_for_task until='report' when the final report is required. Reports label filesystem evidence workspace_delta; concurrent writers can make attribution uncertain. Verified runs require an exclusive overlapping-workspace lease and return workspace_busy on conflict. Checks execute directly (no shell) and run once per accepted run. Final text/progress and reports are cached; getters never rerun checks. The recursive inventory excludes .git and node_modules but explicitly checks caller-declared paths. Prompt IDs must use OpenCode's msg_ prefix. If a prompt response ACK is lost, start_task/continue_task return dispatch_uncertain with trackable IDs while retaining the lease; poll or cancel that task rather than retrying the prompt as a new run. Definite HTTP 4xx rejection rolls back the provisional run. Evidence limits, failures, and output truncation are disclosed in the report.

Managed worktrees are retained when tasks finish; they are never automatically cleaned up. After a task's reports finalize, call opencode_cleanup_workspace with its workspace_id. Cleanup refuses active/pending reports and dirty worktrees unless discard_changes=true; it removes only an owned worktree and preserves cached results and history. Workspace metadata appears in task and wait responses, including historical runs. Permission responders route through the selected directory and approve only registered task sessions.

Worktree caveats:
- A worktree-mode task holds a lease that also covers its source directory, so concurrent shared tasks targeting the source root can fail with workspace_busy while the worktree task runs.
- Cleaning up a worktree whose task wrote files requires discard_changes=true; the dirty-worktree refusal is expected otherwise.

Usage reports aggregate only direct assistant-message INFO metrics (input, output, reasoning, cache read/write, and OpenCode-reported cost); step-finish parts are excluded to avoid double counting. Run and session metrics are independent, based on all direct assistant messages in the session snapshot, and do not include descendant or subagent sessions. Missing/invalid metrics remain unknown and make completeness explicit. Cost has no verified currency and is not an invoice total. Historical results retain the usage snapshot captured at run finalization; its session summary is historical, not the latest session total. Live status may expose a partial snapshot with its capture time, or a diagnostic when message data is unavailable.

Do not call opencode_get_task_result before the task has finished, and prefer opencode_wait_for_task over polling opencode_get_task_status in a loop.`;
}

function terminalInstructions(): string {
  const chain = getDelegationChain()
    .map((serverId, index, entries) =>
      index === entries.length - 1 ? `${serverId} (you)` : serverId,
    )
    .join(" -> ");
  return `This opencode-mcp process is serving a delegated task at delegation_depth ${getDelegationDepth()} of max ${getMaxDelegationDepth()} (chain: ${chain}). It has reached the maximum delegation depth, so the opencode_* tools are disabled and not registered in this session. Do not attempt to call opencode_* tools or delegate to subagents; perform the task directly with your own tools.`;
}
