/**
 * Use case: delegate a task to an OpenCode agent.
 *
 * Freezes the start dispatch flow: server/model/directory validation, the
 * shared-vs-worktree workspace paths, baseline capture, run registration,
 * permission scopes, prompt dispatch classification and full rollback on
 * rejection. All side effects arrive through ports; payloads are byte-for-byte
 * the legacy tool's.
 */
import type {
  ExpectedChange,
  VerificationCheck,
} from "../../verification/domain/execution-report.js";
import { injectDelegationContext } from "./delegation-prompt.js";
import type { ProvisionedRun, StartTaskInput, StartTaskPorts } from "./dispatch-ports.js";
import { error, result, type TaskToolOutcome } from "./outcome.js";
import { parseModel } from "./parse-model.js";

const SERVER_NOT_FOUND_MESSAGE =
  "server_id is not registered in this MCP process; call opencode_start_server and use the server_id it returned";

export async function startTask(
  ports: StartTaskPorts,
  input: StartTaskInput,
): Promise<TaskToolOutcome> {
  const {
    server_id,
    prompt,
    agent,
    model,
    expected_changes,
    checks,
    directory,
    workspace_mode,
    base_ref,
  } = input;
  const server = ports.servers.getServer(server_id);
  if (!server) {
    return error({
      server_id,
      status: "server_not_found",
      message: SERVER_NOT_FOUND_MESSAGE,
    });
  }

  let parsedModel: { providerID: string; modelID: string } | undefined;
  if (model !== undefined) {
    parsedModel = parseModel(model);
    if (!parsedModel) {
      return error({
        server_id,
        status: "invalid_model",
        message: "model must be in 'providerID/modelID' format",
      });
    }
  }

  let provisionalLease: symbol | undefined;
  let workspaceMetadata:
    | Awaited<ReturnType<StartTaskPorts["workspaces"]["createManagedWorkspace"]>>
    | undefined;
  let releaseManagedDispatch: (() => void) | undefined;
  try {
    let sourceDirectory: string;
    try {
      sourceDirectory = await ports.verification.resolveSourceDirectory(
        server.directory,
        directory,
      );
    } catch (caught) {
      const code = (caught as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") {
        return error({
          server_id,
          status: "invalid_directory",
          directory,
          message: `directory does not exist yet; paths resolve against the server launch directory (${server.directory}) — create it first or pass an absolute path`,
        });
      }
      if (code === "NOT_A_DIRECTORY") {
        return error({
          server_id,
          status: "invalid_directory",
          directory,
          message: `directory is not a folder; paths resolve against the server launch directory (${server.directory}); use a full absolute path if the server root is not what you expect`,
        });
      }
      throw caught;
    }
    if (base_ref !== undefined && workspace_mode !== "worktree") {
      return error({ server_id, status: "base_ref_requires_worktree" });
    }
    workspaceMetadata =
      workspace_mode === "worktree"
        ? await ports.workspaces.createManagedWorkspace(server_id, sourceDirectory, base_ref)
        : ports.workspaces.sharedWorkspaceMetadata(sourceDirectory);
    const workspace = workspaceMetadata.execution_directory;
    const workspaceId = workspaceMetadata.workspace_id;
    if (workspaceId) {
      releaseManagedDispatch = ports.workspaces.acquireDispatch(workspaceId);
      if (!releaseManagedDispatch) {
        return error({
          server_id,
          status: "workspace_unavailable",
          workspace_id: workspaceId,
          workspace: workspaceMetadata,
        });
      }
    }
    const resolved = ports.servers.resolveGateway(server_id, workspace);
    if (!resolved)
      return error({
        server_id,
        status: "server_not_found",
        message: SERVER_NOT_FOUND_MESSAGE,
        ...(workspaceMetadata.managed
          ? { workspace: workspaceMetadata, workspace_id: workspaceId }
          : {}),
      });
    const gateway = resolved;
    if (parsedModel) {
      const requested = parsedModel;
      // Validate against the server's real provider/model catalog: promptAsync is
      // fire-and-forget, so an unknown model would otherwise fail silently and the
      // task would look stuck forever. Skip validation if the catalog is unavailable.
      const providers = await gateway.availableModels();
      if (providers) {
        const provider = providers.find((entry) => entry.id === requested.providerID);
        if (!provider || !(requested.modelID in provider.models)) {
          return error({
            server_id,
            status: "unknown_model",
            model,
            ...(workspaceMetadata.managed
              ? { workspace: workspaceMetadata, workspace_id: workspaceId }
              : {}),
            message:
              "model is not available on this server; copy an exact 'providerID/modelID' from opencode_list_agents (or from available_models below) instead of guessing",
            available_models: providers.flatMap((entry) =>
              Object.keys(entry.models).map((m) => `${entry.id}/${m}`),
            ),
          });
        }
      }
    }

    const verified = Boolean(expected_changes?.length || checks?.length);
    const lease = await ports.verification.reserveWorkspace(workspace, verified);
    if (!lease) {
      return error({
        server_id,
        status: "workspace_busy",
        workspace: workspaceMetadata,
        workspace_id: workspaceId,
      });
    }
    provisionalLease = lease;

    const sessionId = await gateway.createSession(prompt.slice(0, 60));
    if (!sessionId) {
      ports.verification.releaseWorkspace(lease);
      provisionalLease = undefined;
      return error({
        server_id,
        status: "error",
        message: "failed to create session",
        ...(workspaceMetadata?.managed
          ? { workspace: workspaceMetadata, workspace_id: workspaceMetadata.workspace_id }
          : {}),
      });
    }

    if (workspaceId) {
      if (!ports.workspaces.registerWorkspaceSession(workspaceId, sessionId)) {
        ports.verification.releaseWorkspace(lease);
        provisionalLease = undefined;
        return error({
          server_id,
          status: "workspace_unavailable",
          workspace_id: workspaceId,
          workspace: workspaceMetadata,
        });
      }
    } else {
      ports.permissions.registerSession(
        server_id,
        sourceDirectory,
        sessionId,
        server.permissionPolicy,
      );
    }
    let baseline:
      | Awaited<ReturnType<StartTaskPorts["verification"]["captureBaseline"]>>
      | undefined;
    let baselineRoot: string | undefined;
    let baselineError: string | undefined;
    try {
      baseline = await ports.verification.captureBaseline(
        workspace,
        expected_changes?.map((item) => item.path),
      );
    } catch (baselineFailure) {
      baselineRoot = workspace;
      baselineError =
        baselineFailure instanceof Error ? baselineFailure.message : String(baselineFailure);
    }

    const taskId = ports.ids.taskId();
    const runId = ports.ids.runId();
    const messageId = ports.ids.messageId();
    const startedAt = Date.now();
    const run: ProvisionedRun = {
      run_id: runId,
      message_id: messageId,
      startedAt,
      expectedChanges: expected_changes as ExpectedChange[] | undefined,
      checks: checks as VerificationCheck[] | undefined,
      baseline,
      baselineRoot,
      baselineError,
      workspaceLease: lease,
      controller: new AbortController(),
      dispatchState: "dispatching" as const,
    };
    ports.registry.register({
      taskId,
      serverId: server_id,
      sessionId,
      directory: workspace,
      workspace: workspaceMetadata,
      workspaceId,
      createdAt: startedAt,
      currentRunId: runId,
      runs: [run],
    });
    provisionalLease = undefined;
    if (workspaceId) ports.workspaces.associateWorkspaceTask(workspaceId, taskId);

    const outcome = await gateway.dispatchPrompt({
      sessionId,
      messageId,
      text: injectDelegationContext(prompt, server_id),
      ...(agent ? { agent } : {}),
      ...(parsedModel ? { model: parsedModel } : {}),
    });
    if (outcome.state === "rejected") {
      if (workspaceId) {
        run.dispatchState = "rejected";
        run.executionState = "failed";
        run.reportReady = true;
        run.result = {
          task_id: taskId,
          run_id: runId,
          status: "failed",
          result: null,
          error: outcome.error,
        };
        ports.verification.releaseWorkspace(lease);
        run.workspaceLease = undefined;
      } else {
        ports.registry.remove(taskId);
      }
      ports.permissions.unregisterSession(server_id, workspace, sessionId);
      return error({
        server_id,
        task_id: workspaceId ? taskId : undefined,
        run_id: workspaceId ? runId : undefined,
        status: "prompt_rejected",
        http_status: outcome.status,
        message: outcome.error,
        workspace: workspaceMetadata,
        workspace_id: workspaceMetadata.workspace_id,
      });
    }
    run.dispatchState = outcome.state;
    if (outcome.state === "uncertain") run.dispatchError = outcome.error;
    ports.observers.observeRun(taskId, runId);

    return result({
      task_id: taskId,
      run_id: runId,
      server_id,
      session_id: sessionId,
      workspace: workspaceMetadata,
      ...(workspaceId ? { workspace_id: workspaceId } : {}),
      status: outcome.state === "accepted" ? "pending" : "dispatch_uncertain",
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
      server_id,
      status: "error",
      message: caught instanceof Error ? caught.message : String(caught),
      ...(workspaceMetadata?.managed
        ? { workspace: workspaceMetadata, workspace_id: workspaceMetadata.workspace_id }
        : {}),
    });
  } finally {
    releaseManagedDispatch?.();
  }
}
