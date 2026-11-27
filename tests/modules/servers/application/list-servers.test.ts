import { describe, expect, it, vi } from "vitest";
import {
  type ListServersPorts,
  listServers,
} from "../../../../src/modules/servers/application/list-servers.js";
import type { ServerRecord } from "../../../../src/modules/servers/domain/server.js";

function server(serverId: string, startedAt: number, stoppedAt: number | null): ServerRecord {
  return {
    serverId,
    ownerInstanceId: "owner",
    baseUrl: `http://127.0.0.1:${startedAt}`,
    directory: "/tmp/work",
    permissionPolicy: "read-only",
    startedAt,
    stoppedAt,
  };
}

function ports(rows: ServerRecord[], overrides: Partial<ListServersPorts["repository"]> = {}) {
  return {
    repository: {
      listServers: vi.fn(({ limit, since, until }) => {
        const stopped = rows.filter(
          (row) =>
            row.stoppedAt !== null &&
            (since === undefined || row.startedAt >= since) &&
            (until === undefined || row.startedAt < until),
        );
        const live = rows.filter((row) => row.stoppedAt === null);
        const selectedRows = [
          ...live,
          ...stopped
            .sort((a, b) => b.startedAt - a.startedAt)
            .slice(0, Math.max(0, limit - live.length)),
        ];
        return {
          rows: selectedRows,
          totalCount: 10,
          activeCount: live.length,
          stoppedCandidateCount: stopped.length,
        };
      }),
      listTaskAggregates: vi.fn(() => [{ serverId: "active", tasksTotal: 3, sessionsTotal: 2 }]),
      listActiveTaskAggregates: vi.fn(() => [{ serverId: "active", tasksActive: 1 }]),
      instanceId: () => "owner",
      adapterVersion: () => "1.6.0+test",
      ...overrides,
    },
    liveness: { probe: vi.fn().mockResolvedValue({ alive: true as const }) },
  } satisfies ListServersPorts;
}

describe("listServers use case", () => {
  it("selects stopped servers through the repository and returns SQL aggregates in ASC order", async () => {
    const repository = ports([
      server("stopped-late", 300, 1),
      server("active", 200, null),
      server("stopped-early", 100, 1),
    ]).repository;

    const result = await listServers(
      { repository, liveness: { probe: vi.fn().mockResolvedValue({ alive: true as const }) } },
      { limit: 2, since: "1970-01-01T00:00:00.100Z", until: "1970-01-01T00:00:00.301Z" },
    );

    expect(repository.listServers).toHaveBeenCalledWith({
      limit: 2,
      since: 100,
      until: 301,
    });
    expect(repository.listTaskAggregates).toHaveBeenCalledWith(["active", "stopped-late"]);
    expect(repository.listActiveTaskAggregates).toHaveBeenCalledWith(["active", "stopped-late"]);
    expect(result).toMatchObject({
      returned_count: 2,
      truncated: true,
      servers: [{ server_id: "active" }, { server_id: "stopped-late" }],
    });
    expect((result as { servers: Array<{ tasks_total: number }> }).servers[0].tasks_total).toBe(3);
  });

  it("keeps all live servers even when they exceed the limit", async () => {
    const rows = [
      server("active-1", 1, null),
      server("active-2", 2, null),
      server("stopped", 3, 1),
    ];
    const result = await listServers(ports(rows), { limit: 1 });

    expect(result).toMatchObject({ returned_count: 2, truncated: true });
    expect(result).toHaveProperty("servers[0].server_id", "active-1");
    expect(result).toHaveProperty("servers[1].server_id", "active-2");
  });

  it("reports truncation and returned count for stopped candidates", async () => {
    const rows = [server("old", 1, 1), server("new", 2, 1), server("newest", 3, 1)];
    const result = await listServers(ports(rows), { limit: 2 });

    expect(result).toMatchObject({ returned_count: 2, truncated: true });
  });

  it("fills zero task totals when only an active aggregate exists", async () => {
    const result = await listServers(
      ports([server("active", 1, null)], {
        listTaskAggregates: vi.fn(() => []),
        listActiveTaskAggregates: vi.fn(() => [{ serverId: "active", tasksActive: 1 }]),
      }),
    );

    expect(result).toHaveProperty(
      "servers[0]",
      expect.objectContaining({
        tasks_total: 0,
        sessions_total: 0,
        tasks_active: 1,
      }),
    );
  });

  it.each([
    ["since", { since: "not-a-date" }],
    ["until", { until: "not-a-date" }],
  ] as const)("rejects an invalid %s date", async (name, input) => {
    const repository = ports([]).repository;
    const result = await listServers({ repository, liveness: { probe: vi.fn() } }, input);

    expect(result).toEqual({ status: "error", message: `Invalid ${name} date: not-a-date` });
    expect(repository.listServers).not.toHaveBeenCalled();
  });
});
