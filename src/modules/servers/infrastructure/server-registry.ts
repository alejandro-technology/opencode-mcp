import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import {
  getDb,
  getInstanceId,
  resolveAdapterVersion,
  withImmediateTx,
} from "../../shared/db/index.js";
import { servers as serversTable, taskRuns, tasks as tasksTable } from "../../shared/db/schema.js";
import type {
  RunRecordLite,
  ServerInstance,
  ServerRecord,
  TaskRecordLite,
} from "../domain/server.js";

export type OpencodeServerInstance = ServerInstance;

const servers = new Map<string, ServerInstance>();

export function registerServer(instance: ServerInstance) {
  servers.set(instance.serverId, instance);
  try {
    withImmediateTx(() => {
      getDb()
        .insert(serversTable)
        .values({
          serverId: instance.serverId,
          ownerInstanceId: getInstanceId(),
          baseUrl: instance.baseUrl,
          directory: instance.directory ?? "",
          permissionPolicy: instance.permissionPolicy ?? "read-only",
          startedAt: Date.now(),
          stoppedAt: null,
        })
        .onConflictDoUpdate({
          target: serversTable.serverId,
          set: {
            ownerInstanceId: getInstanceId(),
            baseUrl: instance.baseUrl,
            directory: instance.directory ?? "",
            permissionPolicy: instance.permissionPolicy ?? "read-only",
            stoppedAt: null,
          },
        })
        .run();
    });
  } catch {
    // Persisting server metadata must never break registration.
  }
}

export function getServer(serverId: string): ServerInstance | undefined {
  return servers.get(serverId);
}

export function removeServer(serverId: string) {
  servers.delete(serverId);
  try {
    withImmediateTx(() => {
      getDb()
        .update(serversTable)
        .set({ stoppedAt: Date.now() })
        .where(and(eq(serversTable.serverId, serverId), isNull(serversTable.stoppedAt)))
        .run();
    });
  } catch {
    // Persisting server metadata must never break removal.
  }
}

export function killAllServers() {
  const ids = [...servers.keys()];
  for (const instance of servers.values()) {
    instance.close();
  }
  servers.clear();
  for (const id of ids) {
    try {
      withImmediateTx(() => {
        getDb()
          .update(serversTable)
          .set({ stoppedAt: Date.now() })
          .where(and(eq(serversTable.serverId, id), isNull(serversTable.stoppedAt)))
          .run();
      });
    } catch {
      // Persisting server metadata must never break shutdown.
    }
  }
}

/** Durable server rows, oldest first (drives the listing use case). */
export function listServerRecords(): ServerRecord[] {
  return getDb().select().from(serversTable).orderBy(asc(serversTable.startedAt)).all();
}

/** Durable task rows (the listing use case aggregates them per server). */
export function listTaskRecords(): TaskRecordLite[] {
  return getDb().select().from(tasksTable).all();
}

/** Run rows for the given ids; an empty id list skips the query. */
export function listRunRecords(runIds: string[]): RunRecordLite[] {
  if (runIds.length === 0) return [];
  return getDb().select().from(taskRuns).where(inArray(taskRuns.runId, runIds)).all();
}

/** Owner instance id of this MCP process. */
export function currentInstanceId(): string {
  return getInstanceId();
}

/** Adapter version (package version plus build id) reported by listings. */
export function currentAdapterVersion(): string {
  return resolveAdapterVersion();
}
