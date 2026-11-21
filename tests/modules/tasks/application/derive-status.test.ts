import { describe, expect, it, vi } from "vitest";
import { deriveTaskStatus } from "../../../../src/modules/tasks/application/derive-status.js";
import {
  buildProgress,
  CANCELLED_TASK_MESSAGE,
  EMPTY_TURN_MESSAGE,
  PENDING_STALL_MS,
} from "../../../../src/modules/tasks/domain/status.js";
import { getTask, registerTask, removeTask } from "../../../../src/modules/tasks/index.js";
import { observationGatewayForClient } from "../../../../src/modules/tasks/infrastructure/gateway.js";

const derive = (
  client: unknown,
  sessionId: string,
  taskId: string,
  options?: Parameters<typeof deriveTaskStatus>[3],
) =>
  deriveTaskStatus(
    { registry: { get: getTask }, gateway: observationGatewayForClient(client as never) },
    sessionId,
    taskId,
    options,
  );

describe("deriveTaskStatus", () => {
  it("surfaces response-level HTTP failures from the session status read", async () => {
    const client = {
      session: { status: vi.fn().mockResolvedValue({ error: { message: "HTTP 503" } }) },
    };

    await expect(derive(client, "s1", "task-1")).rejects.toEqual({
      message: "HTTP 503",
    });
  });
  it("returns running when the session is busy", async () => {
    const client = {
      session: { status: vi.fn().mockResolvedValue({ data: { s1: { type: "busy" } } }) },
    };
    const result = await derive(client, "s1", "task-1");
    expect(result).toEqual({ task_id: "task-1", status: "running" });
  });

  it("adds run and direct-session usage from the same busy-path message read", async () => {
    registerTask({
      taskId: "task-1",
      serverId: "srv",
      sessionId: "s1",
      currentRunId: "run-current",
      runs: [{ run_id: "run-current", message_id: "msg-current", startedAt: 1 }],
    });
    const messages = vi.fn().mockResolvedValue({
      data: [
        {
          info: {
            role: "assistant",
            id: "old",
            parentID: "msg-old",
            providerID: "p1",
            modelID: "m1",
            cost: 0.2,
            tokens: { input: 8, output: 2, reasoning: 1, cache: { read: 3, write: 0 } },
          },
          parts: [],
        },
        {
          info: {
            role: "assistant",
            id: "current",
            parentID: "msg-current",
            providerID: "p2",
            modelID: "m2",
            cost: 0,
            tokens: { input: 4, output: 1, reasoning: 0, cache: { read: 1, write: 2 } },
          },
          parts: [],
        },
      ],
    });
    const client = {
      session: {
        status: vi.fn().mockResolvedValue({ data: { s1: { type: "busy" } } }),
        messages,
      },
    };

    const result = await derive(client, "s1", "task-1", {
      includeUsage: true,
    });

    expect(messages).toHaveBeenCalledOnce();
    expect(result.usage?.report).toMatchObject({
      run: { message_count: 1, input: { value: 4 }, reported_cost: { value: 0 } },
      session: { message_count: 2, input: { value: 12 }, reported_cost: { value: 0.2 } },
    });
    expect(result.usage?.report?.scope.subagent_sessions_included).toBe(false);
    removeTask("task-1");
  });

  it("returns unavailable usage without losing busy status when messages cannot be read", async () => {
    const client = {
      session: {
        status: vi.fn().mockResolvedValue({ data: { s1: { type: "busy" } } }),
        messages: vi.fn().mockRejectedValue(new Error("read failed")),
      },
    };
    const result = await derive(client, "s1", "task-1", {
      includeUsage: true,
    });
    expect(result).toMatchObject({
      status: "running",
      usage: { report: null, diagnostic: "usage unavailable: read failed" },
    });
  });

  it("preserves raw non-Error usage read failures in the diagnostic", async () => {
    const client = {
      session: {
        status: vi.fn().mockResolvedValue({ data: { s1: { type: "busy" } } }),
        messages: vi.fn().mockRejectedValue("raw read failure"),
      },
    };
    const result = await derive(client, "s1", "task-raw-usage", {
      includeUsage: true,
    });
    expect(result.usage?.diagnostic).toBe("usage unavailable: raw read failure");
  });

  it("uses usage snapshots on idle pending, stalled, and completed paths", async () => {
    const emptyClient = {
      session: {
        status: vi.fn().mockResolvedValue({ data: {} }),
        messages: vi.fn().mockResolvedValue({ data: [] }),
      },
    };
    const pending = await derive(emptyClient, "s1", "task-pending-usage", {
      includeUsage: true,
    });
    expect(pending).toMatchObject({
      status: "pending",
      usage: { snapshot_kind: "live_observation" },
    });

    registerTask({
      taskId: "task-stalled-usage",
      serverId: "srv",
      sessionId: "s1",
      createdAt: Date.now() - PENDING_STALL_MS - 1,
    });
    const stalled = await derive(emptyClient, "s1", "task-stalled-usage", {
      includeUsage: true,
    });
    expect(stalled).toMatchObject({
      status: "failed",
      usage: { snapshot_kind: "live_observation" },
    });
    removeTask("task-stalled-usage");

    const completedClient = {
      session: {
        status: vi.fn().mockResolvedValue({ data: {} }),
        messages: vi.fn().mockResolvedValue({
          data: [
            {
              info: { role: "assistant", time: { completed: 1 } },
              parts: [{ type: "text", text: "done" }],
            },
          ],
        }),
      },
    };
    const completed = await derive(completedClient, "s1", "task-completed-usage", {
      includeUsage: true,
    });
    expect(completed).toMatchObject({
      status: "completed",
      usage: { snapshot_kind: "live_observation" },
    });
  });

  it("captures usage for cancelled tasks and still propagates progress-only read errors", async () => {
    registerTask({
      taskId: "task-cancel-usage",
      serverId: "srv",
      sessionId: "s1",
      cancelledAt: Date.now(),
    });
    const client = {
      session: {
        status: vi.fn(),
        messages: vi.fn().mockResolvedValue({ data: [] }),
      },
    };
    const cancelled = await derive(client, "s1", "task-cancel-usage", {
      includeUsage: true,
    });
    expect(cancelled.usage?.report).not.toBeNull();
    removeTask("task-cancel-usage");

    registerTask({
      taskId: "task-cancel-usage-error",
      serverId: "srv",
      sessionId: "s1",
      cancelledAt: Date.now(),
    });
    const usageReadFailure = {
      session: {
        status: vi.fn(),
        messages: vi.fn().mockRejectedValue(new Error("cancelled read failed")),
      },
    };
    const unavailableUsage = await derive(usageReadFailure, "s1", "task-cancel-usage-error", {
      includeUsage: true,
    });
    expect(unavailableUsage.usage?.diagnostic).toBe("usage unavailable: cancelled read failed");
    removeTask("task-cancel-usage-error");

    registerTask({
      taskId: "task-cancel-error",
      serverId: "srv",
      sessionId: "s1",
      cancelledAt: Date.now(),
    });
    const failedRead = {
      session: { status: vi.fn(), messages: vi.fn().mockRejectedValue("read denied") },
    };
    await expect(
      derive(failedRead, "s1", "task-cancel-error", { includeProgress: true }),
    ).rejects.toBe("read denied");
    removeTask("task-cancel-error");
  });

  it("returns running when the session is retrying", async () => {
    const client = {
      session: { status: vi.fn().mockResolvedValue({ data: { s1: { type: "retry" } } }) },
    };
    const result = await derive(client, "s1", "task-1");
    expect(result).toEqual({ task_id: "task-1", status: "running" });
  });

  it("returns cancelled for a cancelled task, even though the session says busy", async () => {
    registerTask({
      taskId: "task-killed",
      serverId: "srv",
      sessionId: "s1",
      cancelledAt: Date.now(),
    });
    const client = {
      session: { status: vi.fn().mockResolvedValue({ data: { s1: { type: "busy" } } }) },
    };

    const result = await derive(client, "s1", "task-killed");

    expect(result).toEqual({
      task_id: "task-killed",
      status: "cancelled",
      error: CANCELLED_TASK_MESSAGE,
      progress: undefined,
    });
    // Cancellation short-circuits before any session lookup.
    expect(client.session.status).not.toHaveBeenCalled();
    removeTask("task-killed");
  });

  it("returns cancelled instead of completed for an aborted finished session", async () => {
    registerTask({
      taskId: "task-killed",
      serverId: "srv",
      sessionId: "s1",
      cancelledAt: Date.now(),
    });
    const client = {
      session: {
        status: vi.fn().mockResolvedValue({ data: {} }),
        messages: vi.fn().mockResolvedValue({
          data: [
            {
              info: { role: "assistant", time: { completed: 123 } },
              parts: [{ type: "text", text: "half done" }],
            },
          ],
        }),
      },
    };

    const result = await derive(client, "s1", "task-killed");

    expect(result.status).toBe("cancelled");
    removeTask("task-killed");
  });

  it("reports what a cancelled task managed to touch before the abort", async () => {
    registerTask({
      taskId: "task-killed",
      serverId: "srv",
      sessionId: "s1",
      cancelledAt: Date.now(),
    });
    const client = {
      session: {
        status: vi.fn(),
        messages: vi.fn().mockResolvedValue({
          data: [
            {
              info: { role: "assistant", time: { completed: 1 } },
              parts: [
                {
                  type: "tool",
                  tool: "write",
                  state: { status: "completed", input: { filePath: "a.ts" } },
                },
              ],
            },
            { info: { role: "assistant", time: {} }, parts: [{ type: "text", text: "partial" }] },
          ],
        }),
      },
    };

    const result = await derive(client, "s1", "task-killed", {
      includeProgress: true,
    });

    expect(result.status).toBe("cancelled");
    expect(result.progress).toEqual({
      text_snippet: "partial",
      tool_calls_completed: 1,
      mutating_tool_calls: 1,
      files_touched: ["a.ts"],
    });
    removeTask("task-killed");
  });

  it("omits progress for a cancelled task with no assistant output", async () => {
    registerTask({
      taskId: "task-killed",
      serverId: "srv",
      sessionId: "s1",
      cancelledAt: Date.now(),
    });
    const client = {
      session: { status: vi.fn(), messages: vi.fn().mockResolvedValue({ data: [] }) },
    };

    const result = await derive(client, "s1", "task-killed", {
      includeProgress: true,
    });

    expect(result).toEqual({
      task_id: "task-killed",
      status: "cancelled",
      error: CANCELLED_TASK_MESSAGE,
      progress: undefined,
    });
    removeTask("task-killed");
  });

  it("returns pending when not busy and there is no assistant entry", async () => {
    const client = {
      session: {
        status: vi.fn().mockResolvedValue({ data: {} }),
        messages: vi.fn().mockResolvedValue({ data: [] }),
      },
    };
    const result = await derive(client, "s1", "task-1");
    expect(result).toEqual({ task_id: "task-1", status: "pending" });
  });

  it("returns pending for a recently started task with no assistant entry", async () => {
    registerTask({ taskId: "task-fresh", serverId: "srv", sessionId: "s1", createdAt: Date.now() });
    const client = {
      session: {
        status: vi.fn().mockResolvedValue({ data: {} }),
        messages: vi.fn().mockResolvedValue({ data: [] }),
      },
    };
    const result = await derive(client, "s1", "task-fresh");
    expect(result).toEqual({ task_id: "task-fresh", status: "pending" });
    removeTask("task-fresh");
  });

  it("returns failed when an idle task has no assistant entry past the stall window", async () => {
    registerTask({
      taskId: "task-stalled",
      serverId: "srv",
      sessionId: "s1",
      createdAt: Date.now() - PENDING_STALL_MS - 1,
    });
    const client = {
      session: {
        status: vi.fn().mockResolvedValue({ data: {} }),
        messages: vi.fn().mockResolvedValue({ data: [] }),
      },
    };
    const result = await derive(client, "s1", "task-stalled");
    expect(result).toEqual({
      task_id: "task-stalled",
      status: "failed",
      error:
        "task produced no output after starting; the prompt was likely rejected (e.g. invalid model or agent)",
    });
    removeTask("task-stalled");
  });

  it("returns failed when the assistant entry has an error", async () => {
    const client = {
      session: {
        status: vi.fn().mockResolvedValue({ data: {} }),
        messages: vi.fn().mockResolvedValue({
          data: [{ info: { role: "assistant", error: { name: "OOPS" }, time: {} }, parts: [] }],
        }),
      },
    };
    const result = await derive(client, "s1", "task-1");
    expect(result).toEqual({ task_id: "task-1", status: "failed", error: "OOPS" });
  });

  it("returns completed when the assistant entry finished and produced work", async () => {
    const client = {
      session: {
        status: vi.fn().mockResolvedValue({ data: {} }),
        messages: vi.fn().mockResolvedValue({
          data: [
            {
              info: { role: "assistant", time: { completed: 123 } },
              parts: [{ type: "text", text: "all done" }],
            },
          ],
        }),
      },
    };
    const result = await derive(client, "s1", "task-1");
    expect(result).toEqual({ task_id: "task-1", status: "completed", progress: undefined });
  });

  it("derives status from the active run instead of an earlier completed turn", async () => {
    registerTask({
      taskId: "task-current-run",
      serverId: "srv",
      sessionId: "s1",
      currentRunId: "run-current",
      runs: [{ run_id: "run-current", message_id: "user-current", startedAt: 20 }],
    });
    const client = {
      session: {
        status: vi.fn().mockResolvedValue({ data: {} }),
        messages: vi.fn().mockResolvedValue({
          data: [
            {
              info: { role: "assistant", parentID: "user-previous", time: { completed: 1 } },
              parts: [{ type: "text", text: "old result" }],
            },
            {
              info: { role: "assistant", parentID: "user-current", time: {} },
              parts: [{ type: "text", text: "current work" }],
            },
          ],
        }),
      },
    };

    const result = await derive(client, "s1", "task-current-run");

    expect(result).toEqual({ task_id: "task-current-run", status: "running", progress: undefined });
    removeTask("task-current-run");
  });

  it("includes side-effect evidence on the completed path when includeProgress is true", async () => {
    const client = {
      session: {
        status: vi.fn().mockResolvedValue({ data: {} }),
        messages: vi.fn().mockResolvedValue({
          data: [
            {
              info: { role: "assistant", time: { completed: 123 } },
              parts: [
                { type: "text", text: "done" },
                {
                  type: "tool",
                  tool: "write",
                  state: { status: "completed", input: { filePath: "src/a.ts" } },
                },
              ],
            },
          ],
        }),
      },
    };
    const result = await derive(client, "s1", "task-1", {
      includeProgress: true,
    });
    expect(result).toEqual({
      task_id: "task-1",
      status: "completed",
      progress: {
        text_snippet: "done",
        tool_calls_completed: 1,
        mutating_tool_calls: 1,
        files_touched: ["src/a.ts"],
      },
    });
  });

  it("returns empty, not completed, when the finished turn produced nothing", async () => {
    const client = {
      session: {
        status: vi.fn().mockResolvedValue({ data: {} }),
        messages: vi.fn().mockResolvedValue({
          data: [{ info: { role: "assistant", time: { completed: 123 } }, parts: [] }],
        }),
      },
    };
    const result = await derive(client, "s1", "task-1");
    expect(result).toEqual({
      task_id: "task-1",
      status: "empty",
      error: EMPTY_TURN_MESSAGE,
      progress: undefined,
    });
  });

  it("treats a whitespace-only finished turn as empty and can report its progress", async () => {
    const client = {
      session: {
        status: vi.fn().mockResolvedValue({ data: {} }),
        messages: vi.fn().mockResolvedValue({
          data: [
            {
              info: { role: "assistant", time: { completed: 123 } },
              parts: [{ type: "text", text: "   \n  " }],
            },
          ],
        }),
      },
    };
    const result = await derive(client, "s1", "task-1", {
      includeProgress: true,
    });
    expect(result).toEqual({
      task_id: "task-1",
      status: "empty",
      error: EMPTY_TURN_MESSAGE,
      progress: {
        text_snippet: "   \n  ",
        tool_calls_completed: 0,
        mutating_tool_calls: 0,
        files_touched: [],
      },
    });
  });

  it("returns running when the assistant entry has no completed time and no error", async () => {
    const client = {
      session: {
        status: vi.fn().mockResolvedValue({ data: {} }),
        messages: vi.fn().mockResolvedValue({
          data: [{ info: { role: "assistant", time: {} }, parts: [] }],
        }),
      },
    };
    const result = await derive(client, "s1", "task-1");
    expect(result).toEqual({ task_id: "task-1", status: "running" });
  });

  it("does not call messages when includeProgress is false/absent on the busy path", async () => {
    const messages = vi.fn();
    const client = {
      session: { status: vi.fn().mockResolvedValue({ data: { s1: { type: "busy" } } }), messages },
    };
    const result = await derive(client, "s1", "task-1");
    expect(result).toEqual({ task_id: "task-1", status: "running" });
    expect(messages).not.toHaveBeenCalled();
  });

  it("includes progress on the busy path when includeProgress is true", async () => {
    const client = {
      session: {
        status: vi.fn().mockResolvedValue({ data: { s1: { type: "busy" } } }),
        messages: vi.fn().mockResolvedValue({
          data: [
            {
              info: { role: "assistant" },
              parts: [{ type: "text", text: "hello" }],
            },
          ],
        }),
      },
    };
    const result = await derive(client, "s1", "task-1", {
      includeProgress: true,
    });
    expect(result).toEqual({
      task_id: "task-1",
      status: "running",
      progress: {
        text_snippet: "hello",
        tool_calls_completed: 0,
        mutating_tool_calls: 0,
        files_touched: [],
      },
    });
  });

  it("omits progress on the busy path when there is no assistant entry yet", async () => {
    const client = {
      session: {
        status: vi.fn().mockResolvedValue({ data: { s1: { type: "busy" } } }),
        messages: vi.fn().mockResolvedValue({ data: [] }),
      },
    };
    const result = await derive(client, "s1", "task-1", {
      includeProgress: true,
    });
    expect(result).toEqual({ task_id: "task-1", status: "running", progress: undefined });
  });

  it("includes progress on the not-completed fallback path when includeProgress is true", async () => {
    const client = {
      session: {
        status: vi.fn().mockResolvedValue({ data: {} }),
        messages: vi.fn().mockResolvedValue({
          data: [
            {
              info: { role: "assistant", time: {} },
              parts: [{ type: "text", text: "still working" }],
            },
          ],
        }),
      },
    };
    const result = await derive(client, "s1", "task-1", {
      includeProgress: true,
    });
    expect(result).toEqual({
      task_id: "task-1",
      status: "running",
      progress: {
        text_snippet: "still working",
        tool_calls_completed: 0,
        mutating_tool_calls: 0,
        files_touched: [],
      },
    });
  });

  it("clears elapsed tracking when the run finalizes without disturbing other scopes", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    registerTask({
      taskId: "task-elapsed-cleanup",
      serverId: "srv",
      sessionId: "s1",
      currentRunId: "run-elapsed",
      runs: [{ run_id: "run-elapsed", message_id: "msg-elapsed", startedAt: 1 }],
    });
    const running = [
      {
        type: "tool",
        tool: "bash",
        state: { status: "running", input: {} },
        callID: "call-cleanup",
      },
    ];
    buildProgress(running as never, running as never, "run-elapsed");
    buildProgress(running as never, running as never, "other-run");
    vi.setSystemTime(4_000);
    const client = {
      session: {
        status: vi.fn().mockResolvedValue({ data: {} }),
        messages: vi.fn().mockResolvedValue({
          data: [
            {
              info: { role: "assistant", parentID: "msg-elapsed", time: { completed: 1 } },
              parts: [{ type: "text", text: "done" }],
            },
          ],
        }),
      },
    };
    const terminal = await derive(client, "s1", "task-elapsed-cleanup");
    expect(terminal.status).toBe("completed");
    vi.setSystemTime(9_000);
    const restarted = buildProgress(running as never, running as never, "run-elapsed");
    expect(restarted.current_tool_elapsed_ms).toBe(0);
    const other = buildProgress(running as never, running as never, "other-run");
    expect(other.current_tool_elapsed_ms).toBe(8_000);
    removeTask("task-elapsed-cleanup");
  });
});
