import { describe, expect, it, vi } from "vitest";
import type {
  StartTaskInput,
  StartTaskPorts,
} from "../../../../src/modules/tasks/application/dispatch-ports.js";
import { startTask } from "../../../../src/modules/tasks/application/start-task.js";

function makePorts(overrides: Partial<StartTaskPorts> = {}): StartTaskPorts {
  const registered: unknown[] = [];
  const released: symbol[] = [];
  const lease = Symbol("lease");
  return {
    registry: {
      register: vi.fn((task) => registered.push(task)),
      get: vi.fn(),
      tasksForServer: vi.fn(() => []),
      allTasks: vi.fn(() => []),
      markCancelled: vi.fn(),
      reserveDispatch: vi.fn(() => true),
      releaseDispatch: vi.fn(),
      acceptRun: vi.fn(),
      snapshotDispatch: vi.fn(),
      rollbackRun: vi.fn(),
      remove: vi.fn(),
    } as StartTaskPorts["registry"],
    servers: {
      getServer: vi.fn(() => ({ serverId: "srv-1", baseUrl: "http://localhost" })),
      resolveGateway: vi.fn(() => ({
        createSession: vi.fn().mockResolvedValue("session-1"),
        availableModels: vi.fn().mockResolvedValue(undefined),
        dispatchPrompt: vi.fn().mockResolvedValue({ state: "accepted" }),
        abortSession: vi.fn().mockResolvedValue(true),
      })),
    },
    permissions: {
      registerSession: vi.fn(),
      unregisterSession: vi.fn(),
    },
    workspaces: {
      createManagedWorkspace: vi.fn(),
      sharedWorkspaceMetadata: vi.fn((sourceDirectory) => ({
        mode: "shared",
        source_directory: sourceDirectory,
        execution_directory: sourceDirectory,
        managed: false,
        state: "active",
      })),
      acquireDispatch: vi.fn(() => () => {}),
      registerWorkspaceSession: vi.fn(() => true),
      associateWorkspaceTask: vi.fn(),
    },
    verification: {
      resolveSourceDirectory: vi.fn().mockResolvedValue("/source"),
      reserveWorkspace: vi.fn().mockResolvedValue(lease),
      releaseWorkspace: vi.fn((symbol: symbol) => released.push(symbol)),
      captureBaseline: vi.fn().mockResolvedValue({ root: "/source", files: new Map() }),
    },
    ids: { messageId: () => "msg_1", taskId: () => "task-1", runId: () => "run-1" },
    observers: { observeRun: vi.fn() },
    ...overrides,
  };
}

const input: StartTaskInput = { server_id: "srv-1", prompt: "do the thing" };

describe("startTask use case", () => {
  it("rejects unknown servers and malformed models before touching any resource", async () => {
    const ports = makePorts({
      servers: {
        getServer: vi.fn(() => undefined),
        resolveGateway: vi.fn(),
      },
    });
    const missing = await startTask(ports, input);
    expect(missing).toEqual({
      kind: "error",
      payload: {
        server_id: "srv-1",
        status: "server_not_found",
        message:
          "server_id is not registered in this MCP process; call opencode_start_server and use the server_id it returned",
      },
    });

    const badModel = await startTask(makePorts(), { ...input, model: "no-slash" });
    expect(badModel).toMatchObject({ kind: "error", payload: { status: "invalid_model" } });
  });

  it("maps directory resolution failures onto frozen payloads", async () => {
    const notFolder = new Error("not a folder") as NodeJS.ErrnoException;
    notFolder.code = "NOT_A_DIRECTORY";
    const ports = makePorts({
      verification: {
        ...makePorts().verification,
        resolveSourceDirectory: vi.fn().mockRejectedValue(notFolder),
      },
    });
    const outcome = await startTask(ports, { ...input, directory: "plain.txt" });
    expect(outcome).toMatchObject({
      kind: "error",
      payload: { status: "invalid_directory", directory: "plain.txt" },
    });

    const enoent = new Error("missing") as NodeJS.ErrnoException;
    enoent.code = "ENOENT";
    const missingPorts = makePorts({
      verification: {
        ...makePorts().verification,
        resolveSourceDirectory: vi.fn().mockRejectedValue(enoent),
      },
    });
    const missing = await startTask(missingPorts, { ...input, directory: "gone" });
    expect(missing).toMatchObject({ kind: "error", payload: { status: "invalid_directory" } });
    expect((missing.payload as { message: string }).message).toContain("does not exist yet");
  });

  it("registers the task, dispatches, and observes the run", async () => {
    const ports = makePorts();
    const outcome = await startTask(ports, input);
    expect(outcome).toEqual({
      kind: "result",
      payload: {
        task_id: "task-1",
        run_id: "run-1",
        server_id: "srv-1",
        session_id: "session-1",
        workspace: expect.objectContaining({ mode: "shared" }),
        status: "pending",
      },
    });
    expect(ports.registry.register).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: "task-1",
        sessionId: "session-1",
        currentRunId: "run-1",
        runs: [expect.objectContaining({ message_id: "msg_1", dispatchState: "accepted" })],
      }),
    );
    expect(ports.observers.observeRun).toHaveBeenCalledWith("task-1", "run-1");
    expect(ports.permissions.registerSession).toHaveBeenCalledWith(
      "srv-1",
      "/source",
      "session-1",
      undefined,
    );
  });

  it("rejects base_ref outside worktree mode and busy workspaces", async () => {
    const baseRef = await startTask(makePorts(), { ...input, base_ref: "HEAD" });
    expect(baseRef).toMatchObject({
      kind: "error",
      payload: { status: "base_ref_requires_worktree" },
    });

    const busy = makePorts({
      verification: {
        ...makePorts().verification,
        reserveWorkspace: vi.fn().mockResolvedValue(undefined),
      },
    });
    const busyOutcome = await startTask(busy, input);
    expect(busyOutcome).toMatchObject({ kind: "error", payload: { status: "workspace_busy" } });
  });

  it("keeps the failed run attached to a managed workspace and drops shared tasks on rejection", async () => {
    const managedWorkspace = {
      workspace_id: "ws-1",
      mode: "worktree",
      source_directory: "/source",
      execution_directory: "/ws",
      managed: true,
      state: "active",
    };
    const lease = Symbol("lease");
    const ports = makePorts({
      workspaces: {
        ...makePorts().workspaces,
        createManagedWorkspace: vi.fn().mockResolvedValue(managedWorkspace),
      },
      verification: {
        ...makePorts().verification,
        reserveWorkspace: vi.fn().mockResolvedValue(lease),
      },
      servers: {
        getServer: vi.fn(() => ({ serverId: "srv-1", baseUrl: "http://localhost" })),
        resolveGateway: vi.fn(() => ({
          createSession: vi.fn().mockResolvedValue("session-1"),
          availableModels: vi.fn().mockResolvedValue(undefined),
          dispatchPrompt: vi
            .fn()
            .mockResolvedValue({ state: "rejected", status: 400, error: "no" }),
          abortSession: vi.fn().mockResolvedValue(true),
        })),
      },
    });
    const rejected = await startTask(ports, { ...input, workspace_mode: "worktree" });
    expect(rejected).toMatchObject({
      kind: "error",
      payload: {
        status: "prompt_rejected",
        task_id: "task-1",
        run_id: "run-1",
        http_status: 400,
        message: "no",
      },
    });
    expect(ports.verification.releaseWorkspace).toHaveBeenCalledWith(lease);
    expect(ports.permissions.unregisterSession).toHaveBeenCalledWith("srv-1", "/ws", "session-1");
    expect(ports.registry.register).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: "task-1",
        workspaceId: "ws-1",
        runs: [
          expect.objectContaining({
            dispatchState: "rejected",
            executionState: "failed",
            reportReady: true,
            workspaceLease: undefined,
          }),
        ],
      }),
    );

    const sharedRejected = makePorts({
      servers: {
        getServer: vi.fn(() => ({ serverId: "srv-1", baseUrl: "http://localhost" })),
        resolveGateway: vi.fn(() => ({
          createSession: vi.fn().mockResolvedValue("session-1"),
          availableModels: vi.fn().mockResolvedValue(undefined),
          dispatchPrompt: vi
            .fn()
            .mockResolvedValue({ state: "rejected", status: 400, error: "no" }),
          abortSession: vi.fn().mockResolvedValue(true),
        })),
      },
    });
    const sharedOutcome = await startTask(sharedRejected, input);
    expect(sharedOutcome).toMatchObject({
      kind: "error",
      payload: { status: "prompt_rejected", message: "no" },
    });
    expect((sharedOutcome.payload as Record<string, unknown>).task_id).toBeUndefined();
    expect(sharedRejected.registry.remove).toHaveBeenCalledWith("task-1");
  });

  it("marks uncertain dispatches and reports them without observers", async () => {
    const ports = makePorts({
      servers: {
        getServer: vi.fn(() => ({ serverId: "srv-1", baseUrl: "http://localhost" })),
        resolveGateway: vi.fn(() => ({
          createSession: vi.fn().mockResolvedValue("session-1"),
          availableModels: vi.fn().mockResolvedValue(undefined),
          dispatchPrompt: vi
            .fn()
            .mockResolvedValue({ state: "uncertain", status: 503, error: "server error" }),
          abortSession: vi.fn().mockResolvedValue(true),
        })),
      },
    });
    const outcome = await startTask(ports, input);
    expect(outcome).toMatchObject({
      kind: "result",
      payload: {
        status: "dispatch_uncertain",
        dispatch: { state: "uncertain", error: "server error", http_status: 503 },
      },
    });
    expect(ports.observers.observeRun).toHaveBeenCalledWith("task-1", "run-1");
  });

  it("releases the provisional lease and reports workspace metadata on late failures", async () => {
    const lease = Symbol("lease");
    const ports = makePorts({
      verification: {
        ...makePorts().verification,
        reserveWorkspace: vi.fn().mockResolvedValue(lease),
        captureBaseline: vi.fn().mockRejectedValue(new Error("inventory failed")),
      },
      ids: {
        messageId: () => "msg_1",
        taskId: () => {
          throw new Error("uuid unavailable");
        },
        runId: () => "run-1",
      },
    });
    const outcome = await startTask(ports, input);
    expect(outcome).toMatchObject({
      kind: "error",
      payload: { status: "error", message: "uuid unavailable" },
    });
    expect(ports.verification.releaseWorkspace).toHaveBeenCalledWith(lease);
  });
});
