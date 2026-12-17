/**
 * Use case: start a headless OpenCode server.
 *
 * Resolves the canonical root, the external-directory policy, the launch
 * configuration and the port, then registers the live handle. Every concrete
 * dependency (fs, SDK launcher, DB-backed registry, permission scopes, id
 * generation) arrives through a port so this layer stays framework-free.
 */
import type { ExternalDirectoryPolicy } from "../domain/permissions.js";
import type {
  ExistingActiveServer,
  LaunchedServer,
  ServerInstance,
  StartServerInput,
  StartServerOutcome,
} from "../domain/server.js";

/** Port: the server launch configuration, built by the policy adapter. */
export interface ServerPolicyPort<TConfig> {
  resolve: () => ExternalDirectoryPolicy;
  buildConfig: (policy: ExternalDirectoryPolicy, options: { rootDirectory?: string }) => TConfig;
}

/** Port: spawns a server and walks ports when one is taken. */
export interface ServerLauncherPort<TConfig> {
  start: (request: { serverId: string; port?: number; config: TConfig }) => Promise<LaunchedServer>;
}

/** Port: live server registry plus its durable "still active" query. */
export interface ServerRegistryPort {
  register: (instance: ServerInstance) => void;
  listActive: () => ExistingActiveServer[];
}

/** Port: permission scopes that must stop with their server. */
export interface ServerScopesPort {
  stopForServer: (serverId: string) => void;
}

export interface StartServerPorts<TConfig> {
  resolveRoot: () => Promise<string>;
  policy: ServerPolicyPort<TConfig>;
  launcher: ServerLauncherPort<TConfig>;
  registry: ServerRegistryPort;
  scopes: ServerScopesPort;
  newId: () => string;
}

export async function startServer<TConfig>(
  ports: StartServerPorts<TConfig>,
  input: StartServerInput,
): Promise<StartServerOutcome> {
  try {
    const policy = input.externalDirectory ?? ports.policy.resolve();

    // The server inherits this process' cwd, so its project worktree is the
    // directory the MCP host was launched in — no cwd argument needed.
    const directory = await ports.resolveRoot();
    // Generate the id before launch so the launcher can append it to the
    // delegation chain inherited by child MCP processes.
    const serverId = ports.newId();
    const launched = await ports.launcher.start({
      serverId,
      port: input.port,
      config: ports.policy.buildConfig(policy, { rootDirectory: directory }),
    });

    const existingActiveServers = ports.registry.listActive();

    ports.registry.register({
      serverId,
      baseUrl: launched.url,
      directory,
      permissionPolicy: policy,
      permissionScopesEnabled: true,
      close: () => {
        ports.scopes.stopForServer(serverId);
        launched.close();
      },
    });

    return {
      status: "started",
      serverId,
      baseUrl: launched.url,
      directory,
      policy,
      existingActiveServers,
    };
  } catch (error) {
    return {
      status: "error",
      message: error instanceof Error ? error.message : String(error),
    };
  }
}
