import { homedir } from "node:os";
import { isAbsolute } from "node:path";
import {
  EXTERNAL_DIRECTORY,
  type ExternalDirectoryPolicy,
  type PermissionAsk,
  type PermissionDecision,
  type PermissionDecisionOptions,
  type PermissionSessionClient,
  permissionCallID,
  permissionKind,
} from "../domain/permissions.js";

/**
 * Pure decision engine for permission asks, extracted from the domain layer
 * verbatim: `groundExternalPatterns` needs POSIX path/home semantics
 * (`node:path` / `node:os`) to keep its tilde-expansion and absolute-path
 * behaviour byte-for-byte identical, so it lives here rather than in the
 * Node-free domain contracts. The client port stays structural — no SDK.
 */

/**
 * Tools that only observe. OpenCode raises a single `external_directory`
 * permission for reads and writes alike, so the operation has to be recovered
 * from the tool that triggered it. Names verified against the live catalog
 * (`client.tool.ids()` on opencode 1.18.18) — there is no `list` tool.
 */
const READ_ONLY_TOOLS = new Set(["read", "grep", "glob", "webfetch", "websearch"]);

/**
 * Call ids arrive as `<tool>_<n>` (e.g. `read_0`, `write_0`), so the tool name
 * is readable straight off the event with no round-trip and no race.
 */
const CALL_ID_TOOL = /^(.+)_\d+$/;

/** Attempts to correlate a permission to its tool call before giving up. */
const CORRELATION_ATTEMPTS = 3;

/** Delay between correlation attempts, covering the event/message write race. */
const CORRELATION_DELAY_MS = 100;

/**
 * True when every external-resource pattern resolves to a path inside
 * `rootDirectory`.
 *
 * `external_directory` asks carry the canonical resource pattern of the
 * directory that was touched (e.g. `/repo/ui/*`), so containment can be decided
 * without correlating a tool call. Non-string entries, relative paths, and an
 * empty pattern list fail closed.
 */
export function groundExternalPatterns(patterns: unknown, rootDirectory: string): boolean {
  if (!Array.isArray(patterns) || patterns.length === 0) return false;

  const root = rootDirectory.replace(/\/+$/, "");

  return patterns.every((entry) => {
    if (typeof entry !== "string") return false;

    let pattern = entry.replace(/\/\*{1,2}$/, "");
    if (pattern.startsWith("~")) pattern = `${homedir()}${pattern.slice(1)}`;
    pattern = pattern.replace(/\\/g, "/").replace(/\/+$/, "");

    if (!isAbsolute(pattern)) return false;
    return pattern === root || `${pattern}/`.startsWith(`${root}/`);
  });
}

/** A shell ask is recognisable from its metadata or its resolved tool name. */
function isShellAsk(ask: PermissionAsk, resolvedToolName: string | undefined): boolean {
  return ask.metadata?.command !== undefined || resolvedToolName === "bash";
}

function shellDecision(ask: PermissionAsk, rootDirectory: string | undefined): PermissionDecision {
  const inside =
    rootDirectory !== undefined &&
    Array.isArray(ask.patterns) &&
    groundExternalPatterns(ask.patterns, rootDirectory);

  return inside
    ? { response: "once", reason: "shell command inside the server working directory" }
    : { response: "reject", reason: "shell command outside the working directory" };
}

/**
 * Find the tool that raised a permission.
 *
 * The call id encodes the tool name, which is the fast path. If a future
 * server stops encoding it, fall back to matching the id against the session's
 * tool parts — retried, because the event can land before the part is readable.
 */
async function resolveToolName(
  client: PermissionSessionClient,
  ask: PermissionAsk,
  sleep: (ms: number) => Promise<void>,
): Promise<string | undefined> {
  const callID = permissionCallID(ask);
  if (callID === undefined) return undefined;

  const encoded = CALL_ID_TOOL.exec(callID);
  if (encoded) return encoded[1];

  for (let attempt = 0; attempt < CORRELATION_ATTEMPTS; attempt++) {
    if (attempt > 0) await sleep(CORRELATION_DELAY_MS);
    const res = await client.session.messages({ path: { id: ask.sessionID } });
    for (const message of res.data ?? []) {
      for (const part of message.parts) {
        if (part.type === "tool" && part.callID === callID) return part.tool;
      }
    }
  }
  return undefined;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Decide how to answer a pending permission request.
 *
 * Anything that is not `external_directory` targets the directory the server
 * was launched in, which the caller already owns — approved with `always` so
 * repeat calls stop round-tripping.
 *
 * External reads are approved with `once` rather than `always` on purpose: an
 * `always` reply persists the approval keyed by directory pattern, not by
 * operation, which would silently let a later write into that same directory
 * through and defeat the read-only boundary.
 */
export async function decidePermission(
  client: PermissionSessionClient,
  ask: PermissionAsk,
  policy: ExternalDirectoryPolicy,
  options: PermissionDecisionOptions = {},
): Promise<PermissionDecision> {
  const sleep = options.sleep ?? defaultSleep;
  const rootDirectory = options.rootDirectory;

  if (permissionKind(ask) !== EXTERNAL_DIRECTORY) {
    return { response: "always", reason: "inside the server working directory" };
  }
  if (policy === "allow") {
    return { response: "always", reason: "external_directory policy is 'allow'" };
  }
  if (policy === "deny") {
    return { response: "reject", reason: "external_directory policy is 'deny'" };
  }

  // Shell commands carry their own metadata shape and can write through any
  // number of paths. They are never read-only, but an ask that stays inside the
  // server launch tree can still be approved without a round-trip.
  const hasCommand = ask.metadata?.command !== undefined;
  const tool = hasCommand ? undefined : await resolveToolName(client, ask, sleep);
  if (isShellAsk(ask, tool)) {
    return shellDecision(ask, rootDirectory);
  }

  if (tool === undefined) {
    return { response: "reject", reason: "could not identify the tool behind the request" };
  }
  if (!READ_ONLY_TOOLS.has(tool)) {
    return { response: "reject", reason: `'${tool}' writes outside the working directory` };
  }
  return { response: "once", reason: `'${tool}' only reads` };
}
