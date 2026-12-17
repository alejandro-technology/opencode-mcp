/**
 * Public surface of the platform module.
 *
 * Platform is the cross-cutting infrastructure every module consumes: the
 * SQLite shared state (schema, transactions, instance heartbeat), the MCP
 * result mappers and the tool-timeout clamp. Cross-module consumers import
 * from this facade instead of reaching into infrastructure/presentation, per
 * the module-boundary guardrail. The single instances — the SQLite handle and
 * the instance id — live in exactly one infrastructure module.
 */
export {
  DEFAULT_MAX_DELEGATION_DEPTH,
  getDelegationChain,
  getDelegationDepth,
  getMaxDelegationDepth,
  getMaxToolTimeoutMs,
  isTerminalDelegationDepth,
} from "./infrastructure/config.js";
export {
  getDb,
  getInstanceId,
  getRawDb,
  isInstanceAlive,
  markInstanceStopped,
  resolveAdapterVersion,
  startInstanceHeartbeat,
  withImmediateTx,
} from "./infrastructure/persistence/sqlite/index.js";
export * from "./infrastructure/persistence/sqlite/schema.js";
export * as schema from "./infrastructure/persistence/sqlite/schema.js";
export { jsonError, jsonResult } from "./presentation/mcp/mcp-result.js";
