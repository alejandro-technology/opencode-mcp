/**
 * Use case: stop a tracked server.
 *
 * Drains its run observers first; only a confirmed drain may close the server
 * and retire its registry row. The observer dependency is injected so the
 * legacy run-observer never becomes an import of the servers module.
 */
import type { ServerInstance, StopServerOutcome } from "../domain/server.js";

export interface StopServerPorts {
  registry: {
    get: (serverId: string) => ServerInstance | undefined;
    remove: (serverId: string) => void;
  };
  observers: {
    stopServer: (serverId: string) => Promise<boolean>;
  };
}

export async function stopServer(
  ports: StopServerPorts,
  serverId: string,
): Promise<StopServerOutcome> {
  const instance = ports.registry.get(serverId);
  if (!instance) return { status: "not_found" };

  const checksDrained = await ports.observers.stopServer(serverId);
  if (!checksDrained) return { status: "cleanup_pending" };

  instance.close();
  ports.registry.remove(serverId);
  return { status: "stopped" };
}
