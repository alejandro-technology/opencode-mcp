import { describe, expect, it, vi } from "vitest";
import { continueTask } from "../../../../src/modules/tasks/application/continue-task.js";
import type {
  ContinueTaskInput,
  ContinueTaskPorts,
} from "../../../../src/modules/tasks/application/dispatch-ports.js";

function makePorts(overrides: Partial<ContinueTaskPorts> = {}): ContinueTaskPorts {
  return {
    registry: {
      get: vi.fn(() => ({
        taskId: "task-1",
        serverId: "srv-1",
        sessionId: "session-1",
        directory: "/workspace",
        workspace: {
          mode: "shared",
          execution_directory: "/workspace",
          managed: false,
          state: "active",
        },
      })),
      reserveDispatch: vi.fn(() => true),
      releaseDispatch: vi.fn(),
      acceptRun: vi.fn(),
      snapshotDispatch: vi.fn(() => ({ currentRunId: "run-old", createdAt: 1 })),
      rollbackRun: vi.fn(),
    },
    resolveTaskGateway: vi.fn(() => ({
      sessionId: "session-1",
      gateway: { dispatchPrompt: vi.fn().mockResolvedValue({ state: "accepted" }) },
    })),
    workspaces: { acquireDispatch: vi.fn(() => () => {}) },
    verification: {
      reserveWorkspace: vi.fn().mockResolvedValue(Symbol("lease")),
      releaseWorkspace: vi.fn(),
      captureBaseline: vi.fn().mockResolvedValue({ root: "/workspace", files: new Map() }),
    },
    ids: { messageId: () => "msg_2", taskId: () => "task-1", runId: () => "run-2" },
    observers: { observeRun: vi.fn(), finishConfirmedCancellation: vi.fn() },
    ...overrides,
  };
}

const input: ContinueTaskInput = { task_id: "task-1", prompt: "keep going" };

describe("continueTask use case", () => {
  it("rejects unknown tasks before reserving anything", async () => {
    const ports = makePorts({ resolveTaskGateway: vi.fn(() => undefined) });
    const outcome = await continueTask(ports, input);
    expect(outcome).toMatchObject({ kind: "error", payload: { status: "task_not_found" } });
    expect(ports.registry.reserveDispatch).not.toHaveBeenCalled();
  });

  it("gates on the previous run's report state", async () => {
    const reporting = makePorts({
      registry: {
        ...makePorts().registry,
        get: vi.fn(() => ({
          taskId: "task-1",
          serverId: "srv-1",
          sessionId: "session-1",
          currentRunId: "run-old",
          runs: [{ run_id: "run-old", message_id: "m", startedAt: 1, reportReady: false }],
        })),
      },
    });
    expect(await continueTask(reporting, input)).toMatchObject({
      kind: "error",
      payload: { status: "previous_run_reporting" },
    });

    const unavailable = makePorts({
      registry: {
        ...makePorts().registry,
        get: vi.fn(() => ({
          taskId: "task-1",
          serverId: "srv-1",
          sessionId: "session-1",
          currentRunId: "run-old",
          runs: [
            {
              run_id: "run-old",
              message_id: "m",
              startedAt: 1,
              reportReady: true,
              report: { verification: { execution_state: "pending" } },
            },
          ],
        })),
      },
    });
    expect(await continueTask(unavailable, input)).toMatchObject({
      kind: "error",
      payload: { status: "previous_run_unavailable" },
    });
  });

  it("accepts a run, dispatches, and observes", async () => {
    const ports = makePorts();
    const outcome = await continueTask(ports, input);
    expect(outcome).toEqual({
      kind: "result",
      payload: {
        task_id: "task-1",
        session_id: "session-1",
        workspace: expect.objectContaining({ mode: "shared" }),
        status: "pending",
        run_id: "run-2",
      },
    });
    expect(ports.registry.acceptRun).toHaveBeenCalledWith(
      "task-1",
      expect.objectContaining({ run_id: "run-2", message_id: "msg_2" }),
    );
    expect(ports.observers.observeRun).toHaveBeenCalledWith("task-1", "run-2");
    expect(ports.registry.releaseDispatch).toHaveBeenCalledWith("task-1");
  });

  it("rolls back the provisional run on definite rejection", async () => {
    const ports = makePorts({
      resolveTaskGateway: vi.fn(() => ({
        sessionId: "session-1",
        gateway: {
          dispatchPrompt: vi
            .fn()
            .mockResolvedValue({ state: "rejected", status: 422, error: "nope" }),
        },
      })),
    });
    const outcome = await continueTask(ports, input);
    expect(outcome).toMatchObject({
      kind: "error",
      payload: { status: "prompt_rejected", http_status: 422, message: "nope" },
    });
    expect(ports.registry.rollbackRun).toHaveBeenCalledWith("task-1", "run-2", {
      currentRunId: "run-old",
      createdAt: 1,
    });
  });

  it("retains the run and lease after an uncertain dispatch", async () => {
    const lease = Symbol("lease");
    const ports = makePorts({
      verification: {
        ...makePorts().verification,
        reserveWorkspace: vi.fn().mockResolvedValue(lease),
      },
      resolveTaskGateway: vi.fn(() => ({
        sessionId: "session-1",
        gateway: {
          dispatchPrompt: vi
            .fn()
            .mockResolvedValue({ state: "uncertain", error: "connection reset" }),
        },
      })),
    });
    const outcome = await continueTask(ports, input);
    expect(outcome).toMatchObject({
      kind: "result",
      payload: { status: "dispatch_uncertain", dispatch: { error: "connection reset" } },
    });
    expect(ports.verification.releaseWorkspace).not.toHaveBeenCalled();
    expect(ports.registry.acceptRun).toHaveBeenCalledWith(
      "task-1",
      expect.objectContaining({ workspaceLease: lease, dispatchState: "uncertain" }),
    );
  });

  it("returns workspace_removed and dispatch_in_progress without dispatching", async () => {
    const removed = makePorts({ workspaces: { acquireDispatch: vi.fn(() => undefined) } });
    const removedOutcome = await continueTask(removed, input);
    expect(removedOutcome).toMatchObject({
      kind: "error",
      payload: { status: "workspace_removed" },
    });
    expect(removed.registry.releaseDispatch).toHaveBeenCalledWith("task-1");

    const busy = makePorts({
      registry: {
        ...makePorts().registry,
        reserveDispatch: vi.fn(() => false),
      },
    });
    expect(await continueTask(busy, input)).toMatchObject({
      kind: "error",
      payload: { status: "dispatch_in_progress" },
    });
  });
});
