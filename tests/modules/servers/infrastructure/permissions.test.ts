import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ExternalDirectoryPolicy,
  PermissionAsk,
  PermissionSessionClient,
} from "../../../../src/modules/servers/domain/permissions.js";
import {
  buildServerConfig,
  getExternalDirectoryPolicy,
  type PermissionResponder,
  startPermissionResponder,
} from "../../../../src/modules/servers/infrastructure/permissions.js";

/**
 * Mirrors the payload the live server emits (opencode 1.18.18): `permission`
 * rather than `type`, and the call id nested under `tool`.
 */
function ask(overrides: Partial<PermissionAsk> = {}): PermissionAsk {
  return {
    id: "per_1",
    sessionID: "ses_1",
    permission: "external_directory",
    patterns: ["/private/tmp/*"],
    always: ["/private/tmp/*"],
    metadata: { filepath: "/private/tmp/brief.md", parentDir: "/private/tmp" },
    tool: { messageID: "msg_1", callID: "read_0" },
    ...overrides,
  };
}

interface FakeClientOptions {
  messages?: unknown;
  subscribe?: (options?: { signal?: AbortSignal }) => Promise<{ stream: AsyncGenerator<unknown> }>;
  reply?: (args: unknown) => Promise<unknown>;
}

function fakeClient(options: FakeClientOptions = {}) {
  const replies: unknown[] = [];
  const client = {
    session: {
      messages: vi.fn(async () => ({ data: options.messages })),
    },
    event: {
      subscribe: options.subscribe ?? vi.fn(),
    },
    postSessionIdPermissionsPermissionId: vi.fn(async (args: unknown) => {
      replies.push(args);
      return options.reply ? options.reply(args) : { data: {} };
    }),
  };
  return { client: client as unknown as PermissionSessionClient, raw: client, replies };
}

async function* streamOf(...events: unknown[]) {
  for (const event of events) yield event;
}

const noSleep = async () => {};

describe("buildServerConfig", () => {
  it("keeps external_directory on ask so the responder can apply the read/write split", () => {
    expect(buildServerConfig("read-only")).toEqual({
      permission: { external_directory: "ask" },
    });
  });

  it("allows the whole launch tree natively when a root directory is provided", () => {
    expect(buildServerConfig("read-only", { rootDirectory: "/repo/app" })).toEqual({
      permission: { external_directory: { "/repo/app/**": "allow" } },
    });
  });

  it("maps allow and deny straight through to the config", () => {
    expect(buildServerConfig("allow")).toEqual({ permission: { external_directory: "allow" } });
    expect(buildServerConfig("deny")).toEqual({ permission: { external_directory: "deny" } });
  });

  it("ignores the root directory under allow and deny", () => {
    expect(buildServerConfig("allow", { rootDirectory: "/repo/app" })).toEqual({
      permission: { external_directory: "allow" },
    });
    expect(buildServerConfig("deny", { rootDirectory: "/repo/app" })).toEqual({
      permission: { external_directory: "deny" },
    });
  });

  it("touches only external_directory so user deny globs survive the merge", () => {
    const config = buildServerConfig("read-only");
    expect(Object.keys(config.permission ?? {})).toEqual(["external_directory"]);
  });
});

describe("policy type", () => {
  it("covers every documented policy", () => {
    const policies: ExternalDirectoryPolicy[] = ["read-only", "allow", "deny"];
    expect(policies.map(buildServerConfig)).toHaveLength(3);
  });
});

describe("getExternalDirectoryPolicy", () => {
  const originalEnv = process.env.OPENCODE_MCP_EXTERNAL_DIR;
  const originalArgv = process.argv;

  beforeEach(() => {
    process.argv = ["node", "server.js"];
    delete process.env.OPENCODE_MCP_EXTERNAL_DIR;
  });

  afterEach(() => {
    process.argv = originalArgv;
    if (originalEnv === undefined) delete process.env.OPENCODE_MCP_EXTERNAL_DIR;
    else process.env.OPENCODE_MCP_EXTERNAL_DIR = originalEnv;
  });

  it("defaults to read-only", () => {
    expect(getExternalDirectoryPolicy()).toBe("read-only");
  });

  it("reads the env var, case-insensitively and trimmed", () => {
    process.env.OPENCODE_MCP_EXTERNAL_DIR = "  ALLOW ";
    expect(getExternalDirectoryPolicy()).toBe("allow");
  });

  it("falls back to the default for an unrecognised env value", () => {
    process.env.OPENCODE_MCP_EXTERNAL_DIR = "yolo";
    expect(getExternalDirectoryPolicy()).toBe("read-only");
  });

  it("reads a CLI arg when the env var is absent", () => {
    process.argv = ["node", "server.js", "OPENCODE_MCP_EXTERNAL_DIR=deny"];
    expect(getExternalDirectoryPolicy()).toBe("deny");
  });

  it("falls back to the default for an unrecognised CLI value", () => {
    process.argv = ["node", "server.js", "OPENCODE_MCP_EXTERNAL_DIR=nope"];
    expect(getExternalDirectoryPolicy()).toBe("read-only");
  });

  it("prefers the env var over the CLI arg", () => {
    process.env.OPENCODE_MCP_EXTERNAL_DIR = "deny";
    process.argv = ["node", "server.js", "OPENCODE_MCP_EXTERNAL_DIR=allow"];
    expect(getExternalDirectoryPolicy()).toBe("deny");
  });
});

describe("startPermissionResponder", () => {
  it("answers a permission.asked request and reports the decision", async () => {
    let responder!: PermissionResponder;
    const decisions: unknown[] = [];
    const subscribe = vi.fn(async () => ({
      stream: streamOf({ type: "permission.asked", properties: ask({ permission: "bash" }) }),
    }));
    const { client, replies } = fakeClient({ subscribe });

    responder = startPermissionResponder(client, {
      policy: "read-only",
      sleep: async () => responder.stop(),
      onDecision: (a, d) => decisions.push([a.id, d.response]),
    });
    await responder.done;

    expect(replies).toEqual([
      { path: { id: "ses_1", permissionID: "per_1" }, body: { response: "always" } },
    ]);
    expect(decisions).toEqual([["per_1", "always"]]);
  });

  it("also answers the generated-SDK permission.updated event", async () => {
    let responder!: PermissionResponder;
    const subscribe = vi.fn(async () => ({
      stream: streamOf({ type: "permission.updated", properties: ask({ permission: "bash" }) }),
    }));
    const { client, replies } = fakeClient({ subscribe });

    responder = startPermissionResponder(client, {
      policy: "read-only",
      sleep: async () => responder.stop(),
    });
    await responder.done;

    expect(replies).toHaveLength(1);
  });

  it("ignores events that are not permission requests", async () => {
    let responder!: PermissionResponder;
    const subscribe = vi.fn(async () => ({
      stream: streamOf(
        { type: "session.status", properties: {} },
        { type: "message.part.delta", properties: {} },
      ),
    }));
    const { client, replies } = fakeClient({ subscribe });

    responder = startPermissionResponder(client, {
      policy: "allow",
      sleep: async () => responder.stop(),
    });
    await responder.done;

    expect(replies).toEqual([]);
  });

  it("approves an external read and rejects an external write", async () => {
    let responder!: PermissionResponder;
    const subscribe = vi.fn(async () => ({
      stream: streamOf(
        { type: "permission.asked", properties: ask({ id: "p-read" }) },
        {
          type: "permission.asked",
          properties: ask({ id: "p-write", tool: { callID: "write_0" } }),
        },
      ),
    }));
    const { client, replies } = fakeClient({ subscribe });

    responder = startPermissionResponder(client, {
      policy: "read-only",
      sleep: async () => responder.stop(),
    });
    await responder.done;

    expect(replies).toEqual([
      { path: { id: "ses_1", permissionID: "p-read" }, body: { response: "once" } },
      { path: { id: "ses_1", permissionID: "p-write" }, body: { response: "reject" } },
    ]);
  });

  it("stops mid-stream without answering the remaining requests", async () => {
    let responder!: PermissionResponder;
    const subscribe = vi.fn(async () => ({
      stream: streamOf(
        { type: "permission.asked", properties: ask({ id: "p-1", permission: "bash" }) },
        { type: "permission.asked", properties: ask({ id: "p-2", permission: "bash" }) },
      ),
    }));
    const { client, replies } = fakeClient({ subscribe });

    responder = startPermissionResponder(client, {
      policy: "allow",
      sleep: noSleep,
      onDecision: () => responder.stop(),
    });
    await responder.done;

    expect(replies).toHaveLength(1);
  });

  it("exits after the stream drains when stopped, without waiting to reconnect", async () => {
    let responder!: PermissionResponder;
    const subscribe = vi.fn(async () => ({
      stream: streamOf({ type: "permission.asked", properties: ask({ permission: "bash" }) }),
    }));
    const { client, replies } = fakeClient({ subscribe });

    // No `sleep` override: stopping inside the stream must short-circuit the
    // reconnect wait, so the built-in timer is never armed.
    responder = startPermissionResponder(client, {
      policy: "allow",
      onDecision: () => responder.stop(),
    });
    await responder.done;

    expect(replies).toHaveLength(1);
    expect(subscribe).toHaveBeenCalledOnce();
  });

  it("reports a subscribe failure and re-subscribes until stopped", async () => {
    let responder!: PermissionResponder;
    const errors: unknown[] = [];
    const subscribe = vi
      .fn()
      .mockRejectedValueOnce(new Error("stream down"))
      .mockImplementation(async () => ({ stream: streamOf() }));
    const { client } = fakeClient({ subscribe });

    let sleeps = 0;
    responder = startPermissionResponder(client, {
      policy: "allow",
      onError: (error) => errors.push(error),
      sleep: async () => {
        sleeps++;
        if (sleeps === 2) responder.stop();
      },
    });
    await responder.done;

    expect((errors[0] as Error).message).toBe("stream down");
    expect(subscribe).toHaveBeenCalledTimes(2);
  });

  it("reports a reply failure without tearing down the MCP server", async () => {
    let responder!: PermissionResponder;
    const errors: unknown[] = [];
    const subscribe = vi.fn(async () => ({
      stream: streamOf({ type: "permission.asked", properties: ask({ permission: "bash" }) }),
    }));
    const { client } = fakeClient({
      subscribe,
      reply: async () => {
        throw new Error("reply failed");
      },
    });

    responder = startPermissionResponder(client, {
      policy: "allow",
      onError: (error) => errors.push(error),
      sleep: async () => responder.stop(),
    });
    await responder.done;

    expect((errors[0] as Error).message).toBe("reply failed");
  });

  it("reports response-level permission reply failures", async () => {
    let responder!: PermissionResponder;
    const errors: unknown[] = [];
    const subscribe = vi.fn(async () => ({
      stream: streamOf({ type: "permission.asked", properties: ask({ permission: "bash" }) }),
    }));
    const { client } = fakeClient({
      subscribe,
      reply: async () => ({ error: { message: "HTTP 500" } }),
    });

    responder = startPermissionResponder(client, {
      policy: "allow",
      onError: (error) => errors.push(error),
      sleep: async () => responder.stop(),
    });
    await responder.done;

    expect(errors).toEqual([{ message: "HTTP 500" }]);
  });

  it("swallows errors and decisions when no callbacks are supplied", async () => {
    let responder!: PermissionResponder;
    const subscribe = vi
      .fn()
      .mockRejectedValueOnce(new Error("silent"))
      .mockImplementation(async () => ({
        stream: streamOf({
          type: "permission.asked",
          properties: ask({ permission: "bash" }),
        }),
      }));
    const { client, replies } = fakeClient({ subscribe });

    let sleeps = 0;
    responder = startPermissionResponder(client, {
      policy: "allow",
      sleep: async () => {
        sleeps++;
        if (sleeps === 2) responder.stop();
      },
    });
    await responder.done;

    expect(replies).toHaveLength(1);
  });

  it("returns immediately when stopped before the stream yields", async () => {
    const subscribe = vi.fn(async () => ({ stream: streamOf({ type: "permission.asked" }) }));
    const { client, replies } = fakeClient({ subscribe });

    const responder = startPermissionResponder(client, { policy: "allow", sleep: noSleep });
    responder.stop();
    await responder.done;

    expect(replies).toEqual([]);
  });

  it("falls back to the resolved policy when none is passed", async () => {
    const original = process.env.OPENCODE_MCP_EXTERNAL_DIR;
    process.env.OPENCODE_MCP_EXTERNAL_DIR = "deny";
    let responder!: PermissionResponder;
    const subscribe = vi.fn(async () => ({
      stream: streamOf({ type: "permission.asked", properties: ask() }),
    }));
    const { client, replies } = fakeClient({ subscribe });

    responder = startPermissionResponder(client, { sleep: async () => responder.stop() });
    await responder.done;

    expect(replies).toEqual([
      { path: { id: "ses_1", permissionID: "per_1" }, body: { response: "reject" } },
    ]);

    if (original === undefined) delete process.env.OPENCODE_MCP_EXTERNAL_DIR;
    else process.env.OPENCODE_MCP_EXTERNAL_DIR = original;
  });

  it("answers only permission events for dynamically allowed session IDs", async () => {
    let responder!: PermissionResponder;
    let receivedSignal: AbortSignal | undefined;
    const subscribe = vi.fn(async (options?: { signal?: AbortSignal }) => {
      receivedSignal = options?.signal;
      return {
        stream: streamOf(
          { type: "permission.asked", properties: ask({ sessionID: "unowned" }) },
          { type: "permission.asked", properties: ask({ sessionID: "ses_1" }) },
        ),
      };
    });
    const { client, replies } = fakeClient({ subscribe });
    responder = startPermissionResponder(client, {
      policy: "allow",
      allowedSessionIDs: () => new Set(["ses_1"]),
      onDecision: () => responder.stop(),
    });
    await responder.done;
    expect(subscribe).toHaveBeenCalledWith({ signal: expect.any(AbortSignal) });
    expect(receivedSignal?.aborted).toBe(true);
    expect(replies).toEqual([
      { path: { id: "ses_1", permissionID: "per_1" }, body: { response: "always" } },
    ]);
  });

  it("aborts a blocked event subscription immediately when stopped", async () => {
    let receivedSignal: AbortSignal | undefined;
    const subscribe = vi.fn((options?: { signal?: AbortSignal }) => {
      const signal = options?.signal;
      receivedSignal = signal;
      if (!signal) throw new Error("responder omitted abort signal");
      return new Promise<never>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    });
    const { client, replies } = fakeClient({ subscribe });
    const responder = startPermissionResponder(client, { policy: "allow" });
    await Promise.resolve();
    responder.stop();
    await responder.done;
    expect(receivedSignal?.aborted).toBe(true);
    expect(replies).toEqual([]);
  });
});

describe("startPermissionResponder v2 drain", () => {
  const baseUrl = "http://127.0.0.1:4096";

  /** A v1 event stream that never yields, so the SSE loop stays dormant. */
  function blockingSubscribe() {
    return vi.fn((options?: { signal?: AbortSignal }) => {
      const signal = options?.signal;
      if (!signal) throw new Error("responder omitted abort signal");
      return new Promise<never>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    });
  }

  function jsonResponse(body: unknown, ok = true, status = 200) {
    return { ok, status, json: async () => body } as unknown as Response;
  }

  function stubFetch(handler: (url: string, init?: RequestInit) => unknown) {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calls.push({ url, init });
      return handler(url, init);
    });
    vi.stubGlobal("fetch", mock);
    const replies = () => calls.filter((call) => call.url.includes("/reply"));
    return { calls, mock, replies };
  }

  function pending(overrides: Record<string, unknown> = {}) {
    return {
      id: "per_1",
      sessionID: "ses_1",
      action: "external_directory",
      resources: ["/work/project/pkg/*"],
      metadata: {},
      save: [],
      source: { messageID: "msg_1", callID: "read_0" },
      ...overrides,
    };
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("lists pending requests with the encoded directory and replies to the right URL", async () => {
    let responder!: PermissionResponder;
    const directory = "/work/my project";
    const decisions: unknown[] = [];
    const { calls } = stubFetch((url) =>
      url.includes("/api/permission/request")
        ? jsonResponse({ data: [pending({ resources: [`${directory}/pkg/*`] })] })
        : jsonResponse({}),
    );
    const { client } = fakeClient({ subscribe: blockingSubscribe() });

    responder = startPermissionResponder(client, {
      policy: "read-only",
      baseUrl,
      directory,
      sleep: async () => responder.stop(),
      onDecision: (a, d) => decisions.push([a.id, d.response]),
    });
    await responder.done;

    expect(calls[0].url).toBe(
      `${baseUrl}/api/permission/request?directory=${encodeURIComponent(directory)}`,
    );
    const reply = calls.find((call) => call.url.includes("/reply"));
    expect(reply?.url).toBe(`${baseUrl}/api/session/ses_1/permission/per_1/reply`);
    expect(reply?.init).toMatchObject({
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reply: "once" }),
    });
    expect(decisions).toEqual([["per_1", "once"]]);
  });

  it("omits the directory query and tolerates a missing source", async () => {
    let responder!: PermissionResponder;
    const { calls } = stubFetch((url) =>
      url.includes("/api/permission/request")
        ? jsonResponse({
            data: [pending({ source: undefined, metadata: { command: "ls" }, resources: [] })],
          })
        : jsonResponse({}),
    );
    const { client } = fakeClient({ subscribe: blockingSubscribe() });

    responder = startPermissionResponder(client, {
      policy: "deny",
      baseUrl,
      sleep: async () => responder.stop(),
    });
    await responder.done;

    expect(calls[0].url).toBe(`${baseUrl}/api/permission/request`);
    const reply = calls.find((call) => call.url.includes("/reply"));
    expect(JSON.parse(String(reply?.init?.body))).toEqual({ reply: "reject" });
  });

  it("skips unowned sessions without marking them handled, then answers once accepted", async () => {
    let responder!: PermissionResponder;
    const allowed = new Set<string>();
    const { replies } = stubFetch((url) =>
      url.includes("/api/permission/request")
        ? jsonResponse({ data: [pending()] })
        : jsonResponse({}),
    );
    const { client } = fakeClient({ subscribe: blockingSubscribe() });
    let sleeps = 0;

    responder = startPermissionResponder(client, {
      policy: "allow",
      baseUrl,
      allowedSessionIDs: () => allowed,
      sleep: async () => {
        sleeps++;
        if (sleeps === 1) {
          allowed.add("ses_1");
          return;
        }
        responder.stop();
      },
    });
    await responder.done;

    expect(replies()).toHaveLength(1);
  });

  it("marks a request handled so the next tick does not answer it again", async () => {
    let responder!: PermissionResponder;
    const { replies } = stubFetch((url) =>
      url.includes("/api/permission/request")
        ? jsonResponse({ data: [pending()] })
        : jsonResponse({}),
    );
    const { client } = fakeClient({ subscribe: blockingSubscribe() });
    let sleeps = 0;

    responder = startPermissionResponder(client, {
      policy: "allow",
      baseUrl,
      sleep: async () => {
        sleeps++;
        if (sleeps === 2) responder.stop();
      },
    });
    await responder.done;

    expect(replies()).toHaveLength(1);
  });

  it("reports a non-ok list response and keeps polling", async () => {
    let responder!: PermissionResponder;
    const errors: unknown[] = [];
    stubFetch(() => jsonResponse({}, false, 404));
    const { client } = fakeClient({ subscribe: blockingSubscribe() });
    let sleeps = 0;

    responder = startPermissionResponder(client, {
      policy: "allow",
      baseUrl,
      onError: (error) => errors.push(error),
      sleep: async () => {
        sleeps++;
        if (sleeps === 1) responder.stop();
      },
    });
    await responder.done;

    expect((errors[0] as Error).message).toBe("permission list failed: HTTP 404");
  });

  it("reports a non-ok reply and does not retry the same request", async () => {
    let responder!: PermissionResponder;
    const errors: unknown[] = [];
    const { replies } = stubFetch((url) =>
      url.includes("/api/permission/request")
        ? jsonResponse({ data: [pending()] })
        : jsonResponse({}, false, 404),
    );
    const { client } = fakeClient({ subscribe: blockingSubscribe() });
    let sleeps = 0;

    responder = startPermissionResponder(client, {
      policy: "allow",
      baseUrl,
      onError: (error) => errors.push(error),
      sleep: async () => {
        sleeps++;
        if (sleeps === 2) responder.stop();
      },
    });
    await responder.done;

    expect((errors[0] as Error).message).toBe("permission reply failed: HTTP 404");
    expect(replies()).toHaveLength(1);
  });

  it("reports a thrown list fetch and keeps looping", async () => {
    let responder!: PermissionResponder;
    const errors: unknown[] = [];
    stubFetch(() => {
      throw new Error("network down");
    });
    const { client } = fakeClient({ subscribe: blockingSubscribe() });
    let sleeps = 0;

    responder = startPermissionResponder(client, {
      policy: "allow",
      baseUrl,
      onError: (error) => errors.push(error),
      sleep: async () => {
        sleeps++;
        if (sleeps === 1) responder.stop();
      },
    });
    await responder.done;

    expect((errors[0] as Error).message).toBe("network down");
  });

  it("stops promptly while waiting for the next poll", async () => {
    const { mock } = stubFetch(() => jsonResponse({ data: [] }));
    const { client } = fakeClient({ subscribe: blockingSubscribe() });

    const responder = startPermissionResponder(client, {
      policy: "allow",
      baseUrl,
      sleep: () => new Promise<void>(() => {}),
    });
    await vi.waitFor(() => expect(mock).toHaveBeenCalledTimes(1));
    responder.stop();
    await responder.done;
  });

  it("caps the handled-id memory at 512 entries", async () => {
    let responder!: PermissionResponder;
    const items = Array.from({ length: 513 }, (_, index) =>
      pending({ id: `per_${index}`, source: undefined }),
    );
    const { replies } = stubFetch((url) =>
      url.includes("/api/permission/request") ? jsonResponse({ data: items }) : jsonResponse({}),
    );
    const { client } = fakeClient({ subscribe: blockingSubscribe() });

    responder = startPermissionResponder(client, {
      policy: "deny",
      baseUrl,
      sleep: async () => responder.stop(),
    });
    await responder.done;

    expect(replies()).toHaveLength(513);
  });

  it("handles a list body with no data and exits silently when stopped during a fetch", async () => {
    let responder!: PermissionResponder;
    const errors: unknown[] = [];
    let calls = 0;
    stubFetch(() => {
      calls++;
      if (calls === 1) return jsonResponse({});
      responder.stop();
      throw new Error("aborted");
    });
    const { client } = fakeClient({ subscribe: blockingSubscribe() });

    responder = startPermissionResponder(client, {
      policy: "allow",
      baseUrl,
      onError: (error) => errors.push(error),
      sleep: async () => {},
    });
    await responder.done;

    expect(errors).toEqual([]);
  });

  it("exits silently when stopped during a reply failure", async () => {
    let responder!: PermissionResponder;
    const errors: unknown[] = [];
    stubFetch((url) => {
      if (url.includes("/api/permission/request")) return jsonResponse({ data: [pending()] });
      responder.stop();
      throw new Error("aborted");
    });
    const { client } = fakeClient({ subscribe: blockingSubscribe() });

    responder = startPermissionResponder(client, {
      policy: "allow",
      baseUrl,
      onError: (error) => errors.push(error),
      sleep: async () => responder.stop(),
    });
    await responder.done;

    expect(errors).toEqual([]);
  });
});
