/**
 * Pure contracts and field-compatibility helpers of the servers permission
 * model. Everything here is free of Node built-ins, the OpenCode SDK, the MCP
 * SDK and process state; the decision engine that consumes these contracts
 * lives in `../infrastructure/permission-decision.ts` and the live responder in
 * `../infrastructure/permissions.ts`.
 */

/**
 * A pending permission request, as the OpenCode server actually emits it.
 *
 * The SDK's generated `Permission` type is stale relative to the running
 * binary (verified against opencode 1.18.18 / `@opencode-ai/sdk` 1.17.20):
 * the live event is `permission.asked` rather than `permission.updated`, the
 * permission kind arrives as `permission` rather than `type`, and the call id
 * is nested under `tool`. Both spellings are accepted so this keeps working
 * whichever side moves first.
 */
export interface PermissionAsk {
  id: string;
  sessionID: string;
  /** Live server field. */
  permission?: string;
  /** Generated-SDK field. */
  type?: string;
  patterns?: string[];
  always?: string[];
  metadata?: Record<string, unknown>;
  /** Live server nests the originating call here. */
  tool?: { messageID?: string; callID?: string };
  /** Generated-SDK field. */
  callID?: string;
}

/** A pending request as the v2 REST surface lists it. */
export interface PendingPermissionItem {
  id: string;
  sessionID: string;
  action?: string;
  resources?: string[];
  metadata?: Record<string, unknown>;
  save?: string[];
  source?: { messageID?: string; callID?: string };
}

/** The permission kind, reading whichever field this server version emits. */
export function permissionKind(ask: PermissionAsk): string | undefined {
  return ask.permission ?? ask.type;
}

/** The originating tool call id, reading whichever field this server emits. */
export function permissionCallID(ask: PermissionAsk): string | undefined {
  return ask.tool?.callID ?? ask.callID;
}

/**
 * How the delegated agent may touch paths outside the directory the server was
 * launched in.
 *
 * - `read-only` (default): reads outside the cwd are approved, writes are rejected.
 * - `allow`: no boundary at all — anything outside the cwd is approved.
 * - `deny`: nothing outside the cwd is reachable.
 */
export type ExternalDirectoryPolicy = "read-only" | "allow" | "deny";

export const DEFAULT_EXTERNAL_DIRECTORY_POLICY: ExternalDirectoryPolicy = "read-only";

/** The permission type OpenCode raises for any path outside the server cwd. */
export const EXTERNAL_DIRECTORY = "external_directory";

export type PermissionResponse = "once" | "always" | "reject";

export interface PermissionDecision {
  response: PermissionResponse;
  reason: string;
}

/**
 * Minimal read-only surface of an OpenCode client that the decision logic
 * needs. Declared structurally so this domain module never imports the SDK;
 * the real `OpencodeClient` satisfies it.
 */
export interface PermissionSessionClient {
  session: {
    messages(options: { path: { id: string } }): Promise<{
      data?: Array<{ parts: Array<{ type: string; callID?: string; tool?: string }> }>;
    }>;
  };
}

export interface PermissionDecisionOptions {
  sleep?: (ms: number) => Promise<void>;
  rootDirectory?: string;
}

/** Map a v2 pending-list item onto the same ask shape the event stream emits. */
export function pendingItemToAsk(item: PendingPermissionItem): PermissionAsk {
  return {
    id: item.id,
    sessionID: item.sessionID,
    permission: item.action,
    patterns: item.resources,
    metadata: item.metadata,
    always: item.save,
    tool: item.source
      ? { messageID: item.source.messageID, callID: item.source.callID }
      : undefined,
  };
}
