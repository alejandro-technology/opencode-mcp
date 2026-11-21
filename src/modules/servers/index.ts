/**
 * Public surface of the servers module.
 *
 * Legacy consumers (src/index, modules/tools, modules/shared) import from this
 * facade rather than reaching into infrastructure, per the module-boundary
 * guardrail. The live singletons — the server Map, the scope Map, the
 * responder FIFO — each live in exactly one infrastructure module; the wired
 * use cases live in `./composition.ts` (re-exported here), and the MCP
 * presentation is registered here without pulling legacy `shared/` code in.
 */
export { listAgents, listServers, startServer, stopTrackedServer } from "./composition.js";
export type {
  AgentDescriptor,
  AgentSummary,
  AgentsClient,
  DirectoryResolution,
  ExistingActiveServer,
  ListAgentsInput,
  ListAgentsOutcome,
  ListAgentsPayload,
  ListedServer,
  ListServersPayload,
  ModelSummary,
  ProviderDescriptor,
  ProviderSummary,
  RunRecordLite,
  ServerInstance,
  ServerRecord,
  StartServerInput,
  StartServerOutcome,
  StopServerOutcome,
  TaskRecordLite,
} from "./domain/index.js";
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
export { registerOpencodeListAgents } from "./presentation/mcp/list-agents.js";
export { registerOpencodeListServers } from "./presentation/mcp/list-servers.js";
export { registerOpencodeStartServer } from "./presentation/mcp/start-server.js";
export {
  registerOpencodeStopServer,
  type StopServerFn,
} from "./presentation/mcp/stop-server.js";
