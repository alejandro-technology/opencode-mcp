/**
 * Public surface of the servers module (Fase 4A).
 *
 * Legacy consumers (src/index, modules/tools, modules/shared) import from this
 * facade rather than reaching into infrastructure, per the module-boundary
 * guardrail. The live singletons — the server Map, the scope Map, the
 * responder FIFO — each live in exactly one infrastructure module.
 */
export {
  DEFAULT_EXTERNAL_DIRECTORY_POLICY,
  EXTERNAL_DIRECTORY,
  type ExternalDirectoryPolicy,
  type PendingPermissionItem,
  type PermissionAsk,
  type PermissionDecision,
  type PermissionDecisionOptions,
  type PermissionResponse,
  type PermissionSessionClient,
  permissionCallID,
  permissionKind,
} from "./domain/permissions.js";
export { fetchWithDeadline } from "./infrastructure/fetch-with-deadline.js";
export { decidePermission, groundExternalPatterns } from "./infrastructure/permission-decision.js";
export {
  CHILD_POLL_MS,
  registerPermissionSession,
  stopPermissionScope,
  stopPermissionScopesForServer,
  unregisterPermissionSession,
} from "./infrastructure/permission-scopes.js";
export {
  buildServerConfig,
  getExternalDirectoryPolicy,
  type PermissionResponder,
  type PermissionResponderOptions,
  startPermissionResponder,
} from "./infrastructure/permissions.js";
export { sdkResponseError } from "./infrastructure/sdk-response.js";
export {
  getServer,
  killAllServers,
  type OpencodeServerInstance,
  registerServer,
  removeServer,
} from "./infrastructure/server-registry.js";
