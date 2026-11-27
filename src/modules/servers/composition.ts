/**
 * Composition root of the servers module.
 *
 * The only place where application use cases are wired to concrete
 * infrastructure. It imports no other module's internals: StopServer's
 * run-observer dependency is injected by its caller (the tool registry
 * wiring) because a servers->tasks import would close a module cycle.
 */
import { randomUUID } from "node:crypto";
import type { Config } from "@opencode-ai/sdk";
import {
  type ListAgentsPorts,
  listAgents as listAgentsUseCase,
} from "./application/list-agents.js";
import {
  type ListServersPorts,
  listServers as listServersUseCase,
} from "./application/list-servers.js";
import {
  type StartServerPorts,
  startServer as startServerUseCase,
} from "./application/start-server.js";
import {
  type StopServerPorts,
  stopServer as stopServerUseCase,
} from "./application/stop-server.js";
import type {
  ExistingActiveServer,
  ListAgentsInput,
  ListAgentsOutcome,
  ListServersInput,
  ListServersOutcome,
  StartServerInput,
  StartServerOutcome,
  StopServerOutcome,
} from "./domain/index.js";
import { createAgentsClient } from "./infrastructure/agents-client.js";
import {
  resolveProjectDirectory,
  resolveRootDirectory,
} from "./infrastructure/directory-resolver.js";
import { stopPermissionScopesForServer } from "./infrastructure/permission-scopes.js";
import { buildServerConfig, getExternalDirectoryPolicy } from "./infrastructure/permissions.js";
import { launchOnFreePort } from "./infrastructure/sdk-launcher.js";
import { probeServer } from "./infrastructure/server-liveness.js";
import {
  getServer,
  listActiveServerRecords,
  registerServer,
  removeServer,
} from "./infrastructure/server-registry.js";
import { serverRepository } from "./infrastructure/server-repository.js";
import { usageAdapter } from "./infrastructure/usage-adapter.js";

function listActiveServers(): ExistingActiveServer[] {
  return listActiveServerRecords().map((row) => ({
    base_url: row.baseUrl,
    port: Number(new URL(row.baseUrl).port),
    directory: row.directory,
  }));
}

const startServerPorts: StartServerPorts<Config> = {
  resolveRoot: resolveRootDirectory,
  policy: { resolve: getExternalDirectoryPolicy, buildConfig: buildServerConfig },
  launcher: { start: launchOnFreePort },
  registry: {
    register: registerServer,
    listActive: listActiveServers,
  },
  scopes: { stopForServer: stopPermissionScopesForServer },
  newId: randomUUID,
};

const listServersPorts: ListServersPorts = {
  repository: serverRepository,
  liveness: { probe: probeServer },
};

const listAgentsPorts: ListAgentsPorts = {
  registry: { get: getServer },
  directories: { resolve: resolveProjectDirectory },
  clients: { create: createAgentsClient },
  usage: usageAdapter,
};

export function startServer(input: StartServerInput): Promise<StartServerOutcome> {
  return startServerUseCase(startServerPorts, input);
}

export function listServers(input?: ListServersInput): Promise<ListServersOutcome> {
  return listServersUseCase(listServersPorts, input);
}

export function listAgents(input: ListAgentsInput): Promise<ListAgentsOutcome> {
  return listAgentsUseCase(listAgentsPorts, input);
}

/**
 * Run the stop use case with the caller-provided observer drain.
 *
 * The tool registry wiring (`modules/tools/index.ts`) supplies
 * `stopServerObservers`; keeping it out of this file is what avoids the
 * servers/index → run-observer → opencode-client → servers/index cycle.
 */
export function stopTrackedServer(
  serverId: string,
  observers: StopServerPorts["observers"],
): Promise<StopServerOutcome> {
  return stopServerUseCase(
    { registry: { get: getServer, remove: removeServer }, observers },
    serverId,
  );
}
