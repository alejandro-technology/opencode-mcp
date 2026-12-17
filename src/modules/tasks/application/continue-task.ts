/**
 * Use case: send a follow-up prompt to an existing delegated task's session.
 *
 * Freezes the continuation flow: previous-run gating, dispatch reservation,
 * managed-workspace dispatch lease, model parsing, baseline capture, run
 * acceptance with a rollback snapshot, prompt classification and the exact
 * error payloads of the legacy tool.
 */

import { injectDelegationContext } from "./delegation-prompt.js";
import type { ContinueTaskInput, ContinueTaskPorts, ProvisionedRun } from "./dispatch-ports.js";
import { error, result, type TaskToolOutcome } from "./outcome.js";
import { parseModel } from "./parse-model.js";

const UNKNOWN_TASK_MESSAGE =
  "unknown task_id; only ids returned by opencode_start_task or opencode_continue_task are trackable (the MCP process does not persist tasks across restarts)";

export async function continueTask(
  ports: ContinueTaskPorts,
  input: ContinueTaskInput,
): Promise<TaskToolOutcome> {
  const { task_id, prompt, agent, model, expected_changes, checks } = input;
  const resolved = ports.resolveTaskGateway(task_id);
  if (!resolved) {
    return error({ task_id, status: "task_not_found", message: UNKNOWN_TASK_MESSAGE });
  }
  const { gateway, sessionId } = resolved;
  const task = ports.registry.get(task_id);
  if (!task) return error({ task_id, status: "task_not_found", message: UNKNOWN_TASK_MESSAGE });
  const previous = task?.runs?.find((run) => run.run_id === task.currentRunId);
  if (previous && !previous.reportReady)
    return error({ task_id, status: "previous_run_reporting" });
  if (previous?.report && previous.finalizationError)
    return error({ task_id, status: "previous_run_unavailable" });
  if (
    previous?.report &&
    !["completed", "failed", "empty", "cancelled"].includes(
      previous.report.verification.execution_state ?? "",
    )
  )
    return error({ task_id, status: "previous_run_unavailable" });

  if (!ports.registry.reserveDispatch(task_id)) {
    return error({ task_id, status: "dispatch_in_progress" });
  }

  const releaseWorkspaceDispatch = ports.workspaces.acquireDispatch(task.workspaceId);
  if (!releaseWorkspaceDispatch) {
    ports.registry.releaseDispatch(task_id);
    return error({ task_id, status: "workspace_removed", workspace: task.workspace });
  }

  let parsedModel: { providerID: string; modelID: string } | undefined;
  if (model !== undefined) {
    parsedModel = parseModel(model);
    if (!parsedModel) {
      releaseWorkspaceDispatch();
      ports.registry.releaseDispatch(task_id);
      return error({
        task_id,
        status: "invalid_model",
        message: "model must be in 'providerID/modelID' format",
        workspace: task.workspace,
      });
    }
  }

  let provisionalLease: symbol | undefined;
  try {
    const verified = Boolean(expected_changes?.length || checks?.length);
    const lease = task?.directory
      ? await ports.verification.reserveWorkspace(task.directory, verified)
      : undefined;
    if (task?.directory && !lease) return error({ task_id, status: "workspace_busy" });
    provisionalLease = lease;
    let baseline:
      | Awaited<ReturnType<ContinueTaskPorts["verification"]["captureBaseline"]>>
      | undefined;
    let baselineRoot: string | undefined;
    let baselineError: string | undefined;
    try {
      if (task?.directory)
        baseline = await ports.verification.captureBaseline(
          task.directory,
          expected_changes?.map((item) => item.path),
        );
    } catch (baselineFailure) {
      baselineRoot = task?.directory;
      baselineError =
        baselineFailure instanceof Error ? baselineFailure.message : String(baselineFailure);
    }
    const runId = ports.ids.runId();
    const messageId = ports.ids.messageId();
    const startedAt = Date.now();
    const previousState = ports.registry.snapshotDispatch(task_id);
    const run: ProvisionedRun = {
      run_id: runId,
      message_id: messageId,
      startedAt,
      baseline,
      baselineRoot,
      baselineError,
      expectedChanges: expected_changes,
      checks,
      workspaceLease: lease,
      controller: new AbortController(),
      dispatchState: "dispatching",
    };
    ports.registry.acceptRun(task_id, run);
    provisionalLease = undefined;
    const outcome = await gateway.dispatchPrompt({
      sessionId,
      messageId,
      text: injectDelegationContext(prompt, task.serverId),
      ...(agent ? { agent } : {}),
      ...(parsedModel ? { model: parsedModel } : {}),
    });
    if (outcome.state === "rejected") {
      ports.registry.rollbackRun(task_id, runId, previousState);
      return error({
        task_id,
        status: "prompt_rejected",
        http_status: outcome.status,
        message: outcome.error,
      });
    }
    run.dispatchState = outcome.state;
    if (outcome.state === "uncertain") run.dispatchError = outcome.error;
    ports.observers.observeRun(task_id, runId);

    return result({
      task_id,
      session_id: sessionId,
      workspace: task.workspace,
      status: outcome.state === "accepted" ? "pending" : "dispatch_uncertain",
      run_id: runId,
      ...(outcome.state === "uncertain"
        ? {
            dispatch: {
              state: outcome.state,
              error: outcome.error,
              http_status: outcome.status,
            },
          }
        : {}),
    });
  } catch (caught) {
    if (provisionalLease) ports.verification.releaseWorkspace(provisionalLease);
    return error({
      task_id,
      status: "error",
      message: caught instanceof Error ? caught.message : String(caught),
      workspace: task.workspace,
    });
  } finally {
    releaseWorkspaceDispatch();
    ports.registry.releaseDispatch(task_id);
  }
}
