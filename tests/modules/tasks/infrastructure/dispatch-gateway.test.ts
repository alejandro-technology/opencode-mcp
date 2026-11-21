import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createOpencodeClient } from "@opencode-ai/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { killAllServers, registerServer } from "../../../../src/modules/servers/index.js";
import { registerTask, removeTask } from "../../../../src/modules/tasks/index.js";
import {
  dispatchIds,
  resolveServerSessionGateway,
  resolveSourceDirectory,
  resolveTaskSessionGateway,
  sessionGatewayForClient,
} from "../../../../src/modules/tasks/infrastructure/dispatch-gateway.js";

const sdkMock = vi.hoisted(() => ({
  createOpencodeClientMock: vi.fn(),
  realCreateOpencodeClient:
    undefined as unknown as typeof import("@opencode-ai/sdk").createOpencodeClient,
}));

vi.mock("@opencode-ai/sdk", async (importOriginal) => {
  const original = await importOriginal<typeof import("@opencode-ai/sdk")>();
  sdkMock.realCreateOpencodeClient = original.createOpencodeClient;
  return {
    ...original,
    createOpencodeClient: (...args: unknown[]) => sdkMock.createOpencodeClientMock(...args),
  };
});

describe("sessionGatewayForClient", () => {
  it("creates sessions and surfaces missing ids", async () => {
    const create = vi.fn().mockResolvedValue({ data: { id: "session-1" } });
    const gateway = sessionGatewayForClient({
      session: { create },
    } as never);
    expect(await gateway.createSession("scoped")).toBe("session-1");
    expect(create).toHaveBeenCalledWith({ body: { title: "scoped" } });
    expect(
      await sessionGatewayForClient({
        session: { create: vi.fn().mockResolvedValue({}) },
      } as never).createSession("x"),
    ).toBeUndefined();
  });

  it("throws the SDK error object when session creation fails", async () => {
    const failure = { message: "HTTP create failed" };
    const gateway = sessionGatewayForClient({
      session: { create: vi.fn().mockResolvedValue({ error: failure }) },
    } as never);
    await expect(gateway.createSession("x")).rejects.toBe(failure);
  });

  it("validates models against the provider catalog", async () => {
    const providers = { data: { providers: [{ id: "opencode-go", models: { "glm-5": {} } }] } };
    const gateway = sessionGatewayForClient({
      config: { providers: vi.fn().mockResolvedValue(providers) },
    } as never);
    expect(await gateway.availableModels()).toEqual([
      { id: "opencode-go", models: { "glm-5": {} } },
    ]);
  });

  it("reports an unavailable catalog without failing and propagates transport throws", async () => {
    const unavailable = sessionGatewayForClient({
      config: { providers: vi.fn().mockResolvedValue({}) },
    } as never);
    expect(await unavailable.availableModels()).toBeUndefined();

    const errored = sessionGatewayForClient({
      config: { providers: vi.fn().mockResolvedValue({ error: { message: "HTTP 503" } }) },
    } as never);
    expect(await errored.availableModels()).toBeUndefined();

    const failing = sessionGatewayForClient({
      config: { providers: vi.fn().mockRejectedValue(new Error("transport down")) },
    } as never);
    await expect(failing.availableModels()).rejects.toEqual(new Error("transport down"));
  });

  it("shapes the fire-and-forget prompt body with optional agent and model", async () => {
    const promptAsync = vi.fn().mockResolvedValue({});
    const gateway = sessionGatewayForClient({ session: { promptAsync } } as never);
    await expect(
      gateway.dispatchPrompt({ sessionId: "s1", messageId: "msg_1", text: "go" }),
    ).resolves.toEqual({ state: "accepted" });
    expect(promptAsync).toHaveBeenCalledWith({
      path: { id: "s1" },
      body: { messageID: "msg_1", parts: [{ type: "text", text: "go" }] },
    });
    await gateway.dispatchPrompt({
      sessionId: "s1",
      messageId: "msg_2",
      text: "go",
      agent: "build",
      model: { providerID: "anthropic", modelID: "claude-sonnet-4" },
    });
    expect(promptAsync).toHaveBeenLastCalledWith({
      path: { id: "s1" },
      body: {
        messageID: "msg_2",
        parts: [{ type: "text", text: "go" }],
        agent: "build",
        model: { providerID: "anthropic", modelID: "claude-sonnet-4" },
      },
    });
  });

  it("classifies definite rejections and uncertain dispatches", async () => {
    const rejecting = sessionGatewayForClient({
      session: {
        promptAsync: vi
          .fn()
          .mockResolvedValue({ error: { message: "bad prompt" }, response: { status: 400 } }),
      },
    } as never);
    await expect(
      rejecting.dispatchPrompt({ sessionId: "s", messageId: "m", text: "x" }),
    ).resolves.toEqual({
      state: "rejected",
      status: 400,
      error: "bad prompt",
    });
    const uncertain = sessionGatewayForClient({
      session: { promptAsync: vi.fn().mockRejectedValue(new Error("connection reset")) },
    } as never);
    await expect(
      uncertain.dispatchPrompt({ sessionId: "s", messageId: "m", text: "x" }),
    ).resolves.toEqual({
      state: "uncertain",
      error: "connection reset",
    });
  });

  it("interprets abort booleans using the real SDK response shape", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "abort-sdk-shape-"));
    let abortValue: boolean | null = false;
    const fetch = vi.fn(async (request: Request) => {
      expect(new URL(request.url).pathname).toBe("/session/session-1/abort");
      return new Response(JSON.stringify(abortValue), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    sdkMock.createOpencodeClientMock.mockImplementation((options: unknown) =>
      sdkMock.realCreateOpencodeClient(options as never),
    );
    const client = createOpencodeClient({ baseUrl: "http://127.0.0.1:43219", fetch });
    const gateway = sessionGatewayForClient(client);
    expect(await gateway.abortSession("session-1")).toBe(false);

    abortValue = true;
    expect(await gateway.abortSession("session-1")).toBe(true);

    const failing = { message: "HTTP 500" };
    const errorGateway = sessionGatewayForClient({
      session: { abort: vi.fn().mockResolvedValue({ error: failing }) },
    } as never);
    await expect(errorGateway.abortSession("session-1")).rejects.toBe(failing);
    expect(
      await sessionGatewayForClient({
        session: { abort: vi.fn().mockResolvedValue(undefined) },
      } as never).abortSession("session-1"),
    ).toBe(false);
    await rm(directory, { recursive: true, force: true });
  });
});

describe("resolveServerSessionGateway", () => {
  beforeEach(() => {
    killAllServers();
    sdkMock.createOpencodeClientMock.mockReset();
  });

  afterEach(() => killAllServers());

  it("returns undefined for an unknown server without building a client", () => {
    expect(resolveServerSessionGateway("missing")).toBeUndefined();
    expect(sdkMock.createOpencodeClientMock).not.toHaveBeenCalled();
  });

  it("binds the gateway to the requested directory, falling back to the server's", () => {
    const fakeClient = { fake: true };
    sdkMock.createOpencodeClientMock.mockReturnValue(fakeClient);
    registerServer({
      serverId: "srv-gateway",
      baseUrl: "http://127.0.0.1:4096",
      directory: "/server/root",
      close: vi.fn(),
    });
    expect(resolveServerSessionGateway("srv-gateway", "/worktrees/task-one")).toBeDefined();
    expect(sdkMock.createOpencodeClientMock).toHaveBeenLastCalledWith({
      baseUrl: "http://127.0.0.1:4096",
      fetch: expect.any(Function),
      directory: "/worktrees/task-one",
    });
    expect(resolveServerSessionGateway("srv-gateway")).toBeDefined();
    expect(sdkMock.createOpencodeClientMock).toHaveBeenLastCalledWith({
      baseUrl: "http://127.0.0.1:4096",
      fetch: expect.any(Function),
      directory: "/server/root",
    });
  });
});

describe("resolveTaskSessionGateway", () => {
  beforeEach(() => {
    killAllServers();
    sdkMock.createOpencodeClientMock.mockReset();
    removeTask("gateway-task");
  });

  afterEach(() => {
    killAllServers();
    removeTask("gateway-task");
  });

  it("returns undefined for unknown tasks and tasks without a tracked server", () => {
    expect(resolveTaskSessionGateway("missing")).toBeUndefined();
    registerTask({ taskId: "gateway-task", serverId: "srv-missing", sessionId: "session-1" });
    expect(resolveTaskSessionGateway("gateway-task")).toBeUndefined();
    expect(sdkMock.createOpencodeClientMock).not.toHaveBeenCalled();
  });

  it("binds the gateway to the task's session and project directory", () => {
    const fakeClient = { fake: true };
    sdkMock.createOpencodeClientMock.mockReturnValue(fakeClient);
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
      directory: "/worktrees/task-two/package",
    });
    const resolved = resolveTaskSessionGateway("gateway-task");
    expect(resolved?.sessionId).toBe("session-1");
    expect(resolved?.gateway).toBeDefined();
    expect(sdkMock.createOpencodeClientMock).toHaveBeenLastCalledWith({
      baseUrl: "http://127.0.0.1:4096",
      fetch: expect.any(Function),
      directory: "/worktrees/task-two/package",
    });
  });
});

describe("dispatchIds", () => {
  it("supplies OpenCode message ids and UUID task/run ids", () => {
    expect(dispatchIds.messageId()).toMatch(/^msg_[0-9a-f-]{36}$/);
    expect(dispatchIds.taskId()).toMatch(/^[0-9a-f-]{36}$/);
    expect(dispatchIds.runId()).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe("resolveSourceDirectory", () => {
  it("canonicalizes the server-rooted directory and rejects non-folders", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "resolve-source-"));
    const nested = path.join(root, "nested");
    await mkdir(nested, { recursive: true });
    const file = path.join(root, "plain.txt");
    await writeFile(file, "x");
    expect(await resolveSourceDirectory(root)).toBe(await realpath(root));
    expect(await resolveSourceDirectory(root, "nested")).toBe(await realpath(nested));
    expect(await resolveSourceDirectory(undefined, root)).toBe(await realpath(root));
    await expect(resolveSourceDirectory(root, "missing-dir")).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(resolveSourceDirectory(root, "plain.txt")).rejects.toMatchObject({
      code: "NOT_A_DIRECTORY",
    });
    await rm(root, { recursive: true, force: true });
  });

  it("propagates realpath failures such as symlink loops verbatim", async () => {
    const loop = await mkdtemp(path.join(os.tmpdir(), "resolve-loop-"));
    const first = path.join(loop, "first");
    const second = path.join(loop, "second");
    await symlink(second, first);
    await symlink(first, second);
    await expect(resolveSourceDirectory(loop, "first")).rejects.toMatchObject({ code: "ELOOP" });
    await rm(loop, { recursive: true, force: true });
  });
});
