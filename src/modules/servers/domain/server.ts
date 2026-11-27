/**
 * Pure contracts of the servers module: the tracked server handle, the launch
 * request/result shapes and the durable listing rows. No Node built-ins, SDK,
 * DB or MCP types here; infrastructure adapters and the application use cases
 * consume these contracts.
 */
import type { ExternalDirectoryPolicy } from "./permissions.js";

/** A launched OpenCode child process handle. */
export interface LaunchedServer {
  url: string;
  close: () => void;
}

/** A live server tracked by this process. */
export interface ServerInstance {
  serverId: string;
  baseUrl: string;
  close: () => void;
  /** Canonical directory inherited by the OpenCode server process. */
  directory?: string;
  permissionPolicy?: ExternalDirectoryPolicy;
  permissionScopesEnabled?: boolean;
}

/** A still-open server row returned to a new start call. */
export interface ExistingActiveServer {
  base_url: string;
  port: number;
  directory: string;
}

export interface StartServerInput {
  port?: number;
  externalDirectory?: ExternalDirectoryPolicy;
}

export type StartServerOutcome =
  | {
      status: "started";
      serverId: string;
      baseUrl: string;
      directory: string;
      policy: ExternalDirectoryPolicy;
      existingActiveServers: ExistingActiveServer[];
    }
  | { status: "error"; message: string };

export type StopServerOutcome =
  | { status: "not_found" }
  | { status: "cleanup_pending" }
  | { status: "stopped" };

/** A durable server row as the listing use case consumes it. */
export interface ServerRecord {
  serverId: string;
  ownerInstanceId: string;
  baseUrl: string;
  directory: string;
  permissionPolicy: string;
  startedAt: number;
  stoppedAt: number | null;
}

export interface ListServersInput {
  limit?: number;
  since?: string;
  until?: string;
}

export interface ServerTaskAggregate {
  serverId: string;
  tasksTotal: number;
  sessionsTotal: number;
}

export interface ServerActiveTaskAggregate {
  serverId: string;
  tasksActive: number;
}

export interface ListedServer {
  server_id: string;
  base_url: string;
  baseUrl: string;
  port: number;
  directory: string;
  permission_policy: string;
  owner_instance_id: string;
  owned_by_this_process: boolean;
  stopped: boolean;
  started_at: number;
  stopped_at: number | null;
  tasks_total: number;
  sessions_total: number;
  tasks_active: number;
  alive: boolean;
  reason?: string;
}

export interface ListServersPayload {
  servers: ListedServer[];
  active_count: number;
  total_count: number;
  returned_count: number;
  truncated: boolean;
  adapter_version: string;
}

export type ListServersOutcome = ListServersPayload | { status: "error"; message: string };
