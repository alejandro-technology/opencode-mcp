/**
 * Use case: cancel a delegated task by aborting its OpenCode session.
 *
 * Freezes the cancel flow: cancel-wins idempotence, already-finalized runs,
 * the mid-flight abort that must be confirmed before any stamp, and the
 * dispatch-lease release. Stamping happens only after a confirmed abort
 * because an abort alone leaves a completed timestamp on the session.
 */

import type { CancelTaskInput, CancelTaskPorts } from "./dispatch-ports.js";
import { error, result, type TaskToolOutcome } from "./outcome.js";

const UNKNOWN_TASK_MESSAGE =
  "unknown task_id; only ids returned by opencode_start_task or opencode_continue_task are trackable (the MCP process does not persist tasks across restarts)";

export async function cancelTask(
  ports: CancelTaskPorts,
  input: CancelTaskInput,
): Promise<TaskToolOutcome> {
  const { task_id } = input;
  const resolved = ports.resolveTaskGateway(task_id);
  if (!resolved) {
    return error({ task_id, status: "task_not_found", message: UNKNOWN_TASK_MESSAGE });
  }
  const { gateway, sessionId } = resolved;

  const task = ports.registry.get(task_id);
  const currentRun = task?.runs?.find((item) => item.run_id === task.currentRunId);
  if (task?.cancelledAt !== undefined || currentRun?.cancelledAt !== undefined) {
    return result({
      task_id,
      session_id: sessionId,
      status: "cancelled",
      cancelled: false,
      reason: "already_cancelled",
    });
  }
  if (currentRun?.finalizedAt !== undefined || currentRun?.reportReady === true) {
    return result({
      task_id,
      session_id: sessionId,
      status: "already_finalized",
      cancelled: false,
      reason: "already_finalized",
      run_status: currentRun.result?.status ?? currentRun.executionState ?? "finalized",
    });
  }

  if (!ports.registry.reserveDispatch(task_id)) {
    return error({ task_id, status: "dispatch_in_progress" });
  }

  try {
    const confirmed = await gateway.abortSession(sessionId);
    if (!confirmed) {
      return error({
        task_id,
        status: "cancellation_not_confirmed",
        message:
          "OpenCode did not confirm that the session was aborted; task state and workspace lease are retained",
      });
    }
    // Aborting alone leaves no trace: the session's last assistant message
    // still carries a completed timestamp, so status derivation would
    // report `completed` for a task the caller deliberately killed.
    ports.registry.markCancelled(task_id);
    await ports.observers.finishConfirmedCancellation(task_id);

    return result({
      task_id,
      session_id: sessionId,
      status: "cancelled",
      cancelled: true,
    });
  } catch (caught) {
    return error({
      task_id,
      status: "error",
      message: caught instanceof Error ? caught.message : String(caught),
    });
  } finally {
    ports.registry.releaseDispatch(task_id);
  }
}
