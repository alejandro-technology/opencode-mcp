/**
 * Use case: list every known server (active and stopped) with liveness and
 * task/session aggregates. Reads come from a repository port; HTTP probing is
 * an infrastructure concern behind the liveness port.
 */
import type {
  ListedServer,
  ListServersInput,
  ListServersOutcome,
  ServerActiveTaskAggregate,
  ServerRecord,
  ServerTaskAggregate,
} from "../domain/server.js";

export interface ServerRepositoryPort {
  listServers: (input: { limit: number; since?: number; until?: number }) => {
    rows: ServerRecord[];
    totalCount: number;
    activeCount: number;
    stoppedCandidateCount: number;
  };
  listTaskAggregates: (serverIds: string[]) => ServerTaskAggregate[];
  listActiveTaskAggregates: (serverIds: string[]) => ServerActiveTaskAggregate[];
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

export async function listServers(
  ports: ListServersPorts,
  input: ListServersInput = {},
): Promise<ListServersOutcome> {
  const limit = input.limit ?? 20;
  const since = parseDate(input.since, "since");
  if (since.status === "error") return since;
  const until = parseDate(input.until, "until");
  if (until.status === "error") return until;

  const selected = ports.repository.listServers({ limit, since: since.value, until: until.value });
  const rows = selected.rows;
  const instanceId = ports.repository.instanceId();
  const serverIds = rows.map((row) => row.serverId);
  const aggregates = new Map<string, ServerAggregate>();
  for (const aggregate of ports.repository.listTaskAggregates(serverIds)) {
    aggregates.set(aggregate.serverId, {
      tasks_total: aggregate.tasksTotal,
      sessions_total: aggregate.sessionsTotal,
      tasks_active: 0,
    });
  }
  for (const aggregate of ports.repository.listActiveTaskAggregates(serverIds)) {
    const current = aggregates.get(aggregate.serverId) ?? {
      tasks_total: 0,
      sessions_total: 0,
      tasks_active: 0,
    };
    current.tasks_active = aggregate.tasksActive;
    aggregates.set(aggregate.serverId, current);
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

  return {
    servers: serverEntries.sort((a, b) => a.started_at - b.started_at),
    active_count: selected.activeCount,
    total_count: selected.totalCount,
    returned_count: serverEntries.length,
    truncated:
      selected.stoppedCandidateCount > serverEntries.filter((entry) => entry.stopped).length,
    adapter_version: ports.repository.adapterVersion(),
  };
}

function parseDate(
  value: string | undefined,
  name: "since" | "until",
): { status: "valid"; value?: number } | { status: "error"; message: string } {
  if (value === undefined) return { status: "valid" };
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return { status: "error", message: `Invalid ${name} date: ${value}` };
  return { status: "valid", value: parsed };
}
