import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerTask, removeTask } from "../../../../src/modules/tasks/index.js";
import { createFakeMcpServer } from "../../../../src/test-utils/fake-mcp-server.js";

const resolveGatewayMock = vi.fn();
const deriveTaskStatusMock = vi.fn();

vi.mock("../../../../src/modules/tasks/infrastructure/gateway.js", () => ({
  resolveTaskGateway: (...args: unknown[]) => resolveGatewayMock(...args),
}));
vi.mock("../../../../src/modules/tasks/application/derive-status.js", () => ({
  deriveTaskStatus: (...args: unknown[]) => deriveTaskStatusMock(...args),
}));

const { registerOpencodeWaitForTask } = await import(
  "../../../../src/modules/tasks/presentation/mcp/wait-for-task.js"
);

describe("opencode_wait_for_task", () => {
  beforeEach(() => {
    resolveGatewayMock.mockReset();
    deriveTaskStatusMock.mockReset();
    delete process.env.MCP_TOOL_TIMEOUT;
  });

  afterEach(() => {
    vi.useRealTimers();
    for (const taskId of [
      "report-unavailable",
      "report-pending-no-backend",
      "report-pending",
      "report-error-fallback",
    ])
      removeTask(taskId);
  });

  it("returns not_found when any task cannot be resolved (fail-fast)", async () => {
    resolveGatewayMock.mockImplementation((id: string) => {
      if (id === "missing") return undefined;
      return { client: {}, sessionId: "s1" };
    });
    const fake = createFakeMcpServer();
    registerOpencodeWaitForTask(fake.server);
    const handler = fake.getHandler();

    const result = await handler({ task_ids: ["task-1", "missing"] });

    expect(result).toEqual({
      isError: true,
      content: [
        {
          type: "text",
          text: JSON.stringify({
            task_ids: ["missing"],
            status: "not_found",
            message:
              "unknown task_id(s); only ids returned by opencode_start_task or opencode_continue_task are trackable (the MCP process does not persist tasks across restarts)",
          }),
        },
      ],
    });
    expect(deriveTaskStatusMock).not.toHaveBeenCalled();
  });

  it("returns finalized unavailable reports without requiring the stopped backend", async () => {
    registerTask({
      taskId: "report-unavailable",
      serverId: "srv",
      sessionId: "s1",
      currentRunId: "run-1",
      runs: [
        {
          run_id: "run-1",
          message_id: "msg-1",
          startedAt: 1,
          reportReady: true,
          executionState: "pending",
          usage: {
            captured_at: "2026-10-07T00:00:00.000Z",
            snapshot_kind: "run_finalization",
            report: null,
            diagnostic: "usage unavailable: observer failed",
          },
          result: {
            task_id: "report-unavailable",
            run_id: "run-1",
            status: "unavailable",
            result: null,
            error: "observer failed",
          },
          report: {
            changes: [],
            verification: { state: "unavailable", checks: [], execution_state: "pending" },
            diagnostics: ["inventory unavailable"],
            evidence: {
              source: "workspace_delta",
              inventory_scope: "recursive_except_git_and_node_modules_plus_explicit_paths",
              complete: false,
              errors: ["inventory unavailable"],
              attribution: "uncertain_shared_workspace",
            },
          },
        },
      ],
    });
    resolveGatewayMock.mockReturnValue(undefined);
    const fake = createFakeMcpServer();
    registerOpencodeWaitForTask(fake.server);
    const payload = JSON.parse(
      (
        await fake.getHandler()({
          task_ids: ["report-unavailable"],
          until: "report",
          timeout_ms: 1_000,
        })
      ).content[0].text,
    );
    expect(payload.timed_out).toBe(false);
    expect(payload.tasks[0].verification.state).toBe("unavailable");
    expect(payload.tasks[0].diagnostics).toEqual(["inventory unavailable"]);
    expect(payload.tasks[0].usage).toMatchObject({
      snapshot_kind: "run_finalization",
      report: null,
    });
    const executionWait = await fake.getHandler()({
      task_ids: ["report-unavailable"],
      until: "execution",
      timeout_ms: 1,
      poll_interval_ms: 500,
    });
    expect(JSON.parse(executionWait.content[0].text).timed_out).toBe(true);
    removeTask("report-unavailable");
  });

  it("includes uncertain dispatch details in finalized wait reports", async () => {
    registerTask({
      taskId: "uncertain-wait",
      serverId: "srv",
      sessionId: "session",
      workspace: {
        mode: "worktree",
        workspace_id: "workspace-uncertain",
        source_directory: "/src",
        execution_directory: "/work",
        managed: true,
        state: "active",
      },
      currentRunId: "run-uncertain",
      runs: [
        {
          run_id: "run-uncertain",
          message_id: "msg-uncertain",
          startedAt: 1,
          reportReady: true,
          executionState: "completed",
          dispatchState: "uncertain",
          dispatchError: "ACK lost",
          result: {
            task_id: "uncertain-wait",
            run_id: "run-uncertain",
            status: "completed",
            result: "done",
          },
        },
      ],
    });
    resolveGatewayMock.mockReturnValue(undefined);
    const fake = createFakeMcpServer();
    registerOpencodeWaitForTask(fake.server);
    const result = await fake.getHandler()({ task_ids: ["uncertain-wait"], until: "report" });
    expect(JSON.parse(result.content[0].text).tasks[0].dispatch).toEqual({
      state: "uncertain",
      error: "ACK lost",
    });
    removeTask("uncertain-wait");
  });

  it("surfaces the cached failure diagnosis on terminal trouble statuses", async () => {
    const reportReadyRun = (result: unknown) => ({
      run_id: "run-x",
      message_id: "msg-x",
      startedAt: 1,
      reportReady: true,
      executionState: "failed" as const,
      result,
    });
    registerTask({
      taskId: "diag-inject-error",
      serverId: "srv",
      sessionId: "s1",
      currentRunId: "run-x",
      runs: [reportReadyRun({ task_id: "diag-inject-error", status: "failed", error: "rejected" })],
    });
    registerTask({
      taskId: "diag-inject-message",
      serverId: "srv",
      sessionId: "s1",
      currentRunId: "run-x",
      runs: [
        reportReadyRun({ task_id: "diag-inject-message", status: "empty", message: "empty turn" }),
      ],
    });
    registerTask({
      taskId: "diag-plain-failure",
      serverId: "srv",
      sessionId: "s1",
      currentRunId: "run-x",
      runs: [reportReadyRun({ task_id: "diag-plain-failure", status: "failed" })],
    });
    registerTask({
      taskId: "diag-derive-message",
      serverId: "srv",
      sessionId: "s1",
      currentRunId: "run-x",
      runs: [{ run_id: "run-x", message_id: "msg-x", startedAt: 1 }],
    });
    registerTask({
      taskId: "diag-preserved-error",
      serverId: "srv",
      sessionId: "s1",
      currentRunId: "run-x",
      runs: [{ run_id: "run-x", message_id: "msg-x", startedAt: 1 }],
    });
    resolveGatewayMock.mockReturnValue({ sessionId: "s1", gateway: {} });
    deriveTaskStatusMock.mockImplementation(async (_c, _s, taskId) =>
      taskId === "diag-derive-message"
        ? { task_id: taskId, status: "empty", message: "turn had no work" }
        : { task_id: taskId, status: "failed", error: "kept" },
    );
    const fake = createFakeMcpServer();
    registerOpencodeWaitForTask(fake.server);

    const payload = JSON.parse(
      (
        await fake.getHandler()({
          task_ids: [
            "diag-inject-error",
            "diag-inject-message",
            "diag-plain-failure",
            "diag-derive-message",
            "diag-preserved-error",
          ],
          timeout_ms: 1,
        })
      ).content[0].text as string,
    );

    expect(
      payload.tasks.find((t: { task_id: string }) => t.task_id === "diag-inject-error").error,
    ).toBe("rejected");
    expect(
      payload.tasks.find((t: { task_id: string }) => t.task_id === "diag-inject-message").error,
    ).toBe("empty turn");
    const plain = payload.tasks.find(
      (t: { task_id: string }) => t.task_id === "diag-plain-failure",
    );
    expect(plain.error).toBeUndefined();
    const deriveMessage = payload.tasks.find(
      (t: { task_id: string }) => t.task_id === "diag-derive-message",
    );
    expect(deriveMessage.message).toBe("turn had no work");
    expect(deriveMessage.error).toBeUndefined();
    const preserved = payload.tasks.find(
      (t: { task_id: string }) => t.task_id === "diag-preserved-error",
    );
    expect(preserved.error).toBe("kept");
    expect(Object.keys(preserved)).not.toContain("message");

    for (const id of [
      "diag-inject-error",
      "diag-inject-message",
      "diag-plain-failure",
      "diag-derive-message",
      "diag-preserved-error",
    ]) {
      removeTask(id);
    }
  });

  it("times out a report wait whose tracked run has no backend and no final report yet", async () => {
    registerTask({
      taskId: "report-pending-no-backend",
      serverId: "srv",
      sessionId: "s1",
      currentRunId: "run-1",
      runs: [
        {
          run_id: "run-1",
          message_id: "msg-1",
          startedAt: 1,
          executionState: "running",
          reportReady: false,
        },
      ],
    });
    resolveGatewayMock.mockReturnValue(undefined);
    const fake = createFakeMcpServer();
    registerOpencodeWaitForTask(fake.server);
    const payload = JSON.parse(
      (
        await fake.getHandler()({
          task_ids: ["report-pending-no-backend"],
          until: "report",
          timeout_ms: 1,
        })
      ).content[0].text,
    );
    expect(payload.timed_out).toBe(true);
    expect(payload.tasks[0].verification.state).toBe("pending");
    removeTask("report-pending-no-backend");
  });

  it("keeps report waits inside the requested deadline when finalization is pending", async () => {
    vi.useFakeTimers();
    registerTask({
      taskId: "report-pending",
      serverId: "srv",
      sessionId: "s1",
      currentRunId: "run-1",
      runs: [{ run_id: "run-1", message_id: "msg-1", startedAt: 1 }],
    });
    resolveGatewayMock.mockReturnValue({ sessionId: "s1", gateway: {} });
    deriveTaskStatusMock.mockResolvedValue({ task_id: "report-pending", status: "completed" });
    const fake = createFakeMcpServer();
    registerOpencodeWaitForTask(fake.server);
    const pending = fake.getHandler()({
      task_ids: ["report-pending"],
      until: "report",
      timeout_ms: 1_000,
      poll_interval_ms: 500,
    });
    await vi.advanceTimersByTimeAsync(1_000);
    const payload = JSON.parse((await pending).content[0].text);
    expect(payload.timed_out).toBe(true);
    expect(payload.tasks[0].status).toBe("completed");
    expect(payload.tasks[0].verification.state).toBe("pending");
    removeTask("report-pending");
  });

  it("uses the unavailable fallback when a finalized run has no execution status", async () => {
    registerTask({
      taskId: "report-error-fallback",
      serverId: "srv",
      sessionId: "s1",
      currentRunId: "run-1",
      runs: [
        {
          run_id: "run-1",
          message_id: "msg-1",
          startedAt: 1,
          reportReady: true,
          dispatchState: "uncertain",
          dispatchError: "ACK lost",
        },
      ],
    });
    resolveGatewayMock.mockReturnValue(undefined);
    const fake = createFakeMcpServer();
    registerOpencodeWaitForTask(fake.server);
    const payload = JSON.parse(
      (
        await fake.getHandler()({
          task_ids: ["report-error-fallback"],
          until: "report",
          timeout_ms: 1_000,
        })
      ).content[0].text,
    );
    expect(payload.tasks[0].status).toBe("error");
    expect(payload.tasks[0].verification.state).toBe("pending");
    expect(payload.tasks[0].dispatch).toEqual({ state: "uncertain", error: "ACK lost" });
  });

  it("returns immediately when all tasks are already completed (all mode)", async () => {
    const client = {};
    resolveGatewayMock.mockReturnValue({ sessionId: "s1", gateway: client });
    deriveTaskStatusMock
      .mockResolvedValueOnce({ task_id: "task-1", status: "completed" })
      .mockResolvedValueOnce({ task_id: "task-2", status: "completed" });
    const fake = createFakeMcpServer();
    registerOpencodeWaitForTask(fake.server);
    const handler = fake.getHandler();

    const result = await handler({ task_ids: ["task-1", "task-2"], mode: "all" });

    expect(result).toEqual({
      content: [
        {
          type: "text",
          text: JSON.stringify({
            mode: "all",
            tasks: [
              { task_id: "task-1", status: "completed" },
              { task_id: "task-2", status: "completed" },
            ],
            timed_out: false,
          }),
        },
      ],
    });
    expect(deriveTaskStatusMock).toHaveBeenCalledTimes(2);
  });

  it.each(["empty", "cancelled"] as const)("treats %s as terminal in all mode", async (status) => {
    resolveGatewayMock.mockReturnValue({ sessionId: "s1", gateway: {} });
    deriveTaskStatusMock.mockResolvedValue({ task_id: "task-1", status });
    const fake = createFakeMcpServer();
    registerOpencodeWaitForTask(fake.server);

    const result = await fake.getHandler()({ task_ids: ["task-1"], mode: "all" });

    expect(JSON.parse(result.content[0].text)).toMatchObject({
      tasks: [{ task_id: "task-1", status }],
      timed_out: false,
    });
  });

  it("polls multiple tasks until all complete (all mode after N polls)", async () => {
    vi.useFakeTimers();
    const client = {};
    resolveGatewayMock.mockReturnValue({ sessionId: "s1", gateway: client });
    let callCount = 0;
    deriveTaskStatusMock.mockImplementation(async (_client, _sessionId, taskId) => {
      callCount++;
      if (callCount <= 2) {
        return { task_id: taskId, status: "running" };
      }
      if (callCount === 3) {
        return { task_id: taskId, status: taskId === "task-1" ? "completed" : "running" };
      }
      return { task_id: taskId, status: "completed" };
    });
    const fake = createFakeMcpServer();
    registerOpencodeWaitForTask(fake.server);
    const handler = fake.getHandler();

    const promise = handler({
      task_ids: ["task-1", "task-2"],
      mode: "all",
      poll_interval_ms: 1000,
    });
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(1000);
    const result = await promise;

    expect(result).toEqual({
      content: [
        {
          type: "text",
          text: JSON.stringify({
            mode: "all",
            tasks: [
              { task_id: "task-1", status: "completed" },
              { task_id: "task-2", status: "completed" },
            ],
            timed_out: false,
          }),
        },
      ],
    });
  });

  it("returns early as soon as one task completes (any mode)", async () => {
    vi.useFakeTimers();
    const client = {};
    resolveGatewayMock.mockReturnValue({ sessionId: "s1", gateway: client });
    deriveTaskStatusMock
      .mockResolvedValueOnce({ task_id: "task-1", status: "running" })
      .mockResolvedValueOnce({ task_id: "task-2", status: "running" })
      .mockResolvedValueOnce({ task_id: "task-1", status: "completed" })
      .mockResolvedValueOnce({ task_id: "task-2", status: "running" });
    const fake = createFakeMcpServer();
    registerOpencodeWaitForTask(fake.server);
    const handler = fake.getHandler();

    const promise = handler({
      task_ids: ["task-1", "task-2"],
      mode: "any",
      poll_interval_ms: 1000,
    });
    await vi.advanceTimersByTimeAsync(1000);
    const result = await promise;

    expect(result).toEqual({
      content: [
        {
          type: "text",
          text: JSON.stringify({
            mode: "any",
            tasks: [
              { task_id: "task-1", status: "completed" },
              { task_id: "task-2", status: "running" },
            ],
            timed_out: false,
          }),
        },
      ],
    });
  });

  it("times out in all mode and returns current statuses with timed_out flag", async () => {
    vi.useFakeTimers();
    const client = {};
    resolveGatewayMock.mockReturnValue({ sessionId: "s1", gateway: client });
    deriveTaskStatusMock.mockResolvedValue({ task_id: "task-1", status: "running" });
    const fake = createFakeMcpServer();
    registerOpencodeWaitForTask(fake.server);
    const handler = fake.getHandler();

    const promise = handler({
      task_ids: ["task-1"],
      mode: "all",
      timeout_ms: 2000,
      poll_interval_ms: 1000,
    });
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(1000);
    const result = await promise;

    expect(result).toEqual({
      content: [
        {
          type: "text",
          text: JSON.stringify({
            mode: "all",
            tasks: [{ task_id: "task-1", status: "running" }],
            timed_out: true,
          }),
        },
      ],
    });
  });

  it("times out in any mode and returns current statuses with timed_out flag", async () => {
    vi.useFakeTimers();
    const client = {};
    resolveGatewayMock.mockReturnValue({ sessionId: "s1", gateway: client });
    deriveTaskStatusMock.mockResolvedValue({ task_id: "task-1", status: "running" });
    const fake = createFakeMcpServer();
    registerOpencodeWaitForTask(fake.server);
    const handler = fake.getHandler();

    const promise = handler({
      task_ids: ["task-1"],
      mode: "any",
      timeout_ms: 2000,
      poll_interval_ms: 1000,
    });
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(1000);
    const result = await promise;

    expect(result).toEqual({
      content: [
        {
          type: "text",
          text: JSON.stringify({
            mode: "any",
            tasks: [{ task_id: "task-1", status: "running" }],
            timed_out: true,
          }),
        },
      ],
    });
  });

  it("handles per-task SDK error as a finished task (marked with error status)", async () => {
    const client = {};
    resolveGatewayMock.mockReturnValue({ sessionId: "s1", gateway: client });
    deriveTaskStatusMock.mockImplementation(async (_client, _sessionId, taskId) => {
      if (taskId === "task-2") {
        throw new Error("SDK error on task-2");
      }
      return { task_id: taskId, status: "completed" };
    });
    const fake = createFakeMcpServer();
    registerOpencodeWaitForTask(fake.server);
    const handler = fake.getHandler();

    const result = await handler({
      task_ids: ["task-1", "task-2"],
      mode: "all",
    });

    const parsedResult = JSON.parse((result.content[0] as { type: string; text: string }).text);
    expect(parsedResult).toMatchObject({
      mode: "all",
      tasks: [
        { task_id: "task-1", status: "completed" },
        {
          task_id: "task-2",
          status: "error",
          error: "SDK error on task-2",
          usage: { report: null, diagnostic: "usage unavailable: SDK error on task-2" },
        },
      ],
      timed_out: false,
    });
  });

  it("clamps timeout_ms to the configured max and poll_interval_ms to the min", async () => {
    const client = {};
    resolveGatewayMock.mockReturnValue({ sessionId: "s1", gateway: client });
    deriveTaskStatusMock.mockImplementation(async (_client, _sessionId, taskId) => {
      return { task_id: taskId, status: "completed" };
    });
    const fake = createFakeMcpServer();
    registerOpencodeWaitForTask(fake.server);
    const handler = fake.getHandler();

    // Should complete immediately on first status check (completed)
    const result = await handler({
      task_ids: ["task-1"],
      timeout_ms: 9_999_999, // Clamped to the configured max (default 300000)
      poll_interval_ms: 1, // Clamped to 500
    });

    const parsedResult = JSON.parse((result.content[0] as { type: string; text: string }).text);
    expect(parsedResult.mode).toBe("all");
    expect(parsedResult.tasks[0].task_id).toBe("task-1");
    expect(parsedResult.tasks[0].status).toBe("completed");
    expect(parsedResult.timed_out).toBe(false);
  });

  it("uses default timeout and poll interval when not provided", async () => {
    const client = {};
    resolveGatewayMock.mockReturnValue({ sessionId: "s1", gateway: client });
    let callCount = 0;
    deriveTaskStatusMock.mockImplementation(async (_client, _sessionId, taskId) => {
      callCount++;
      return { task_id: taskId, status: "completed" };
    });
    const fake = createFakeMcpServer();
    registerOpencodeWaitForTask(fake.server);
    const handler = fake.getHandler();

    const result = await handler({ task_ids: ["task-1"] });

    const parsedResult = JSON.parse((result.content[0] as { type: string; text: string }).text);
    expect(parsedResult).toEqual({
      mode: "all",
      tasks: [{ task_id: "task-1", status: "completed" }],
      timed_out: false,
    });
    expect(callCount).toBe(1);
  });

  it("defaults to 'all' mode when mode is not provided", async () => {
    const client = {};
    resolveGatewayMock.mockReturnValue({ sessionId: "s1", gateway: client });
    deriveTaskStatusMock.mockImplementation(async (_client, _sessionId, taskId) => {
      return { task_id: taskId, status: "completed" };
    });
    const fake = createFakeMcpServer();
    registerOpencodeWaitForTask(fake.server);
    const handler = fake.getHandler();

    const result = await handler({ task_ids: ["task-1"] }); // No mode specified

    const parsedResult = JSON.parse((result.content[0] as { type: string; text: string }).text);
    expect(parsedResult.mode).toBe("all");
    expect(parsedResult.timed_out).toBe(false);
  });

  it("handles deriveTaskStatus rejection as per-task error (not outer error)", async () => {
    const client = {};
    resolveGatewayMock.mockReturnValue({ sessionId: "s1", gateway: client });
    deriveTaskStatusMock.mockImplementation(async () => {
      throw new Error("network error");
    });
    const fake = createFakeMcpServer();
    registerOpencodeWaitForTask(fake.server);
    const handler = fake.getHandler();

    const result = await handler({ task_ids: ["task-1"] });

    // Per-task errors are included in the result, not returned as jsonError
    const parsed = JSON.parse((result.content[0] as { type: string; text: string }).text);
    expect(parsed.mode).toBe("all");
    expect(parsed.tasks[0].task_id).toBe("task-1");
    expect(parsed.tasks[0].status).toBe("error");
    expect(parsed.tasks[0].error).toBe("network error");
    expect(parsed.timed_out).toBe(false);
  });

  it("handles deriveTaskStatus rejection with non-Error value as per-task error", async () => {
    const client = {};
    resolveGatewayMock.mockReturnValue({ sessionId: "s1", gateway: client });
    deriveTaskStatusMock.mockImplementation(async () => {
      throw "unexpected";
    });
    const fake = createFakeMcpServer();
    registerOpencodeWaitForTask(fake.server);
    const handler = fake.getHandler();

    const result = await handler({ task_ids: ["task-1"] });

    const parsed = JSON.parse((result.content[0] as { type: string; text: string }).text);
    expect(parsed.mode).toBe("all");
    expect(parsed.tasks[0].task_id).toBe("task-1");
    expect(parsed.tasks[0].status).toBe("error");
    expect(parsed.tasks[0].error).toBe("unexpected");
    expect(parsed.timed_out).toBe(false);
  });

  it("handles mixed task statuses across multiple polls (any mode)", async () => {
    vi.useFakeTimers();
    const client = {};
    resolveGatewayMock.mockReturnValue({ sessionId: "s1", gateway: client });
    deriveTaskStatusMock
      .mockResolvedValueOnce({ task_id: "task-1", status: "running" })
      .mockResolvedValueOnce({ task_id: "task-2", status: "failed", error: "FAILED" })
      .mockResolvedValueOnce({ task_id: "task-3", status: "running" });
    const fake = createFakeMcpServer();
    registerOpencodeWaitForTask(fake.server);
    const handler = fake.getHandler();

    const promise = handler({
      task_ids: ["task-1", "task-2", "task-3"],
      mode: "any",
      poll_interval_ms: 1000,
    });
    await vi.advanceTimersByTimeAsync(1000);
    const result = await promise;

    const parsedResult = JSON.parse((result.content[0] as { type: string; text: string }).text);
    expect(parsedResult.mode).toBe("any");
    expect(parsedResult.timed_out).toBe(false);
    expect(
      parsedResult.tasks.some(
        (t: { task_id: string; status: string }) => t.task_id === "task-2" && t.status === "failed",
      ),
    ).toBe(true);
  });

  it("skips re-polling a task that already finished on a prior iteration", async () => {
    vi.useFakeTimers();
    const client = {};
    resolveGatewayMock.mockReturnValue({ sessionId: "s1", gateway: client });
    deriveTaskStatusMock.mockImplementation(async (_client, _sessionId, taskId) => {
      if (taskId === "task-1") {
        return { task_id: "task-1", status: "completed" };
      }
      // task-2 stays "running" for two polls, then completes on the third.
      const timesCalled = deriveTaskStatusMock.mock.calls.filter(
        (call) => call[2] === "task-2",
      ).length;
      return { task_id: "task-2", status: timesCalled >= 3 ? "completed" : "running" };
    });
    const fake = createFakeMcpServer();
    registerOpencodeWaitForTask(fake.server);
    const handler = fake.getHandler();

    const promise = handler({
      task_ids: ["task-1", "task-2"],
      mode: "all",
      poll_interval_ms: 1000,
    });
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(1000);
    const result = await promise;

    const parsed = JSON.parse((result.content[0] as { type: string; text: string }).text);
    expect(parsed.timed_out).toBe(false);
    expect(parsed.tasks).toEqual([
      { task_id: "task-1", status: "completed" },
      { task_id: "task-2", status: "completed" },
    ]);
    // task-1 must only be polled once — subsequent iterations skip it (already finished).
    expect(deriveTaskStatusMock.mock.calls.filter((call) => call[2] === "task-1").length).toBe(1);
  });

  it("respects a custom MCP_TOOL_TIMEOUT clamp from the environment", async () => {
    process.env.MCP_TOOL_TIMEOUT = "1000";
    vi.useFakeTimers();
    const client = {};
    resolveGatewayMock.mockReturnValue({ sessionId: "s1", gateway: client });
    deriveTaskStatusMock.mockResolvedValue({ task_id: "task-1", status: "running" });
    const fake = createFakeMcpServer();
    registerOpencodeWaitForTask(fake.server);
    const handler = fake.getHandler();

    // timeout_ms requested is way above the configured max (1000ms), so it clamps down.
    const promise = handler({
      task_ids: ["task-1"],
      timeout_ms: 999_999,
      poll_interval_ms: 500,
    });
    await vi.advanceTimersByTimeAsync(500);
    await vi.advanceTimersByTimeAsync(500);
    const result = await promise;

    const parsed = JSON.parse((result.content[0] as { type: string; text: string }).text);
    expect(parsed.timed_out).toBe(true);
  });

  it("aborts a stuck status read at the total wait deadline", async () => {
    vi.useFakeTimers();
    resolveGatewayMock.mockReturnValue({ sessionId: "s1", gateway: {} });
    deriveTaskStatusMock.mockImplementation((_client, _sessionId, _taskId, options) => {
      expect(options.signal).toBeInstanceOf(AbortSignal);
      return new Promise(() => {});
    });
    const fake = createFakeMcpServer();
    registerOpencodeWaitForTask(fake.server);

    const pending = fake.getHandler()({ task_ids: ["task-1"], timeout_ms: 1000 });
    await vi.advanceTimersByTimeAsync(1000);
    const result = await pending;

    expect(JSON.parse(result.content[0].text)).toMatchObject({
      tasks: [{ task_id: "task-1", status: "running" }],
      timed_out: true,
    });
  });

  it("skips progress enrichment when the timeout leaves no request budget", async () => {
    vi.useFakeTimers();
    const client = {};
    resolveGatewayMock.mockReturnValue({ sessionId: "s1", gateway: client });
    deriveTaskStatusMock.mockResolvedValue({
      task_id: "task-1",
      status: "running",
      progress: { text_snippet: "already observed", tool_calls_completed: 1 },
    });
    const fake = createFakeMcpServer();
    registerOpencodeWaitForTask(fake.server);
    const handler = fake.getHandler();

    const promise = handler({
      task_ids: ["task-1"],
      mode: "all",
      timeout_ms: 2000,
      poll_interval_ms: 1000,
      include_progress: true,
    });
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(1000);
    const result = await promise;

    const parsed = JSON.parse((result.content[0] as { type: string; text: string }).text);
    expect(parsed.timed_out).toBe(true);
    expect(parsed.tasks).toEqual([
      {
        task_id: "task-1",
        status: "running",
        progress: { text_snippet: "already observed", tool_calls_completed: 1 },
      },
    ]);
    expect(deriveTaskStatusMock).toHaveBeenCalledTimes(3);
    expect(deriveTaskStatusMock.mock.calls.every((call) => call[3]?.includeProgress === true)).toBe(
      true,
    );
    expect(vi.getTimerCount()).toBe(0);
  });

  it("aborts a hanging mode:any progress enrichment at the original deadline", async () => {
    vi.useFakeTimers();
    resolveGatewayMock.mockReturnValue({ sessionId: "s1", gateway: {} });
    let enrichmentSignal: AbortSignal | undefined;
    deriveTaskStatusMock.mockImplementation(async (_client, _sessionId, taskId, options) => {
      if (taskId === "task-1") return { task_id: taskId, status: "completed" };
      const task2Calls = deriveTaskStatusMock.mock.calls.filter(
        (call) => call[2] === "task-2",
      ).length;
      if (task2Calls > 1) {
        enrichmentSignal = options?.signal;
        return new Promise(() => {});
      }
      return { task_id: taskId, status: "running", progress: { text_snippet: "observed" } };
    });
    const fake = createFakeMcpServer();
    registerOpencodeWaitForTask(fake.server);

    const pending = fake.getHandler()({
      task_ids: ["task-1", "task-2"],
      mode: "any",
      timeout_ms: 1000,
      include_progress: true,
    });
    await vi.advanceTimersByTimeAsync(1000);
    const result = await pending;

    expect(enrichmentSignal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(JSON.parse(result.content[0].text)).toEqual({
      mode: "any",
      tasks: [
        { task_id: "task-1", status: "completed" },
        { task_id: "task-2", status: "running", progress: { text_snippet: "observed" } },
      ],
      timed_out: false,
    });
  });

  it("keeps polling with progress but adds no enrichment request after the timeout", async () => {
    vi.useFakeTimers();
    const client = {};
    resolveGatewayMock.mockReturnValue({ sessionId: "s1", gateway: client });
    const includeProgressCalls: Array<boolean | undefined> = [];
    deriveTaskStatusMock.mockImplementation(async (_client, _sessionId, taskId, options) => {
      includeProgressCalls.push(options?.includeProgress);
      return { task_id: taskId, status: "running" };
    });
    const fake = createFakeMcpServer();
    registerOpencodeWaitForTask(fake.server);
    const handler = fake.getHandler();

    const promise = handler({
      task_ids: ["task-1"],
      mode: "all",
      timeout_ms: 2000,
      poll_interval_ms: 1000,
      include_progress: true,
    });
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(1000);
    await promise;

    expect(includeProgressCalls).toEqual([true, true, true]);
  });

  it("includes running progress by default without include_progress", async () => {
    vi.useFakeTimers();
    resolveGatewayMock.mockReturnValue({ sessionId: "s1", gateway: {} });
    deriveTaskStatusMock.mockImplementation(async (_client, _sessionId, taskId, options) => ({
      task_id: taskId,
      status: "running",
      ...(options?.includeProgress
        ? { progress: { text_snippet: "working", tool_calls_completed: 1 } }
        : {}),
    }));
    const fake = createFakeMcpServer();
    registerOpencodeWaitForTask(fake.server);
    const handler = fake.getHandler();

    const promise = handler({
      task_ids: ["task-default-progress"],
      timeout_ms: 1000,
      poll_interval_ms: 1000,
    });
    await vi.advanceTimersByTimeAsync(1000);
    const result = await promise;

    const parsed = JSON.parse((result.content[0] as { type: string; text: string }).text);
    expect(parsed.timed_out).toBe(true);
    expect(parsed.tasks).toEqual([
      {
        task_id: "task-default-progress",
        status: "running",
        progress: { text_snippet: "working", tool_calls_completed: 1 },
      },
    ]);
    expect(deriveTaskStatusMock.mock.calls.every((call) => call[3]?.includeProgress === true)).toBe(
      true,
    );
  });

  it("omits progress when include_progress is false", async () => {
    vi.useFakeTimers();
    resolveGatewayMock.mockReturnValue({ sessionId: "s1", gateway: {} });
    deriveTaskStatusMock.mockImplementation(async (_client, _sessionId, taskId) => ({
      task_id: taskId,
      status: "running",
    }));
    const fake = createFakeMcpServer();
    registerOpencodeWaitForTask(fake.server);
    const handler = fake.getHandler();

    const promise = handler({
      task_ids: ["task-no-progress"],
      timeout_ms: 1000,
      poll_interval_ms: 1000,
      include_progress: false,
    });
    await vi.advanceTimersByTimeAsync(1000);
    const result = await promise;

    const parsed = JSON.parse((result.content[0] as { type: string; text: string }).text);
    expect(parsed.timed_out).toBe(true);
    expect(parsed.tasks).toEqual([{ task_id: "task-no-progress", status: "running" }]);
    expect(
      deriveTaskStatusMock.mock.calls.every((call) => call[3]?.includeProgress === false),
    ).toBe(true);
  });

  it("advertises default progress in its description", () => {
    const fake = createFakeMcpServer();
    registerOpencodeWaitForTask(fake.server);
    const config = fake.registerTool.mock.calls[0][1] as { description: string };
    expect(config.description).toContain("Running tasks include progress by default");
  });

  it("falls back to the last observed status when progress enrichment fails", async () => {
    const client = {};
    resolveGatewayMock.mockReturnValue({ sessionId: "s1", gateway: client });
    deriveTaskStatusMock.mockImplementation(async (_client, _sessionId, taskId) => {
      if (taskId === "task-1") return { task_id: taskId, status: "completed" };
      const task2Calls = deriveTaskStatusMock.mock.calls.filter(
        (call) => call[2] === "task-2",
      ).length;
      if (task2Calls > 1) throw new Error("boom");
      return {
        task_id: taskId,
        status: "running",
        progress: { text_snippet: "observed" },
      };
    });
    const fake = createFakeMcpServer();
    registerOpencodeWaitForTask(fake.server);
    const handler = fake.getHandler();

    const result = await handler({
      task_ids: ["task-1", "task-2"],
      mode: "any",
      include_progress: true,
    });

    const parsed = JSON.parse((result.content[0] as { type: string; text: string }).text);
    expect(parsed.timed_out).toBe(false);
    expect(parsed.tasks).toEqual([
      { task_id: "task-1", status: "completed" },
      { task_id: "task-2", status: "running", progress: { text_snippet: "observed" } },
    ]);
  });

  it("enriches unfinished tasks in mode 'any' when include_progress is true", async () => {
    vi.useFakeTimers();
    const client = {};
    resolveGatewayMock.mockReturnValue({ sessionId: "s1", gateway: client });
    deriveTaskStatusMock.mockImplementation(async (_client, _sessionId, taskId, options) => {
      if (taskId === "task-1") return { task_id: "task-1", status: "completed" };
      if (options?.includeProgress) {
        return {
          task_id: "task-2",
          status: "running",
          progress: { text_snippet: "still going", tool_calls_completed: 1 },
        };
      }
      return { task_id: "task-2", status: "running" };
    });
    const fake = createFakeMcpServer();
    registerOpencodeWaitForTask(fake.server);
    const handler = fake.getHandler();

    const promise = handler({
      task_ids: ["task-1", "task-2"],
      mode: "any",
      poll_interval_ms: 1000,
      include_progress: true,
    });
    await vi.advanceTimersByTimeAsync(1000);
    const result = await promise;

    const parsed = JSON.parse((result.content[0] as { type: string; text: string }).text);
    expect(parsed.timed_out).toBe(false);
    expect(parsed.tasks).toEqual([
      { task_id: "task-1", status: "completed" },
      {
        task_id: "task-2",
        status: "running",
        progress: { text_snippet: "still going", tool_calls_completed: 1 },
      },
    ]);
  });
});
