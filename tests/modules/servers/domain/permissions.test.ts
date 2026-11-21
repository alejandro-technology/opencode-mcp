import { describe, expect, it } from "vitest";
import {
  DEFAULT_EXTERNAL_DIRECTORY_POLICY,
  type PermissionAsk,
  permissionCallID,
  permissionKind,
} from "../../../../src/modules/servers/domain/permissions.js";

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

describe("permission field compatibility", () => {
  it("reads the kind from the live `permission` field", () => {
    expect(permissionKind(ask())).toBe("external_directory");
  });

  it("falls back to the generated-SDK `type` field", () => {
    expect(permissionKind({ id: "p", sessionID: "s", type: "bash" })).toBe("bash");
  });

  it("returns undefined when neither field is present", () => {
    expect(permissionKind({ id: "p", sessionID: "s" })).toBeUndefined();
  });

  it("reads the call id from the live nested `tool` field", () => {
    expect(permissionCallID(ask())).toBe("read_0");
  });

  it("falls back to a top-level call id", () => {
    expect(permissionCallID({ id: "p", sessionID: "s", callID: "legacy_1" })).toBe("legacy_1");
  });

  it("returns undefined when no call id is present", () => {
    expect(permissionCallID({ id: "p", sessionID: "s" })).toBeUndefined();
  });
});

describe("default policy constant", () => {
  it("is read-only", () => {
    expect(DEFAULT_EXTERNAL_DIRECTORY_POLICY).toBe("read-only");
  });
});
