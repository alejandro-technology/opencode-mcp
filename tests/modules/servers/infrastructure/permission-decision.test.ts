import { homedir } from "node:os";
import { describe, expect, it, vi } from "vitest";
import type {
  PermissionAsk,
  PermissionSessionClient,
} from "../../../../src/modules/servers/domain/permissions.js";
import {
  decidePermission,
  groundExternalPatterns,
} from "../../../../src/modules/servers/infrastructure/permission-decision.js";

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

function fakeClient(options: { messages?: unknown } = {}) {
  const client = {
    session: {
      messages: vi.fn(async () => ({ data: options.messages })),
    },
  };
  return { client: client as unknown as PermissionSessionClient, raw: client };
}

function toolMessages(callID: string, tool: string) {
  return [
    { info: { role: "assistant" }, parts: [{ type: "text", text: "hi" }] },
    { info: { role: "assistant" }, parts: [{ type: "tool", callID, tool, state: {} }] },
  ];
}

const noSleep = async () => {};

describe("groundExternalPatterns", () => {
  const root = "/work/project";

  it("accepts an absolute path inside the root", () => {
    expect(groundExternalPatterns([`${root}/sub/file.ts`], root)).toBe(true);
  });

  it("accepts the root itself", () => {
    expect(groundExternalPatterns([root], root)).toBe(true);
  });

  it("accepts the root with a trailing slash", () => {
    expect(groundExternalPatterns([`${root}/`], root)).toBe(true);
  });

  it("accepts a single-star resource pattern after stripping it", () => {
    expect(groundExternalPatterns([`${root}/*`], root)).toBe(true);
    expect(groundExternalPatterns([`${root}/**`], root)).toBe(true);
  });

  it("rejects a path outside the root", () => {
    expect(groundExternalPatterns(["/work/other/file.ts"], root)).toBe(false);
  });

  it("rejects a sibling whose name merely starts with the root", () => {
    expect(groundExternalPatterns([`${root}-evil/file.ts`], root)).toBe(false);
  });

  it("rejects a relative pattern", () => {
    expect(groundExternalPatterns(["project/file.ts"], root)).toBe(false);
  });

  it("rejects a non-string entry", () => {
    expect(groundExternalPatterns([42], root)).toBe(false);
  });

  it("rejects a missing or empty pattern list", () => {
    expect(groundExternalPatterns(undefined, root)).toBe(false);
    expect(groundExternalPatterns([], root)).toBe(false);
  });

  it("expands a leading tilde before checking containment", () => {
    expect(groundExternalPatterns([`${homedir()}/secrets`], root)).toBe(false);
    expect(groundExternalPatterns(["~/secrets"], root)).toBe(false);
  });

  it("normalises windows backslashes", () => {
    expect(groundExternalPatterns(["/work/project\\sub\\file.ts"], root)).toBe(true);
  });

  it("requires every pattern to be grounded", () => {
    expect(groundExternalPatterns([`${root}/a`, "/elsewhere/b"], root)).toBe(false);
  });
});

describe("decidePermission", () => {
  it("approves anything that is not external_directory with always", async () => {
    const { client } = fakeClient();
    const decision = await decidePermission(
      client,
      ask({ permission: "bash", metadata: { command: "git commit -m x" } }),
      "read-only",
      { sleep: noSleep },
    );
    expect(decision).toEqual({
      response: "always",
      reason: "inside the server working directory",
    });
  });

  it("recognises a non-external permission sent under the legacy `type` field", async () => {
    const { client } = fakeClient();
    const decision = await decidePermission(
      client,
      { id: "p", sessionID: "s", type: "bash" },
      "read-only",
      { sleep: noSleep },
    );
    expect(decision.response).toBe("always");
  });

  it("approves external access with always under the allow policy", async () => {
    const { client } = fakeClient();
    const decision = await decidePermission(client, ask(), "allow", { sleep: noSleep });
    expect(decision.response).toBe("always");
  });

  it("rejects external access under the deny policy", async () => {
    const { client } = fakeClient();
    const decision = await decidePermission(client, ask(), "deny", { sleep: noSleep });
    expect(decision.response).toBe("reject");
  });

  it("rejects an external shell command without correlating a tool", async () => {
    const { client, raw } = fakeClient();
    const decision = await decidePermission(
      client,
      ask({ metadata: { command: "rm -rf /tmp/x", directories: ["/tmp"] } }),
      "read-only",
      { sleep: noSleep },
    );
    expect(decision).toEqual({
      response: "reject",
      reason: "shell command outside the working directory",
    });
    expect(raw.session.messages).not.toHaveBeenCalled();
  });

  it("approves an external read with once, not always", async () => {
    const { client, raw } = fakeClient();
    const decision = await decidePermission(client, ask(), "read-only", { sleep: noSleep });
    expect(decision).toEqual({ response: "once", reason: "'read' only reads" });
    // The call id encodes the tool, so no message round-trip is needed.
    expect(raw.session.messages).not.toHaveBeenCalled();
  });

  it.each([
    "grep_3",
    "glob_1",
    "websearch_0",
    "webfetch_12",
  ])("approves the read-only call id %s", async (callID) => {
    const { client } = fakeClient();
    const decision = await decidePermission(client, ask({ tool: { callID } }), "read-only", {
      sleep: noSleep,
    });
    expect(decision.response).toBe("once");
  });

  it("rejects an external write", async () => {
    const { client } = fakeClient();
    const decision = await decidePermission(
      client,
      ask({ tool: { callID: "write_0" } }),
      "read-only",
      { sleep: noSleep },
    );
    expect(decision).toEqual({
      response: "reject",
      reason: "'write' writes outside the working directory",
    });
  });

  it("rejects when the permission carries no call id", async () => {
    const { client, raw } = fakeClient();
    const decision = await decidePermission(client, ask({ tool: undefined }), "read-only", {
      sleep: noSleep,
    });
    expect(decision).toEqual({
      response: "reject",
      reason: "could not identify the tool behind the request",
    });
    expect(raw.session.messages).not.toHaveBeenCalled();
  });

  it("falls back to session correlation when the call id does not encode a tool", async () => {
    const { client, raw } = fakeClient({ messages: toolMessages("opaque", "read") });
    const decision = await decidePermission(
      client,
      ask({ tool: { callID: "opaque" } }),
      "read-only",
      { sleep: noSleep },
    );
    expect(decision.response).toBe("once");
    expect(raw.session.messages).toHaveBeenCalledOnce();
  });

  it("rejects when correlation never matches a tool part", async () => {
    const { client, raw } = fakeClient({ messages: toolMessages("other", "read") });
    const decision = await decidePermission(
      client,
      ask({ tool: { callID: "opaque" } }),
      "read-only",
      { sleep: noSleep },
    );
    expect(decision.response).toBe("reject");
    expect(raw.session.messages).toHaveBeenCalledTimes(3);
  });

  it("rejects when the session has no messages at all", async () => {
    const { client } = fakeClient({ messages: undefined });
    const decision = await decidePermission(
      client,
      ask({ tool: { callID: "opaque" } }),
      "read-only",
      { sleep: noSleep },
    );
    expect(decision.response).toBe("reject");
  });

  it("retries correlation, using the real sleep, when the tool part lands late", async () => {
    const messages = vi
      .fn()
      .mockResolvedValueOnce({ data: [] })
      .mockResolvedValue({ data: toolMessages("opaque", "read") });
    const client = { session: { messages } } as unknown as PermissionSessionClient;

    const decision = await decidePermission(
      client,
      ask({ tool: { callID: "opaque" } }),
      "read-only",
    );

    expect(decision.response).toBe("once");
    expect(messages).toHaveBeenCalledTimes(2);
  });

  it("tolerates a request with no metadata", async () => {
    const { client } = fakeClient();
    const decision = await decidePermission(
      client,
      { id: "p", sessionID: "s", permission: "external_directory", tool: { callID: "read_0" } },
      "read-only",
      { sleep: noSleep },
    );
    expect(decision.response).toBe("once");
  });

  it("approves a shell command whose patterns stay inside the root", async () => {
    const { client, raw } = fakeClient();
    const decision = await decidePermission(
      client,
      ask({ tool: { callID: "bash_0" }, patterns: ["/work/project/pkg/*"], metadata: {} }),
      "read-only",
      { sleep: noSleep, rootDirectory: "/work/project" },
    );
    expect(decision).toEqual({
      response: "once",
      reason: "shell command inside the server working directory",
    });
    expect(raw.session.messages).not.toHaveBeenCalled();
  });

  it("rejects a shell command with patterns partly outside the root", async () => {
    const { client } = fakeClient();
    const decision = await decidePermission(
      client,
      ask({
        tool: { callID: "bash_0" },
        patterns: ["/work/project/pkg/*", "/elsewhere/*"],
        metadata: {},
      }),
      "read-only",
      { sleep: noSleep, rootDirectory: "/work/project" },
    );
    expect(decision).toEqual({
      response: "reject",
      reason: "shell command outside the working directory",
    });
  });

  it("rejects a shell command that carries no patterns", async () => {
    const { client } = fakeClient();
    const decision = await decidePermission(
      client,
      ask({ tool: { callID: "bash_0" }, patterns: undefined, metadata: {} }),
      "read-only",
      { sleep: noSleep, rootDirectory: "/work/project" },
    );
    expect(decision.response).toBe("reject");
  });

  it("grounds a metadata.command ask without a message round-trip", async () => {
    const { client, raw } = fakeClient();
    const decision = await decidePermission(
      client,
      ask({
        tool: { callID: "opaque" },
        patterns: ["/work/project/x"],
        metadata: { command: "ls" },
      }),
      "read-only",
      { sleep: noSleep, rootDirectory: "/work/project" },
    );
    expect(decision).toEqual({
      response: "once",
      reason: "shell command inside the server working directory",
    });
    expect(raw.session.messages).not.toHaveBeenCalled();
  });

  it("leaves the allow policy unaffected by the root directory", async () => {
    const { client } = fakeClient();
    const decision = await decidePermission(
      client,
      ask({
        tool: { callID: "bash_0" },
        patterns: ["/elsewhere/*"],
        metadata: { command: "ls" },
      }),
      "allow",
      { sleep: noSleep, rootDirectory: "/work/project" },
    );
    expect(decision).toEqual({
      response: "always",
      reason: "external_directory policy is 'allow'",
    });
  });

  it("rejects a shell command outside the root under the deny policy", async () => {
    const { client } = fakeClient();
    const decision = await decidePermission(
      client,
      ask({ patterns: ["/elsewhere/*"], metadata: { command: "rm -rf /elsewhere" } }),
      "deny",
      { sleep: noSleep, rootDirectory: "/work/project" },
    );
    expect(decision).toEqual({
      response: "reject",
      reason: "external_directory policy is 'deny'",
    });
  });
});
