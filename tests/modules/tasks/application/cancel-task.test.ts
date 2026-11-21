import { describe, expect, it, vi } from "vitest";
import { cancelTask } from "../../../../src/modules/tasks/application/cancel-task.js";
import type {
  CancelTaskInput,
  CancelTaskPorts,
} from "../../../../src/modules/tasks/application/dispatch-ports.js";

function makePorts(overrides: Partial<CancelTaskPorts> = {}): CancelTaskPorts {
  return {
    registry: {
      get: vi.fn(() => ({ taskId: "task-1", serverId: "srv-1", sessionId: "session-1" })),
      markCancelled: vi.fn(),
      reserveDispatch: vi.fn(() => true),
      releaseDispatch: vi.fn(),
    },
    resolveTaskGateway: vi.fn(() => ({
      sessionId: "session-1",
      gateway: { abortSession: vi.fn().mockResolvedValue(true) },
    })),
    observers: { observeRun: vi.fn(), finishConfirmedCancellation: vi.fn() },
    ...overrides,
  };
}

const input: CancelTaskInput = { task_id: "task-1" };

describe("cancelTask use case", () => {
  it("rejects unknown tasks", async () => {
    const ports = makePorts({ resolveTaskGateway: vi.fn(() => undefined) });
    const outcome = await cancelTask(ports, input);
    expect(outcome).toMatchObject({ kind: "error", payload: { status: "task_not_found" } });
    expect(ports.registry.reserveDispatch).not.toHaveBeenCalled();
  });

  it("is idempotent for tasks and runs already carrying cancelledAt", async () => {
    const cancelledTask = makePorts({
      registry: {
        ...makePorts().registry,
        get: vi.fn(() => ({
          taskId: "task-1",
          serverId: "srv",
          sessionId: "session-1",
          cancelledAt: 123,
        })),
      },
    });
    expect(await cancelTask(cancelledTask, input)).toEqual({
      kind: "result",
      payload: {
        task_id: "task-1",
        session_id: "session-1",
        status: "cancelled",
        cancelled: false,
        reason: "already_cancelled",
      },
    });
    expect(cancelledTask.registry.markCancelled).not.toHaveBeenCalled();

    const cancelledRun = makePorts({
      registry: {
        ...makePorts().registry,
        get: vi.fn(() => ({
          taskId: "task-1",
          serverId: "srv",
          sessionId: "session-1",
          currentRunId: "run-1",
          runs: [{ run_id: "run-1", message_id: "m", startedAt: 1, cancelledAt: 5 }],
        })),
      },
    });
    expect(await cancelTask(cancelledRun, input)).toMatchObject({
      kind: "result",
      payload: { reason: "already_cancelled" },
    });
  });

  it("refuses to touch an already-finalized run", async () => {
    const ports = makePorts({
      registry: {
        ...makePorts().registry,
        get: vi.fn(() => ({
          taskId: "task-1",
          serverId: "srv",
          sessionId: "session-1",
          currentRunId: "run-1",
          runs: [
            {
              run_id: "run-1",
              message_id: "m",
              startedAt: 1,
              finalizedAt: 2,
              executionState: "completed",
            },
          ],
        })),
      },
    });
    const gateway = ports.resolveTaskGateway();
    expect(await cancelTask(ports, input)).toEqual({
      kind: "result",
      payload: {
        task_id: "task-1",
        session_id: "session-1",
        status: "already_finalized",
        cancelled: false,
        reason: "already_finalized",
        run_status: "completed",
      },
    });
    expect(gateway.gateway.abortSession).not.toHaveBeenCalled();
  });

  it("stamps cancellation only after a confirmed abort", async () => {
    const ports = makePorts();
    const outcome = await cancelTask(ports, input);
    expect(outcome).toEqual({
      kind: "result",
      payload: { task_id: "task-1", session_id: "session-1", status: "cancelled", cancelled: true },
    });
    expect(ports.registry.markCancelled).toHaveBeenCalledWith("task-1");
    expect(ports.observers.finishConfirmedCancellation).toHaveBeenCalledWith("task-1");
    expect(ports.registry.releaseDispatch).toHaveBeenCalledWith("task-1");

    const unconfirmed = makePorts({
      resolveTaskGateway: vi.fn(() => ({
        sessionId: "session-1",
        gateway: { abortSession: vi.fn().mockResolvedValue(false) },
      })),
    });
    const unconfirmedOutcome = await cancelTask(unconfirmed, input);
    expect(unconfirmedOutcome).toMatchObject({
      kind: "error",
      payload: {
        status: "cancellation_not_confirmed",
        message: expect.stringContaining("workspace lease are retained"),
      },
    });
    expect(unconfirmed.registry.markCancelled).not.toHaveBeenCalled();
  });

  it("surfaces abort failures without stamping and reports busy dispatches", async () => {
    const failing = makePorts({
      resolveTaskGateway: vi.fn(() => ({
        sessionId: "session-1",
        gateway: { abortSession: vi.fn().mockRejectedValue(new Error("db down")) },
      })),
    });
    expect(await cancelTask(failing, input)).toEqual({
      kind: "error",
      payload: { task_id: "task-1", status: "error", message: "db down" },
    });
    expect(failing.registry.markCancelled).not.toHaveBeenCalled();
    expect(failing.registry.releaseDispatch).toHaveBeenCalledWith("task-1");

    const busy = makePorts({
      registry: { ...makePorts().registry, reserveDispatch: vi.fn(() => false) },
    });
    expect(await cancelTask(busy, input)).toMatchObject({
      kind: "error",
      payload: { status: "dispatch_in_progress" },
    });
  });
});
