import type { Config, OpencodeClient } from "@opencode-ai/sdk";
import {
  DEFAULT_EXTERNAL_DIRECTORY_POLICY,
  type ExternalDirectoryPolicy,
  type PendingPermissionItem,
  type PermissionAsk,
  type PermissionDecision,
  pendingItemToAsk,
} from "../domain/permissions.js";
import { decidePermission } from "./permission-decision.js";

/**
 * Live permission plumbing of the servers module: the env/CLI policy resolver,
 * the server config builder and the headless permission responder (legacy SSE
 * loop plus the v2 REST pending-list drain). Decision rules live in
 * `./permission-decision.ts`; contracts in `../domain/permissions.js`.
 */

const POLICIES: ReadonlySet<string> = new Set<ExternalDirectoryPolicy>([
  "read-only",
  "allow",
  "deny",
]);

/**
 * Resolve the external-directory policy.
 *
 * Precedence: the `OPENCODE_MCP_EXTERNAL_DIR` environment variable wins over an
 * `OPENCODE_MCP_EXTERNAL_DIR=<policy>` CLI arg, which wins over `read-only`.
 * Unrecognised values fall back to the default.
 *
 * Reads `process.env` / `process.argv` lazily on each call so tests can vary
 * them between invocations without module re-import tricks.
 */
export function getExternalDirectoryPolicy(): ExternalDirectoryPolicy {
  const fromEnv = parsePolicy(process.env.OPENCODE_MCP_EXTERNAL_DIR);
  if (fromEnv !== undefined) return fromEnv;

  const argPrefix = "OPENCODE_MCP_EXTERNAL_DIR=";
  const argEntry = process.argv.find((arg) => arg.startsWith(argPrefix));
  if (argEntry !== undefined) {
    const fromArg = parsePolicy(argEntry.slice(argPrefix.length));
    if (fromArg !== undefined) return fromArg;
  }

  return DEFAULT_EXTERNAL_DIRECTORY_POLICY;
}

function parsePolicy(value: string | undefined): ExternalDirectoryPolicy | undefined {
  if (value === undefined) return undefined;
  const normalized = value.trim().toLowerCase();
  if (!POLICIES.has(normalized)) return undefined;
  return normalized as ExternalDirectoryPolicy;
}

/**
 * Build the config handed to `createOpencodeServer`.
 *
 * OpenCode deep-merges this over the user's global config per permission key,
 * so only `external_directory` is touched — existing `read` / `edit` / `bash`
 * rules (including deny globs for secrets) survive untouched.
 *
 * When `options.rootDirectory` is provided under `read-only`, the
 * `external_directory` key becomes a single object rule allowing everything
 * inside that tree. That object replaces any lower-level `external_directory`
 * rules for the key (it does not merge with them); `read` / `edit` / `bash`
 * entries are still untouched. Paths inside the server launch tree then need
 * no permission round-trip at all.
 *
 * `read-only` without a root keeps the key on `ask` on purpose: the permission
 * responder is what applies the read/write split, and it can only do that if
 * OpenCode still raises the request.
 *
 * The generated `Config` type only admits a scalar for this key, but the live
 * server also accepts an object of glob rules. Keep the cast scoped here.
 */
type ExternalDirectoryConfig = NonNullable<Config["permission"]>["external_directory"];

export function buildServerConfig(
  policy: ExternalDirectoryPolicy,
  options: { rootDirectory?: string } = {},
): Config {
  if (policy === "read-only") {
    const rootDirectory = options.rootDirectory;
    if (rootDirectory === undefined) {
      return { permission: { external_directory: "ask" } };
    }
    const rules = {
      [`${rootDirectory}/**`]: "allow",
    } as unknown as ExternalDirectoryConfig;
    return { permission: { external_directory: rules } };
  }
  return { permission: { external_directory: policy } };
}

/** Event types that carry a pending permission request. */
const PERMISSION_EVENTS: ReadonlySet<string> = new Set(["permission.asked", "permission.updated"]);

/** Delay before re-subscribing after the event stream drops. */
const RECONNECT_DELAY_MS = 1_000;

/** Poll interval for the v2 pending-permission drain loop. */
const PENDING_POLL_MS = 1_000;

/** Upper bound on the remembered-handled permission ids. */
const HANDLED_LIMIT = 512;

export interface PermissionResponderOptions {
  policy?: ExternalDirectoryPolicy;
  /** Called on stream/reply failures so they never bubble into the MCP server. */
  onError?: (error: unknown) => void;
  /** Called after each answered request; useful for diagnostics and tests. */
  onDecision?: (ask: PermissionAsk, decision: PermissionDecision) => void;
  sleep?: (ms: number) => Promise<void>;
  /** Dynamic allow-list; the root responder must not answer unrelated sessions. */
  allowedSessionIDs?: () => ReadonlySet<string>;
  /**
   * Base URL of a v2 server. When set, pending requests are also drained over
   * REST, because v2 servers never surface them on the legacy event stream.
   */
  baseUrl?: string;
  /** Directory scoped for the v2 pending list query. */
  directory?: string;
  /**
   * Server launch root used to ground which external asks count as inside the
   * owned tree. Falls back to `directory` when omitted.
   */
  rootDirectory?: string;
}

export interface PermissionResponder {
  stop: () => void;
  /** Resolves once the responder loop has exited. */
  done: Promise<void>;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Remember a handled id, dropping the oldest entries past the FIFO cap. */
function rememberHandled(handled: Set<string>, id: string): void {
  handled.add(id);
  if (handled.size <= HANDLED_LIMIT) return;
  const kept = Array.from(handled).slice(-HANDLED_LIMIT);
  handled.clear();
  for (const entry of kept) handled.add(entry);
}

/**
 * Answer permission requests for a headless server.
 *
 * Without this, any request configured as `ask` blocks the agent forever: there
 * is no interactive approver behind an MCP-spawned server, so the session stays
 * genuinely busy and the task never completes or fails.
 */
export function startPermissionResponder(
  client: OpencodeClient,
  options: PermissionResponderOptions = {},
): PermissionResponder {
  const policy = options.policy ?? getExternalDirectoryPolicy();
  const onError = options.onError ?? (() => {});
  const onDecision = options.onDecision ?? (() => {});
  const sleep = options.sleep ?? defaultSleep;
  const allowedSessionIDs = options.allowedSessionIDs;
  const baseUrl = options.baseUrl;
  const directory = options.directory;
  const rootDirectory = options.rootDirectory ?? options.directory;
  const controller = new AbortController();

  let stopped = false;
  const stop = () => {
    stopped = true;
    controller.abort(new Error("permission responder stopped"));
  };

  const waitFor = (ms: number) =>
    new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        controller.signal.removeEventListener("abort", finish);
        resolve();
      };
      controller.signal.addEventListener("abort", finish, { once: true });
      void sleep(ms).then(finish, finish);
    });

  const waitToReconnect = () => waitFor(RECONNECT_DELAY_MS);
  const waitForPoll = () => waitFor(PENDING_POLL_MS);

  const sseDone = (async () => {
    while (!stopped) {
      try {
        const { stream } = await client.event.subscribe({ signal: controller.signal });
        for await (const event of stream) {
          if (stopped) return;
          if (!PERMISSION_EVENTS.has(event.type)) continue;
          const ask = event.properties as unknown as PermissionAsk;
          if (allowedSessionIDs && !allowedSessionIDs().has(ask.sessionID)) continue;
          const decision = await decidePermission(client, ask, policy, {
            sleep,
            rootDirectory,
          });
          const response = await client.postSessionIdPermissionsPermissionId({
            path: { id: ask.sessionID, permissionID: ask.id },
            body: { response: decision.response },
          });
          if (response.error) throw response.error;
          onDecision(ask, decision);
        }
      } catch (error) {
        if (stopped) return;
        onError(error);
      }
      if (stopped) return;
      await waitToReconnect();
    }
  })();

  const drainDone = (async () => {
    if (baseUrl === undefined) return;

    const handled = new Set<string>();
    while (!stopped) {
      let failed = false;
      try {
        const query = directory === undefined ? "" : `?directory=${encodeURIComponent(directory)}`;
        const listResponse = await fetch(`${baseUrl}/api/permission/request${query}`, {
          signal: controller.signal,
        });
        if (!listResponse.ok) {
          throw new Error(`permission list failed: HTTP ${listResponse.status}`);
        }
        const body = (await listResponse.json()) as { data?: PendingPermissionItem[] };

        for (const item of body.data ?? []) {
          if (handled.has(item.id)) continue;
          if (allowedSessionIDs && !allowedSessionIDs().has(item.sessionID)) continue;

          rememberHandled(handled, item.id);
          const ask = pendingItemToAsk(item);
          try {
            const decision = await decidePermission(client, ask, policy, {
              sleep,
              rootDirectory,
            });
            const replyResponse = await fetch(
              `${baseUrl}/api/session/${ask.sessionID}/permission/${ask.id}/reply`,
              {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ reply: decision.response }),
                signal: controller.signal,
              },
            );
            if (!replyResponse.ok) {
              throw new Error(`permission reply failed: HTTP ${replyResponse.status}`);
            }
            onDecision(ask, decision);
          } catch (error) {
            if (stopped) return;
            onError(error);
          }
        }
      } catch (error) {
        if (stopped) return;
        onError(error);
        failed = true;
      }
      if (stopped) return;
      if (failed) await waitToReconnect();
      else await waitForPoll();
    }
  })();

  const done = Promise.all([sseDone, drainDone]).then(() => undefined);

  return { stop, done };
}
