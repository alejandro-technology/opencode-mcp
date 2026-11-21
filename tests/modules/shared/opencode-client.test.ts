import { beforeEach, describe, expect, it, vi } from "vitest";

const createOpencodeClientMock = vi.fn();

vi.mock("@opencode-ai/sdk", () => ({
  createOpencodeClient: (...args: unknown[]) => createOpencodeClientMock(...args),
}));

import { killAllServers, registerServer } from "../../../src/modules/servers/index.js";
import {
  assistantEntries,
  clientForServer,
  clientForTask,
  sessionParts,
} from "../../../src/modules/shared/opencode-client.js";
import { registerTask, removeTask } from "../../../src/modules/tasks/index.js";

describe("clientForServer", () => {
  beforeEach(() => {
    killAllServers();
    createOpencodeClientMock.mockReset();
  });

  it("returns undefined when the server id is unknown", () => {
    expect(clientForServer("missing")).toBeUndefined();
    expect(createOpencodeClientMock).not.toHaveBeenCalled();
  });

  it("builds a client from the registered server's baseUrl", () => {
    const fakeClient = { fake: true };
    createOpencodeClientMock.mockReturnValue(fakeClient);
    registerServer({ serverId: "srv-1", baseUrl: "http://127.0.0.1:4096", close: vi.fn() });

    const client = clientForServer("srv-1");

    expect(client).toBe(fakeClient);
    expect(createOpencodeClientMock).toHaveBeenCalledWith({
      baseUrl: "http://127.0.0.1:4096",
      fetch: expect.any(Function),
    });
  });

  it("binds server overrides and task clients to their selected project directories", () => {
    const fakeClient = { fake: true };
    createOpencodeClientMock.mockReturnValue(fakeClient);
    registerServer({
      serverId: "srv-directory",
      baseUrl: "http://127.0.0.1:4096",
      directory: "/server/root",
      close: vi.fn(),
    });
    const runClient = clientForServer("srv-directory", "/worktrees/task-one");
    expect(runClient).toBe(fakeClient);
    expect(createOpencodeClientMock).toHaveBeenLastCalledWith({
      baseUrl: "http://127.0.0.1:4096",
      fetch: expect.any(Function),
      directory: "/worktrees/task-one",
    });

    registerTask({
      taskId: "directory-task",
      serverId: "srv-directory",
      sessionId: "session-1",
      directory: "/worktrees/task-two/package",
    });
    expect(clientForTask("directory-task")).toEqual({ client: fakeClient, sessionId: "session-1" });
    expect(createOpencodeClientMock).toHaveBeenLastCalledWith({
      baseUrl: "http://127.0.0.1:4096",
      fetch: expect.any(Function),
      directory: "/worktrees/task-two/package",
    });
    removeTask("directory-task");
  });
});

describe("clientForTask", () => {
  beforeEach(() => {
    killAllServers();
    createOpencodeClientMock.mockReset();
    removeTask("task-1");
  });

  it("returns undefined when the task id is unknown", () => {
    expect(clientForTask("missing")).toBeUndefined();
  });

  it("returns undefined when the task's server is unknown", () => {
    registerTask({ taskId: "task-1", serverId: "srv-missing", sessionId: "session-1" });
    expect(clientForTask("task-1")).toBeUndefined();
  });

  it("resolves the client and session id for a known task", () => {
    const fakeClient = { fake: true };
    createOpencodeClientMock.mockReturnValue(fakeClient);
    registerServer({ serverId: "srv-1", baseUrl: "http://127.0.0.1:4096", close: vi.fn() });
    registerTask({ taskId: "task-1", serverId: "srv-1", sessionId: "session-1" });

    const resolved = clientForTask("task-1");

    expect(resolved).toEqual({ client: fakeClient, sessionId: "session-1" });
  });
});

describe("legacy session fetch helpers", () => {
  it("assistantEntries returns every assistant message and rethrows SDK errors", async () => {
    const client = {
      session: {
        messages: vi.fn().mockResolvedValue({
          data: [
            { info: { role: "user" }, parts: [{ type: "text", text: "go" }] },
            {
              info: { role: "assistant", time: { completed: 1 } },
              parts: [{ type: "text", text: "hi" }],
            },
          ],
        }),
      },
    };
    const entries = await assistantEntries(client as never, "s1");
    expect(entries).toHaveLength(1);
    expect(entries[0].parts).toEqual([{ type: "text", text: "hi" }]);

    const failing = {
      session: { messages: vi.fn().mockResolvedValue({ error: { message: "HTTP 500" } }) },
    };
    await expect(assistantEntries(failing as never, "s1")).rejects.toEqual({
      message: "HTTP 500",
    });
  });

  it("sessionParts flattens every assistant entry's parts", () => {
    const entries = [
      { info: {}, parts: [{ type: "text", text: "one" }] },
      { info: {}, parts: [{ type: "text", text: "two" }] },
    ];
    expect(sessionParts(entries as never)).toEqual([
      { type: "text", text: "one" },
      { type: "text", text: "two" },
    ]);
  });
});
