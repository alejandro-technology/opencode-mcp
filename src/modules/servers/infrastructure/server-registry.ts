import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm";
import {
  getDb,
  getInstanceId,
  resolveAdapterVersion,
  servers as serversTable,
  taskRuns,
  tasks as tasksTable,
  withImmediateTx,
} from "../../platform/index.js";
import type {
  ServerActiveTaskAggregate,
  ServerInstance,
  ServerRecord,
  ServerTaskAggregate,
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

/** Durable server rows selected for listing, with SQL counts. */
export function listServerRecords(input: { limit: number; since?: number; until?: number }): {
  rows: ServerRecord[];
  totalCount: number;
  activeCount: number;
  stoppedCandidateCount: number;
} {
  const db = getDb();
  const stoppedFilters = [isNotNull(serversTable.stoppedAt)];
  if (input.since !== undefined) stoppedFilters.push(gte(serversTable.startedAt, input.since));
  if (input.until !== undefined) stoppedFilters.push(lt(serversTable.startedAt, input.until));
  const activeRows = db
    .select()
    .from(serversTable)
    .where(isNull(serversTable.stoppedAt))
    .orderBy(asc(serversTable.startedAt))
    .all();
  const [{ count: totalCount }] = db
    .select({ count: sql<number>`count(*)` })
    .from(serversTable)
    .all();
  const [{ count: activeCount }] = db
    .select({ count: sql<number>`count(*)` })
    .from(serversTable)
    .where(isNull(serversTable.stoppedAt))
    .all();
  const [{ count: stoppedCandidateCount }] = db
    .select({ count: sql<number>`count(*)` })
    .from(serversTable)
    .where(and(...stoppedFilters))
    .all();
  const remaining = Math.max(0, input.limit - activeRows.length);
  const stoppedRows =
    remaining === 0
      ? []
      : db
          .select()
          .from(serversTable)
          .where(and(...stoppedFilters))
          .orderBy(desc(serversTable.startedAt))
          .limit(remaining)
          .all();
  return {
    rows: [...activeRows, ...stoppedRows].sort((a, b) => a.startedAt - b.startedAt),
    totalCount,
    activeCount,
    stoppedCandidateCount,
  };
}

export function listActiveServerRecords(): ServerRecord[] {
  return getDb()
    .select()
    .from(serversTable)
    .where(isNull(serversTable.stoppedAt))
    .orderBy(asc(serversTable.startedAt))
    .all();
}

/** SQL task/session aggregates for the selected server page. */
export function listTaskAggregates(serverIds: string[]): ServerTaskAggregate[] {
  if (serverIds.length === 0) return [];
  return getDb()
    .select({
      serverId: tasksTable.serverId,
      tasksTotal: sql<number>`count(*)`,
      sessionsTotal: sql<number>`count(distinct ${tasksTable.sessionId})`,
    })
    .from(tasksTable)
    .where(inArray(tasksTable.serverId, serverIds))
    .groupBy(tasksTable.serverId)
    .all();
}

/** SQL active-task aggregates for the selected server page. */
export function listActiveTaskAggregates(serverIds: string[]): ServerActiveTaskAggregate[] {
  if (serverIds.length === 0) return [];
  return getDb()
    .select({ serverId: tasksTable.serverId, tasksActive: sql<number>`count(*)` })
    .from(tasksTable)
    .innerJoin(taskRuns, eq(taskRuns.runId, tasksTable.currentRunId))
    .where(
      and(
        isNull(tasksTable.cancelledAt),
        isNull(taskRuns.finalizedAt),
        isNull(taskRuns.cancelledAt),
        inArray(tasksTable.serverId, serverIds),
      ),
    )
    .groupBy(tasksTable.serverId)
    .all();
}

/** Owner instance id of this MCP process. */
export function currentInstanceId(): string {
  return getInstanceId();
}

/** Adapter version (package version plus build id) reported by listings. */
export function currentAdapterVersion(): string {
  return resolveAdapterVersion();
}
