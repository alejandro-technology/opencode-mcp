import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import Database from "better-sqlite3";
import { getTableConfig } from "drizzle-orm/sqlite-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  closeDb,
  getDb,
  getInstanceId,
  getRawDb,
  INSTANCE_HEARTBEAT_INTERVAL_MS,
  isInstanceAlive,
  markInstanceStopped,
  resetDbForTests,
  resolveAdapterVersion,
  resolveBuildId,
  resolveDbPath,
  resolvePackageVersion,
  startInstanceHeartbeat,
  updateInstanceHeartbeat,
  withImmediateTx,
} from "../../../../../../src/modules/platform/infrastructure/persistence/sqlite/index.js";
import * as schema from "../../../../../../src/modules/platform/infrastructure/persistence/sqlite/schema.js";

const EXPECTED_TABLES = [
  "mcp_instances",
  "servers",
  "workspaces",
  "tasks",
  "task_runs",
  "workspace_baselines",
  "usage_ledger",
  "quota_snapshots",
  "workspace_leases",
  "task_dispatch_leases",
];

const EXPECTED_INDEXES = [
  "idx_servers_started_at",
  "idx_tasks_server_id",
  "idx_task_runs_task_id",
  "idx_task_runs_finalized_at",
];

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const repoVersion = () =>
  (
    JSON.parse(
      readFileSync(new URL("../../../../../../package.json", import.meta.url), "utf8"),
    ) as {
      version: string;
    }
  ).version;

let root: string;
let dbPath: string;

function tableNames(): string[] {
  return (
    getRawDb()
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all() as Array<{ name: string }>
  ).map((row) => row.name);
}

function indexNames(): string[] {
  return (
    getRawDb()
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_autoindex_%' ORDER BY name",
      )
      .all() as Array<{ name: string }>
  ).map((row) => row.name);
}

function insertInstance(input: {
  instanceId: string;
  pid: number;
  startedAt?: number;
  heartbeatAt?: number;
  stoppedAt?: number | null;
}): void {
  const startedAt = input.startedAt ?? Date.now();
  getRawDb()
    .prepare(
      "INSERT INTO mcp_instances (instance_id, pid, process_started_at, heartbeat_at, stopped_at, version) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .run(
      input.instanceId,
      input.pid,
      startedAt,
      input.heartbeatAt ?? startedAt,
      input.stoppedAt ?? null,
      "test",
    );
}

function withoutGitDiscovery<T>(fn: () => T): T {
  const previous = process.env.GIT_CEILING_DIRECTORIES;
  process.env.GIT_CEILING_DIRECTORIES = root;
  try {
    return fn();
  } finally {
    if (previous === undefined) delete process.env.GIT_CEILING_DIRECTORIES;
    else process.env.GIT_CEILING_DIRECTORIES = previous;
  }
}

function withPath<T>(path: string, fn: () => T): T {
  const previous = process.env.PATH;
  process.env.PATH = path;
  try {
    return fn();
  } finally {
    if (previous === undefined) delete process.env.PATH;
    else process.env.PATH = previous;
  }
}

function initGitRepo(dir: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ version: "1.0.0" }));
  execFileSync("git", ["init", "-q", dir]);
  execFileSync("git", ["-C", dir, "add", "package.json"]);
  execFileSync("git", [
    "-C",
    dir,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.com",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-q",
    "-m",
    "init",
  ]);
}

beforeEach(() => {
  resetDbForTests();
  root = mkdtempSync(join(tmpdir(), "opencode-mcp-db-"));
  dbPath = join(root, "state", "history.sqlite");
  process.env.OPENCODE_MCP_HISTORY_DB = dbPath;
});

afterEach(() => {
  resetDbForTests();
  delete process.env.OPENCODE_MCP_HISTORY_DB;
  delete process.env.XDG_STATE_HOME;
  rmSync(root, { recursive: true, force: true });
});

describe("resolveDbPath", () => {
  it("prefers OPENCODE_MCP_HISTORY_DB", () => {
    process.env.OPENCODE_MCP_HISTORY_DB = ":memory:";
    expect(resolveDbPath()).toBe(":memory:");
  });

  it("falls through when the override is blank", () => {
    process.env.OPENCODE_MCP_HISTORY_DB = "   ";
    process.env.XDG_STATE_HOME = "/tmp/xdg-state";
    expect(resolveDbPath()).toBe(join("/tmp/xdg-state", "opencode-mcp", "history.sqlite"));
  });

  it("uses XDG_STATE_HOME when set", () => {
    delete process.env.OPENCODE_MCP_HISTORY_DB;
    process.env.XDG_STATE_HOME = "/tmp/xdg-state";
    expect(resolveDbPath()).toBe(join("/tmp/xdg-state", "opencode-mcp", "history.sqlite"));
  });

  it("falls back to ~/.local/state when XDG_STATE_HOME is blank", () => {
    delete process.env.OPENCODE_MCP_HISTORY_DB;
    process.env.XDG_STATE_HOME = "  ";
    expect(resolveDbPath()).toBe(
      join(homedir(), ".local", "state", "opencode-mcp", "history.sqlite"),
    );
  });
});

describe("bootstrap", () => {
  it("opens an in-memory database with all tables, pragmas, and the process row", () => {
    process.env.OPENCODE_MCP_HISTORY_DB = ":memory:";
    const raw = getRawDb();

    expect(tableNames()).toEqual([...EXPECTED_TABLES].sort());
    expect(indexNames()).toEqual(
      expect.arrayContaining([
        "usage_ledger_captured_at_idx",
        "workspace_leases_workspace_root_idx",
        ...EXPECTED_INDEXES,
      ]),
    );
    expect(raw.pragma("foreign_keys", { simple: true })).toBe(1);
    expect(raw.pragma("busy_timeout", { simple: true })).toBe(5_000);

    const rows = getDb().select().from(schema.mcpInstances).all();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      instanceId: getInstanceId(),
      pid: process.pid,
      stoppedAt: null,
    });
    expect(rows[0].version.startsWith(`${repoVersion()}+`)).toBe(true);
    expect(rows[0].version.slice(`${repoVersion()}+`.length).length).toBeGreaterThan(0);
  });

  it("creates the parent directory with private permissions for file databases", () => {
    getRawDb();
    expect(existsSync(dbPath)).toBe(true);
    const mode = statSync(dirname(dbPath)).mode & 0o777;
    expect(mode & 0o077).toBe(0);
  });

  it("applies WAL journaling for file databases", () => {
    expect(getRawDb().pragma("journal_mode", { simple: true })).toBe("wal");
    expect(getRawDb().pragma("synchronous", { simple: true })).toBe(1);
  });

  it("applies column defaults and foreign key cascades", () => {
    const raw = getRawDb();
    raw
      .prepare(
        "INSERT INTO tasks (task_id, server_id, session_id, created_at, started_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run("task-1", "server-1", "session-1", 1, 1);
    raw
      .prepare(
        "INSERT INTO task_runs (run_id, task_id, message_id, started_at, dispatch_state) VALUES (?, ?, ?, ?, ?)",
      )
      .run("run-1", "task-1", "msg_1", 1, "accepted");

    const run = raw.prepare("SELECT * FROM task_runs WHERE run_id = ?").get("run-1") as {
      report_ready: number;
      finalization_started: number;
      observer_generation: number;
    };
    expect(run).toMatchObject({
      report_ready: 0,
      finalization_started: 0,
      observer_generation: 0,
    });

    raw.prepare("DELETE FROM tasks WHERE task_id = ?").run("task-1");
    expect(raw.prepare("SELECT COUNT(*) AS count FROM task_runs").get()).toEqual({ count: 0 });
  });

  it("keeps user_version at 3 across re-initialization", () => {
    getRawDb();
    expect(getRawDb().pragma("user_version", { simple: true })).toBe(3);
    closeDb();

    getRawDb();
    expect(getRawDb().pragma("user_version", { simple: true })).toBe(3);
    const count = getRawDb().prepare("SELECT COUNT(*) AS count FROM mcp_instances").get() as {
      count: number;
    };
    expect(count.count).toBe(2);
  });

  it("migrates a v1 database: reshapes quota_snapshots and bumps user_version", () => {
    resetDbForTests();
    mkdirSync(dirname(dbPath), { recursive: true });
    const legacy = new Database(dbPath);
    legacy.exec(
      [
        "BEGIN IMMEDIATE;",
        "CREATE TABLE quota_snapshots (id TEXT PRIMARY KEY NOT NULL, source TEXT NOT NULL, fetched_at TEXT NOT NULL, spend_budget TEXT NOT NULL, models TEXT NOT NULL);",
        "INSERT INTO quota_snapshots (id, source, fetched_at, spend_budget, models) VALUES ('opencode-go', 'https://example.test', '2026-01-01T00:00:00.000Z', '{}', '[]');",
        "PRAGMA user_version = 1;",
        "COMMIT;",
      ].join("\n"),
    );
    legacy.close();

    const raw = getRawDb();
    expect(raw.pragma("user_version", { simple: true })).toBe(3);
    expect(indexNames()).toEqual(expect.arrayContaining(EXPECTED_INDEXES));
    const columns = (
      raw.prepare("PRAGMA table_info(quota_snapshots)").all() as Array<{ name: string }>
    ).map((column) => column.name);
    expect(columns).toEqual([
      "id",
      "source",
      "fetched_at",
      "plan",
      "allowance",
      "allowance_reason",
      "models",
    ]);
    // The dropped rows were only a refetchable cache, so emptiness is expected.
    expect(getRawDb().prepare("SELECT COUNT(*) AS count FROM quota_snapshots").get()).toEqual({
      count: 0,
    });
  });
});

describe("index migration (v2 -> v3)", () => {
  const LEGACY_V2_DDL = [
    "CREATE TABLE servers (server_id TEXT PRIMARY KEY NOT NULL, owner_instance_id TEXT NOT NULL, base_url TEXT NOT NULL, directory TEXT NOT NULL, permission_policy TEXT NOT NULL, started_at INTEGER NOT NULL, stopped_at INTEGER);",
    "CREATE TABLE tasks (task_id TEXT PRIMARY KEY NOT NULL, server_id TEXT NOT NULL, session_id TEXT NOT NULL, directory TEXT, workspace_id TEXT, workspace_metadata TEXT, current_run_id TEXT, created_at INTEGER NOT NULL, started_at INTEGER NOT NULL, cancelled_at INTEGER);",
    "CREATE TABLE task_runs (run_id TEXT PRIMARY KEY NOT NULL, task_id TEXT NOT NULL REFERENCES tasks(task_id) ON DELETE CASCADE, message_id TEXT NOT NULL UNIQUE, agent_name TEXT, requested_provider_id TEXT, requested_model_id TEXT, started_at INTEGER NOT NULL, cancelled_at INTEGER, finalized_at INTEGER, dispatch_state TEXT NOT NULL, dispatch_error TEXT, execution_state TEXT, report_ready INTEGER NOT NULL DEFAULT 0, finalization_started INTEGER NOT NULL DEFAULT 0, finalization_error TEXT, baseline_root TEXT, baseline_error TEXT, expected_changes TEXT, checks TEXT, report TEXT, usage TEXT, result TEXT, observer_instance_id TEXT, observer_generation INTEGER NOT NULL DEFAULT 0);",
    "CREATE TABLE quota_snapshots (id TEXT PRIMARY KEY NOT NULL, source TEXT NOT NULL, fetched_at TEXT NOT NULL, plan TEXT, allowance TEXT, allowance_reason TEXT, models TEXT NOT NULL);",
    "INSERT INTO servers (server_id, owner_instance_id, base_url, directory, permission_policy, started_at) VALUES ('server-1', 'inst-1', 'http://localhost:4096', '/tmp/project', 'read-only', 42);",
    "INSERT INTO tasks (task_id, server_id, session_id, created_at, started_at) VALUES ('task-1', 'server-1', 'session-1', 1, 1);",
    "INSERT INTO task_runs (run_id, task_id, message_id, started_at, finalized_at, dispatch_state) VALUES ('run-1', 'task-1', 'msg_1', 1, 9, 'accepted');",
    "INSERT INTO quota_snapshots (id, source, fetched_at, plan, allowance, allowance_reason, models) VALUES ('opencode-go', 'https://example.test', '2026-01-01T00:00:00.000Z', 'go-plus', '{}', NULL, '[]');",
  ].join("\n");

  function seedLegacyV2Database(): void {
    resetDbForTests();
    mkdirSync(dirname(dbPath), { recursive: true });
    const legacy = new Database(dbPath);
    legacy.exec(
      ["BEGIN IMMEDIATE;", LEGACY_V2_DDL, "PRAGMA user_version = 2;", "COMMIT;"].join("\n"),
    );
    legacy.close();
  }

  it("upgrades a v2 database in place: creates the indexes and keeps every row", () => {
    seedLegacyV2Database();

    const raw = getRawDb();
    expect(raw.pragma("user_version", { simple: true })).toBe(3);
    expect(indexNames()).toEqual(expect.arrayContaining(EXPECTED_INDEXES));

    expect(raw.prepare("SELECT base_url FROM servers WHERE server_id = ?").get("server-1")).toEqual(
      {
        base_url: "http://localhost:4096",
      },
    );
    expect(raw.prepare("SELECT COUNT(*) AS count FROM tasks").get()).toEqual({ count: 1 });
    expect(raw.prepare("SELECT COUNT(*) AS count FROM task_runs").get()).toEqual({ count: 1 });
    expect(raw.prepare("SELECT plan FROM quota_snapshots WHERE id = ?").get("opencode-go")).toEqual(
      { plan: "go-plus" },
    );
  });

  it("is idempotent when the migration runs again over an indexed database", () => {
    seedLegacyV2Database();
    expect(getRawDb().pragma("user_version", { simple: true })).toBe(3);

    getRawDb().pragma("user_version = 2");
    resetDbForTests();

    const raw = getRawDb();
    expect(raw.pragma("user_version", { simple: true })).toBe(3);
    for (const name of EXPECTED_INDEXES) {
      const count = raw
        .prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'index' AND name = ?")
        .get(name) as { count: number };
      expect(count.count).toBe(1);
    }
    expect(raw.prepare("SELECT COUNT(*) AS count FROM servers").get()).toEqual({ count: 1 });
  });
});

describe("schema foreign keys", () => {
  it("resolves cascade references to their foreign tables", () => {
    const runForeignKey = getTableConfig(schema.taskRuns).foreignKeys[0];
    const runReference = runForeignKey.reference();
    expect(runReference.foreignTable).toBe(schema.tasks);
    expect(runReference.columns.map((column) => column.name)).toEqual(["task_id"]);
    expect(runForeignKey.onDelete).toBe("cascade");

    const baselineForeignKey = getTableConfig(schema.workspaceBaselines).foreignKeys[0];
    const baselineReference = baselineForeignKey.reference();
    expect(baselineReference.foreignTable).toBe(schema.taskRuns);
    expect(baselineReference.columns.map((column) => column.name)).toEqual(["run_id"]);
    expect(baselineForeignKey.onDelete).toBe("cascade");
  });
});

describe("persistence", () => {
  it("persists rows across close and re-open", () => {
    getRawDb()
      .prepare(
        "INSERT INTO servers (server_id, owner_instance_id, base_url, directory, permission_policy, started_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run("server-1", getInstanceId(), "http://localhost:4096", "/tmp/project", "read-only", 42);

    closeDb();
    expect(
      getRawDb().prepare("SELECT base_url FROM servers WHERE server_id = ?").get("server-1"),
    ).toEqual({ base_url: "http://localhost:4096" });
  });
});

describe("withImmediateTx", () => {
  it("commits when the callback succeeds", () => {
    getRawDb();
    withImmediateTx(() => {
      getRawDb()
        .prepare(
          "INSERT INTO quota_snapshots (id, source, fetched_at, plan, allowance, allowance_reason, models) VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          "opencode-go",
          "https://example.test",
          "2026-01-01T00:00:00.000Z",
          "go-plus",
          "{}",
          null,
          "[]",
        );
    });
    expect(getRawDb().prepare("SELECT COUNT(*) AS count FROM quota_snapshots").get()).toEqual({
      count: 1,
    });
  });

  it("rolls back and rethrows when the callback throws", () => {
    getRawDb();
    expect(() =>
      withImmediateTx(() => {
        getRawDb()
          .prepare(
            "INSERT INTO quota_snapshots (id, source, fetched_at, plan, allowance, allowance_reason, models) VALUES (?, ?, ?, ?, ?, ?, ?)",
          )
          .run(
            "opencode-go",
            "https://example.test",
            "2026-01-01T00:00:00.000Z",
            "go-plus",
            "{}",
            null,
            "[]",
          );
        throw new Error("boom");
      }),
    ).toThrow("boom");
    expect(getRawDb().prepare("SELECT COUNT(*) AS count FROM quota_snapshots").get()).toEqual({
      count: 0,
    });
  });
});

describe("instance lifecycle", () => {
  it("returns a stable instance id", () => {
    const first = getInstanceId();
    expect(first).toMatch(UUID_PATTERN);
    expect(getInstanceId()).toBe(first);
  });

  it("writes stopped_at on closeDb", () => {
    const instanceId = getInstanceId();
    closeDb();

    const row = getRawDb()
      .prepare("SELECT stopped_at FROM mcp_instances WHERE instance_id = ?")
      .get(instanceId) as { stopped_at: number | null };
    expect(typeof row.stopped_at).toBe("number");
  });

  it("treats closeDb as a no-op when no database is open", () => {
    resetDbForTests();
    expect(() => closeDb()).not.toThrow();
  });

  it("resetDbForTests allows re-initialization without writing stopped_at", () => {
    const first = getInstanceId();
    resetDbForTests();

    expect(getInstanceId()).not.toBe(first);
    const row = getRawDb()
      .prepare("SELECT stopped_at FROM mcp_instances WHERE instance_id = ?")
      .get(first) as { stopped_at: number | null };
    expect(row.stopped_at).toBeNull();
  });

  it("treats resetDbForTests as a no-op when no database is open", () => {
    resetDbForTests();
    expect(() => resetDbForTests()).not.toThrow();
  });

  it("updates the heartbeat when open and is a no-op when closed", () => {
    resetDbForTests();
    expect(() => updateInstanceHeartbeat()).not.toThrow();

    const instanceId = getInstanceId();
    getRawDb()
      .prepare("UPDATE mcp_instances SET heartbeat_at = 1 WHERE instance_id = ?")
      .run(instanceId);
    updateInstanceHeartbeat();

    const row = getRawDb()
      .prepare("SELECT heartbeat_at FROM mcp_instances WHERE instance_id = ?")
      .get(instanceId) as { heartbeat_at: number };
    expect(row.heartbeat_at).toBeGreaterThan(1);
  });

  it("stamps stopped_at without closing the database", () => {
    const instanceId = getInstanceId();
    markInstanceStopped();

    const row = getRawDb()
      .prepare("SELECT stopped_at FROM mcp_instances WHERE instance_id = ?")
      .get(instanceId) as { stopped_at: number | null };
    expect(typeof row.stopped_at).toBe("number");
  });

  it("treats markInstanceStopped as a no-op when no database is open", () => {
    resetDbForTests();
    expect(() => markInstanceStopped()).not.toThrow();
  });
});

describe("startInstanceHeartbeat", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("advances heartbeat_at on each tick and stops after the returned handle", () => {
    vi.useFakeTimers();
    const instanceId = getInstanceId();
    const readHeartbeat = () =>
      (
        getRawDb()
          .prepare("SELECT heartbeat_at FROM mcp_instances WHERE instance_id = ?")
          .get(instanceId) as { heartbeat_at: number }
      ).heartbeat_at;

    getRawDb()
      .prepare("UPDATE mcp_instances SET heartbeat_at = 1 WHERE instance_id = ?")
      .run(instanceId);
    const stop = startInstanceHeartbeat(INSTANCE_HEARTBEAT_INTERVAL_MS);
    expect(readHeartbeat()).toBe(1);

    vi.advanceTimersByTime(INSTANCE_HEARTBEAT_INTERVAL_MS);
    expect(readHeartbeat()).toBeGreaterThan(1);

    const advanced = readHeartbeat();
    stop();
    vi.advanceTimersByTime(INSTANCE_HEARTBEAT_INTERVAL_MS * 3);
    expect(readHeartbeat()).toBe(advanced);
  });

  it("registers the instance and unrefs the interval timer", () => {
    resetDbForTests();
    const unref = vi.fn();
    const timer = { unref } as unknown as NodeJS.Timeout;
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval").mockReturnValue(timer);
    const clearIntervalSpy = vi
      .spyOn(globalThis, "clearInterval")
      .mockImplementation(() => undefined);

    const stop = startInstanceHeartbeat(INSTANCE_HEARTBEAT_INTERVAL_MS);

    expect(setIntervalSpy).toHaveBeenCalledWith(
      expect.any(Function),
      INSTANCE_HEARTBEAT_INTERVAL_MS,
    );
    expect(unref).toHaveBeenCalledOnce();
    expect(getInstanceId()).toMatch(UUID_PATTERN);

    stop();
    expect(clearIntervalSpy).toHaveBeenCalledWith(timer);
    setIntervalSpy.mockRestore();
    clearIntervalSpy.mockRestore();
  });

  it("defaults to the exported interval", () => {
    resetDbForTests();
    const setIntervalSpy = vi
      .spyOn(globalThis, "setInterval")
      .mockImplementation(() => ({ unref: vi.fn() }) as unknown as NodeJS.Timeout);
    const clearIntervalSpy = vi
      .spyOn(globalThis, "clearInterval")
      .mockImplementation(() => undefined);

    const stop = startInstanceHeartbeat();

    expect(setIntervalSpy).toHaveBeenCalledWith(
      expect.any(Function),
      INSTANCE_HEARTBEAT_INTERVAL_MS,
    );
    stop();
    setIntervalSpy.mockRestore();
    clearIntervalSpy.mockRestore();
  });
});

describe("isInstanceAlive", () => {
  it("returns false for an unknown instance", () => {
    getRawDb();
    expect(isInstanceAlive("missing-instance")).toBe(false);
  });

  it("returns false for a stopped instance", () => {
    getRawDb();
    insertInstance({ instanceId: "stopped", pid: process.pid, stoppedAt: 123 });
    expect(isInstanceAlive("stopped")).toBe(false);
  });

  it("returns true for a live process with a fresh heartbeat", () => {
    getRawDb();
    insertInstance({ instanceId: "live", pid: process.pid, heartbeatAt: Date.now() });
    expect(isInstanceAlive("live")).toBe(true);
  });

  it("returns false for a dead pid", () => {
    getRawDb();
    insertInstance({ instanceId: "dead", pid: 2_147_483_647, heartbeatAt: Date.now() });
    expect(isInstanceAlive("dead")).toBe(false);
  });

  it("returns false for a reused pid with a stale heartbeat", () => {
    getRawDb();
    insertInstance({
      instanceId: "stale",
      pid: process.pid,
      heartbeatAt: Date.now() - 8 * 24 * 60 * 60 * 1000,
    });
    expect(isInstanceAlive("stale")).toBe(false);
  });
});

describe("resolvePackageVersion", () => {
  it("walks upward to the nearest package.json", () => {
    const pkgDir = join(root, "fixture");
    const nested = join(pkgDir, "nested", "deep");
    mkdirSync(nested, { recursive: true });
    writeFileSync(join(pkgDir, "package.json"), JSON.stringify({ version: "9.9.9" }));
    expect(resolvePackageVersion(nested)).toBe("9.9.9");
  });

  it("returns unknown when no package.json exists up to the root", () => {
    expect(resolvePackageVersion("/")).toBe("unknown");
  });

  it("skips malformed package.json files", () => {
    const dir = join(root, "malformed");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "package.json"), "{ not json");
    expect(resolvePackageVersion(dir)).toBe("unknown");
  });

  it("skips package.json files without a string version", () => {
    const dir = join(root, "no-version");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ version: 42 }));
    expect(resolvePackageVersion(dir)).toBe("unknown");
  });

  it("defaults to the module directory", () => {
    expect(resolvePackageVersion()).toBe(repoVersion());
  });
});

describe("resolveBuildId", () => {
  it("returns the short HEAD sha of a clean fixture repository", () => {
    const dir = join(root, "clean-repo");
    initGitRepo(dir);
    const sha = execFileSync("git", ["-C", dir, "rev-parse", "--short", "HEAD"], {
      encoding: "utf8",
    }).trim();

    expect(sha).toMatch(/^[0-9a-f]+$/);
    expect(resolveBuildId(dir)).toBe(sha);
  });

  it("appends .dirty when the fixture repository has untracked changes", () => {
    const dir = join(root, "dirty-repo");
    initGitRepo(dir);
    writeFileSync(join(dir, "untracked.txt"), "dirty");

    expect(resolveBuildId(dir)).toMatch(/^[0-9a-f]+\.dirty$/);
  });

  it("returns the plain sha when git status fails after a successful rev-parse", () => {
    const dir = join(root, "status-fails");
    const fakeBin = join(root, "status-fails-bin");
    mkdirSync(dir, { recursive: true });
    mkdirSync(fakeBin, { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ version: "9.9.9" }));
    const fakeGit = join(fakeBin, "git");
    writeFileSync(
      fakeGit,
      '#!/bin/sh\n[ "$3" = "rev-parse" ] && { echo abc1234; exit 0; }\nexit 1\n',
      { mode: 0o755 },
    );

    expect(withPath(fakeBin, () => resolveBuildId(dir))).toBe("abc1234");
  });

  it("returns nogit when no package.json exists up to the root", () => {
    expect(resolveBuildId("/")).toBe("nogit");
  });

  it("returns nogit for a package without a git repository", () => {
    const dir = join(root, "no-git");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ version: "9.9.9" }));

    expect(withoutGitDiscovery(() => resolveBuildId(dir))).toBe("nogit");
  });

  it("returns nogit when git cannot be spawned", () => {
    const dir = join(root, "no-git-binary");
    const emptyBin = join(root, "empty-bin");
    mkdirSync(dir, { recursive: true });
    mkdirSync(emptyBin, { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ version: "9.9.9" }));

    expect(withPath(emptyBin, () => resolveBuildId(dir))).toBe("nogit");
  });

  it("returns nogit when git prints an empty sha", () => {
    const dir = join(root, "empty-output");
    const fakeBin = join(root, "fake-bin");
    mkdirSync(dir, { recursive: true });
    mkdirSync(fakeBin, { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ version: "9.9.9" }));
    const fakeGit = join(fakeBin, "git");
    writeFileSync(fakeGit, "#!/bin/sh\nexit 0\n", { mode: 0o755 });

    expect(withPath(fakeBin, () => resolveBuildId(dir))).toBe("nogit");
  });

  it("caches the default build id", () => {
    const first = resolveBuildId();
    expect(first.length).toBeGreaterThan(0);
    expect(resolveBuildId()).toBe(first);
  });
});

describe("resolveAdapterVersion", () => {
  it("composes the package version with the build id", () => {
    const dir = join(root, "adapter-no-git");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ version: "9.9.9" }));

    expect(withoutGitDiscovery(() => resolveAdapterVersion(dir))).toBe("9.9.9+nogit");
  });

  it("returns unknown when no package.json exists up to the root", () => {
    expect(resolveAdapterVersion("/")).toBe("unknown");
  });

  it("caches the default adapter version", () => {
    const first = resolveAdapterVersion();
    expect(first.startsWith(`${repoVersion()}+`)).toBe(true);
    expect(resolveAdapterVersion()).toBe(first);
  });
});

describe("pruneStaleInstanceRows", () => {
  it("stamps stopped_at on frozen rows whose pid is dead", () => {
    getRawDb();
    const startedAt = Date.now();
    insertInstance({
      instanceId: "legacy-dead",
      pid: 2_147_483_647,
      startedAt,
      heartbeatAt: startedAt,
    });

    resetDbForTests();
    getRawDb();

    const row = getRawDb()
      .prepare("SELECT stopped_at FROM mcp_instances WHERE instance_id = ?")
      .get("legacy-dead") as { stopped_at: number | null };
    expect(typeof row.stopped_at).toBe("number");
  });

  it("leaves frozen rows alone while their pid is alive", () => {
    getRawDb();
    const startedAt = Date.now();
    insertInstance({
      instanceId: "legacy-alive",
      pid: process.pid,
      startedAt,
      heartbeatAt: startedAt,
    });

    resetDbForTests();
    getRawDb();

    const row = getRawDb()
      .prepare("SELECT stopped_at FROM mcp_instances WHERE instance_id = ?")
      .get("legacy-alive") as { stopped_at: number | null };
    expect(row.stopped_at).toBeNull();
  });

  it("ignores rows with an advanced heartbeat even when the pid is dead", () => {
    getRawDb();
    const startedAt = Date.now();
    insertInstance({
      instanceId: "legacy-advanced",
      pid: 2_147_483_647,
      startedAt,
      heartbeatAt: startedAt + 1,
    });

    resetDbForTests();
    getRawDb();

    const row = getRawDb()
      .prepare("SELECT stopped_at FROM mcp_instances WHERE instance_id = ?")
      .get("legacy-advanced") as { stopped_at: number | null };
    expect(row.stopped_at).toBeNull();
  });
});
