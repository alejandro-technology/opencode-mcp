/**
 * Use case: list every known server (active and stopped) with liveness and
 * task/session aggregates. Reads come from a repository port; HTTP probing is
 * an infrastructure concern behind the liveness port.
 */
import type {
  ListedServer,
  ListServersPayload,
  RunRecordLite,
  ServerRecord,
  TaskRecordLite,
} from "../domain/server.js";

export interface ServerRepositoryPort {
  listServers: () => ServerRecord[];
  listTasks: () => TaskRecordLite[];
  listRuns: (runIds: string[]) => RunRecordLite[];
  instanceId: () => string;
  adapterVersion: () => string;
}

export interface ServerLivenessPort {
  probe: (baseUrl: string) => Promise<{ alive: true } | { alive: false; reason: string }>;
}

export interface ListServersPorts {
  repository: ServerRepositoryPort;
  liveness: ServerLivenessPort;
}

interface ServerAggregate {
  tasks_total: number;
  sessions_total: number;
  tasks_active: number;
}

export async function listServers(ports: ListServersPorts): Promise<ListServersPayload> {
  const rows = ports.repository.listServers();
  const instanceId = ports.repository.instanceId();

  const allTaskRows = ports.repository.listTasks();
  const runIds = [
    ...new Set(
      allTaskRows.map((row) => row.currentRunId).filter((value): value is string => value !== null),
    ),
  ];
  const runRows = ports.repository.listRuns(runIds);
  const runById = new Map(runRows.map((row) => [row.runId, row]));

  const tasksByServer = new Map<string, TaskRecordLite[]>();
  for (const taskRow of allTaskRows) {
    const bucket = tasksByServer.get(taskRow.serverId);
    if (bucket) bucket.push(taskRow);
    else tasksByServer.set(taskRow.serverId, [taskRow]);
  }

  const aggregates = new Map<string, ServerAggregate>();
  for (const [serverId, taskRows] of tasksByServer) {
    const sessions = new Set(taskRows.map((row) => row.sessionId));
    let active = 0;
    for (const taskRow of taskRows) {
      if (taskRow.cancelledAt !== null) continue;
      if (taskRow.currentRunId === null) continue;
      const run = runById.get(taskRow.currentRunId);
      if (!run) continue;
      if (run.finalizedAt !== null) continue;
      if (run.cancelledAt !== null) continue;
      active += 1;
    }
    aggregates.set(serverId, {
      tasks_total: taskRows.length,
      sessions_total: sessions.size,
      tasks_active: active,
    });
  }

  const serverEntries = await Promise.all(
    rows.map(async (row) => {
      const aggregate = aggregates.get(row.serverId) ?? {
        tasks_total: 0,
        sessions_total: 0,
        tasks_active: 0,
      };
      const stopped = row.stoppedAt !== null;
      const port = Number(new URL(row.baseUrl).port);
      const base = {
        server_id: row.serverId,
        base_url: row.baseUrl,
        baseUrl: row.baseUrl,
        port,
        directory: row.directory,
        permission_policy: row.permissionPolicy,
        owner_instance_id: row.ownerInstanceId,
        owned_by_this_process: row.ownerInstanceId === instanceId,
        stopped,
        started_at: row.startedAt,
        stopped_at: row.stoppedAt,
        tasks_total: aggregate.tasks_total,
        sessions_total: aggregate.sessions_total,
        tasks_active: aggregate.tasks_active,
      };
      if (stopped) {
        return { ...base, alive: false, reason: "stopped" } satisfies ListedServer;
      }
      const probe = await ports.liveness.probe(row.baseUrl);
      if (probe.alive) return { ...base, alive: true } satisfies ListedServer;
      return { ...base, alive: false, reason: probe.reason } satisfies ListedServer;
    }),
  );

  const activeCount = rows.filter((row) => row.stoppedAt === null).length;

  return {
    servers: serverEntries,
    active_count: activeCount,
    total_count: rows.length,
    adapter_version: ports.repository.adapterVersion(),
  };
}
