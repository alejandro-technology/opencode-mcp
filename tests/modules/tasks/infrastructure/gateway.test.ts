import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { killAllServers, registerServer } from "../../../../src/modules/servers/index.js";
import { registerTask, removeTask } from "../../../../src/modules/tasks/index.js";
import {
  fetchAssistantEntries,
  observationGatewayForClient,
  resolveTaskGateway,
} from "../../../../src/modules/tasks/infrastructure/gateway.js";

describe("fetchAssistantEntries", () => {
  it("returns every assistant message in order, skipping user messages", async () => {
    const client = {
      session: {
        messages: vi.fn().mockResolvedValue({
          data: [
            { info: { role: "user" }, parts: [{ type: "text", text: "go" }] },
            { info: { role: "assistant", time: { completed: 1 } }, parts: [] },
            { info: { role: "assistant", time: { completed: 2 } }, parts: [] },
          ],
        }),
      },
    };
    const entries = await fetchAssistantEntries(client as never, "s1");
    expect(entries).toHaveLength(2);
    expect(entries[0].info.time?.completed).toBe(1);
    expect(entries[1].info.time?.completed).toBe(2);
  });

  it("returns an empty array when the session has no messages", async () => {
    const client = { session: { messages: vi.fn().mockResolvedValue({ data: undefined }) } };
    expect(await fetchAssistantEntries(client as never, "s1")).toEqual([]);
  });

  it("throws on an HTTP error returned by the SDK", async () => {
    const client = {
      session: { messages: vi.fn().mockResolvedValue({ error: { message: "HTTP 500" } }) },
    };
    await expect(fetchAssistantEntries(client as never, "s1")).rejects.toEqual({
      message: "HTTP 500",
    });
  });
});

describe("observationGatewayForClient", () => {
  it("routes status reads through the client and drops other sessions", async () => {
    const client = {
      session: {
        status: vi
          .fn()
          .mockResolvedValue({ data: { s1: { type: "busy" }, s2: { type: "retry" } } }),
      },
    };
    const gateway = observationGatewayForClient(client as never);
    expect(await gateway.sessionStatus("s1")).toEqual({ type: "busy" });
    expect(await gateway.sessionStatus("s9")).toBeUndefined();
  });

  it("surfaces response-level errors from the status read", async () => {
    const client = {
      session: { status: vi.fn().mockResolvedValue({ error: { message: "HTTP 503" } }) },
    };
    const gateway = observationGatewayForClient(client as never);
    await expect(gateway.sessionStatus("s1")).rejects.toEqual({ message: "HTTP 503" });
  });

  it("delegates entry reads to the fetch helper", async () => {
    const client = {
      session: {
        messages: vi.fn().mockResolvedValue({
          data: [{ info: { role: "assistant", time: { completed: 1 } }, parts: [] }],
        }),
      },
    };
    const gateway = observationGatewayForClient(client as never);
    expect(await gateway.assistantEntries("s1")).toHaveLength(1);
  });
});

describe("resolveTaskGateway", () => {
  beforeEach(() => {
    killAllServers();
    removeTask("gateway-task");
  });

  afterEach(() => {
    killAllServers();
    removeTask("gateway-task");
  });

  it("returns undefined for unknown tasks and tasks without a tracked server", () => {
    expect(resolveTaskGateway("missing")).toBeUndefined();
    registerTask({ taskId: "gateway-task", serverId: "srv-missing", sessionId: "session-1" });
    expect(resolveTaskGateway("gateway-task")).toBeUndefined();
  });

  it("binds the gateway to the task's session and project directory", () => {
    registerServer({
      serverId: "srv-gateway",
      baseUrl: "http://127.0.0.1:4096",
      directory: "/server/root",
      close: vi.fn(),
    });
    registerTask({
      taskId: "gateway-task",
      serverId: "srv-gateway",
      sessionId: "session-1",
      directory: "/worktrees/task-one",
    });

    const resolved = resolveTaskGateway("gateway-task");

    expect(resolved?.sessionId).toBe("session-1");
    expect(resolved?.gateway).toBeDefined();
  });

  it("falls back to the server directory when the task does not name one", () => {
    registerServer({
      serverId: "srv-gateway-fallback",
      baseUrl: "http://127.0.0.1:4096",
      directory: "/server/root",
      close: vi.fn(),
    });
    registerTask({
      taskId: "gateway-task",
      serverId: "srv-gateway-fallback",
      sessionId: "session-1",
    });

    const resolved = resolveTaskGateway("gateway-task");

    expect(resolved?.sessionId).toBe("session-1");
  });

  it("omits the directory option when neither task nor server names one", () => {
    registerServer({
      serverId: "srv-gateway-bare",
      baseUrl: "http://127.0.0.1:4096",
      close: vi.fn(),
    });
    registerTask({
      taskId: "gateway-task",
      serverId: "srv-gateway-bare",
      sessionId: "session-1",
    });

    const resolved = resolveTaskGateway("gateway-task");

    expect(resolved?.sessionId).toBe("session-1");
  });
});
