import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getInstanceId } from "../../../src/modules/platform/index.js";
import {
  getRawDb,
  resetDbForTests,
} from "../../../src/modules/platform/infrastructure/persistence/sqlite/index.js";
import { registerServer, removeServer } from "../../../src/modules/servers/index.js";
import {
  acquireManagedWorkspaceDispatch,
  associateManagedWorkspaceTask,
  cleanupWorkspace,
  createManagedWorkspace,
  hydrateWorkspaceRecord,
  managedWorkspaceTaskIds,
  registerManagedWorkspaceSession,
  releaseManagedWorkspaceCleanup,
  removeManagedWorkspace,
  reserveManagedWorkspaceCleanup,
  resetGitWorkspaceForTests,
  resetWorkspaceManagerForTests,
  sharedWorkspaceMetadata,
  workspaceMetadata,
} from "../../../src/modules/workspaces/index.js";
import { registerWorkspaceRecord } from "../../../src/modules/workspaces/infrastructure/workspace-registry.js";

const roots: string[] = [];

function workspaceID(metadata: { workspace_id?: string }): string {
  if (!metadata.workspace_id) throw new Error("managed workspace id was not returned");
  return metadata.workspace_id;
}

async function gitFixture() {
  const root = await mkdtemp(join(tmpdir(), "workspace-manager-test-"));
  roots.push(root);
  const repository = join(root, "repo");
  const source = join(repository, "packages", "app");
  await mkdir(source, { recursive: true });
  execFileSync("git", ["init", "-q", repository]);
  await writeFile(join(source, "tracked.txt"), "base\n");
  execFileSync("git", ["-C", repository, "add", "."]);
  execFileSync("git", [
    "-C",
    repository,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.test",
    "commit",
    "-qm",
    "fixture",
  ]);
  registerServer({
    serverId: root,
    baseUrl: "http://127.0.0.1:4096",
    directory: root,
    close: () => {},
  });
  return { root, source };
}

afterEach(async () => {
  for (const root of roots.splice(0)) {
    removeServer(root);
    await rm(root, { recursive: true, force: true });
  }
});

describe("managed workspace lifecycle", () => {
  it("tracks provisioned ownership, task sessions, dispatch leases, and removal state", async () => {
    const { root, source } = await gitFixture();
    const metadata = await createManagedWorkspace(root, source);
    const workspaceId = workspaceID(metadata);
    expect(metadata).toMatchObject({
      mode: "worktree",
      managed: true,
      state: "active",
      source_dirty: false,
    });
    expect(workspaceMetadata(workspaceId)).toEqual(metadata);
    removeServer(root);
    expect(registerManagedWorkspaceSession(workspaceId, "no-server-session")).toBe(false);
    registerServer({
      serverId: root,
      baseUrl: "http://127.0.0.1:4096",
      directory: root,
      close: () => {},
    });
    expect(registerManagedWorkspaceSession(workspaceId, "session-1")).toBe(true);
    expect(associateManagedWorkspaceTask(workspaceId, "task-1")).toBe(true);
    expect(managedWorkspaceTaskIds(workspaceId)).toEqual(["task-1"]);

    const release = acquireManagedWorkspaceDispatch(workspaceId);
    expect(release).toBeTypeOf("function");
    expect(reserveManagedWorkspaceCleanup(workspaceId)).toBeUndefined();
    release?.();
    release?.();

    const cleanup = reserveManagedWorkspaceCleanup(workspaceId);
    expect(cleanup?.taskIds).toEqual(["task-1"]);
    expect(acquireManagedWorkspaceDispatch(workspaceId)).toBeUndefined();
    releaseManagedWorkspaceCleanup(workspaceId);
    const retryDispatch = acquireManagedWorkspaceDispatch(workspaceId);
    expect(retryDispatch).toBeTypeOf("function");
    retryDispatch?.();
    const secondCleanup = reserveManagedWorkspaceCleanup(workspaceId);
    expect(secondCleanup).toBeDefined();
    await removeManagedWorkspace(workspaceId, false);
    expect(workspaceMetadata(workspaceId)?.state).toBe("removed");
    expect(managedWorkspaceTaskIds(workspaceId)).toEqual(["task-1"]);
    expect(reserveManagedWorkspaceCleanup(workspaceId)).toBeUndefined();
  });

  it("keeps shared metadata unmanaged and rejects foreign or removed workspace leases", async () => {
    const { root, source } = await gitFixture();
    expect(sharedWorkspaceMetadata(source)).toEqual({
      mode: "shared",
      source_directory: source,
      execution_directory: source,
      managed: false,
      state: "active",
    });
    expect(workspaceMetadata("foreign-workspace")).toBeUndefined();
    expect(managedWorkspaceTaskIds("foreign-workspace")).toEqual([]);
    expect(registerManagedWorkspaceSession("foreign-workspace", "foreign-session")).toBe(false);
    expect(associateManagedWorkspaceTask("foreign-workspace", "foreign-task")).toBe(false);
    const untracked = acquireManagedWorkspaceDispatch(undefined);
    expect(untracked).toBeTypeOf("function");
    untracked?.();
    expect(acquireManagedWorkspaceDispatch("foreign-workspace")).toBeUndefined();
    expect(reserveManagedWorkspaceCleanup("foreign-workspace")).toBeUndefined();
    await expect(removeManagedWorkspace("foreign-workspace", true)).rejects.toThrow(
      "workspace cleanup lease is not held",
    );

    const metadata = await createManagedWorkspace(root, source);
    const id = workspaceID(metadata);
    await expect(removeManagedWorkspace(id, true)).rejects.toThrow(
      "workspace cleanup lease is not held",
    );
    const cleanup = reserveManagedWorkspaceCleanup(id);
    expect(cleanup).toBeDefined();
    await removeManagedWorkspace(id, true);
    expect(acquireManagedWorkspaceDispatch(id)).toBeUndefined();
    releaseManagedWorkspaceCleanup(id);
    expect(reserveManagedWorkspaceCleanup(id)).toBeUndefined();
  });

  it("records dirty source state without copying it into the committed worktree", async () => {
    const { root, source } = await gitFixture();
    await writeFile(join(source, "tracked.txt"), "source-only\n");
    const metadata = await createManagedWorkspace(root, source);
    expect(metadata.source_dirty).toBe(true);
    expect(await readFile(join(metadata.execution_directory, "tracked.txt"), "utf8")).toBe(
      "base\n",
    );
    const id = workspaceID(metadata);
    const cleanup = reserveManagedWorkspaceCleanup(id);
    if (!cleanup) throw new Error("workspace cleanup reservation failed");
    await removeManagedWorkspace(id, true);
    expect(cleanup.handle.sourceDirectory).toBe(await realpath(source));
  });
});

describe("cross-restart workspace re-hydration", () => {
  it("re-hydrates metadata from SQLite after clearing maps", async () => {
    const { root, source } = await gitFixture();
    const dbFile = join(root, "history.sqlite");
    const previousDb = process.env.OPENCODE_MCP_HISTORY_DB;
    process.env.OPENCODE_MCP_HISTORY_DB = dbFile;
    resetDbForTests();
    const metadata = await createManagedWorkspace(root, source);
    const id = workspaceID(metadata);
    resetDbForTests();
    resetWorkspaceManagerForTests();
    process.env.OPENCODE_MCP_HISTORY_DB = dbFile;
    getRawDb();
    expect(workspaceMetadata(id)?.state).toBe("active");
    resetDbForTests();
    resetWorkspaceManagerForTests();
    if (previousDb === undefined) delete process.env.OPENCODE_MCP_HISTORY_DB;
    else process.env.OPENCODE_MCP_HISTORY_DB = previousDb;
  });

  it("re-hydrates and reserves cleanup after clearing maps", async () => {
    const { root, source } = await gitFixture();
    const dbFile = join(root, "history.sqlite");
    const previousDb = process.env.OPENCODE_MCP_HISTORY_DB;
    process.env.OPENCODE_MCP_HISTORY_DB = dbFile;
    resetDbForTests();
    const metadata = await createManagedWorkspace(root, source);
    const id = workspaceID(metadata);
    resetDbForTests();
    resetWorkspaceManagerForTests();
    process.env.OPENCODE_MCP_HISTORY_DB = dbFile;
    getRawDb();
    const cleanup = reserveManagedWorkspaceCleanup(id);
    expect(cleanup).toBeDefined();
    releaseManagedWorkspaceCleanup(id);
    resetDbForTests();
    resetWorkspaceManagerForTests();
    if (previousDb === undefined) delete process.env.OPENCODE_MCP_HISTORY_DB;
    else process.env.OPENCODE_MCP_HISTORY_DB = previousDb;
  });

  it("keeps cleanup ownership across restarts with a dirty worktree", async () => {
    const { root, source } = await gitFixture();
    const metadata = await createManagedWorkspace(root, source);
    const id = workspaceID(metadata);
    resetWorkspaceManagerForTests();
    resetGitWorkspaceForTests();
    await writeFile(join(metadata.execution_directory, "untracked.txt"), "dirty\n");
    const first = await cleanupWorkspace({ workspace_id: id, discard_changes: false });
    expect(first).toMatchObject({ kind: "error", status: "dirty" });
    const second = await cleanupWorkspace({ workspace_id: id, discard_changes: true });
    expect(second.kind).toBe("removed");
  });

  it("does not re-hydrate records for removed workspace rows", async () => {
    const { root, source } = await gitFixture();
    const metadata = await createManagedWorkspace(root, source);
    const id = workspaceID(metadata);
    const cleanup = reserveManagedWorkspaceCleanup(id);
    if (!cleanup) throw new Error("workspace cleanup reservation failed");
    await removeManagedWorkspace(id, true);
    resetWorkspaceManagerForTests();
    resetGitWorkspaceForTests();
    expect(hydrateWorkspaceRecord(id)).toBeUndefined();
    expect(workspaceMetadata(id)).toBeUndefined();
  });

  function staleDbFixtureMetadata(root: string): {
    dbFile: string;
    previousDb: string | undefined;
  } {
    const dbFile = join(root, "history.sqlite");
    const previousDb = process.env.OPENCODE_MCP_HISTORY_DB;
    process.env.OPENCODE_MCP_HISTORY_DB = dbFile;
    resetDbForTests();
    return { dbFile, previousDb };
  }

  function reloadStaleDbFixture(dbFile: string): void {
    resetDbForTests();
    resetWorkspaceManagerForTests();
    process.env.OPENCODE_MCP_HISTORY_DB = dbFile;
    getRawDb();
  }

  function teardownStaleDbFixture(previousDb: string | undefined): void {
    resetDbForTests();
    resetWorkspaceManagerForTests();
    if (previousDb === undefined) delete process.env.OPENCODE_MCP_HISTORY_DB;
    else process.env.OPENCODE_MCP_HISTORY_DB = previousDb;
  }

  function insertLiveInstance(instanceId: string): void {
    const now = Date.now();
    getRawDb()
      .prepare(
        "INSERT INTO mcp_instances (instance_id, pid, process_started_at, heartbeat_at, stopped_at, version) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(instanceId, process.pid, now, now, null, "test");
  }

  function stampCleaningLease(workspaceId: string, ownerInstanceId: string): void {
    getRawDb()
      .prepare("UPDATE workspaces SET state='cleaning', owner_instance_id=? WHERE workspace_id=?")
      .run(ownerInstanceId, workspaceId);
  }

  function stampLeaseOwner(workspaceId: string, ownerInstanceId: string): void {
    getRawDb()
      .prepare("UPDATE workspaces SET owner_instance_id=? WHERE workspace_id=?")
      .run(ownerInstanceId, workspaceId);
  }

  function rawWorkspaceRow(
    workspaceId: string,
  ): { state: string; owner_instance_id: string } | undefined {
    return getRawDb()
      .prepare("SELECT state, owner_instance_id FROM workspaces WHERE workspace_id=?")
      .get(workspaceId) as { state: string; owner_instance_id: string } | undefined;
  }

  function capturedWorkspaceHandle(workspaceId: string) {
    const record = hydrateWorkspaceRecord(workspaceId);
    if (!record) throw new Error("workspace record was not hydrated");
    resetWorkspaceManagerForTests();
    return record.handle;
  }

  it("recovers a cleaning lease orphaned by a dead instance", async () => {
    const { root, source } = await gitFixture();
    const { dbFile, previousDb } = staleDbFixtureMetadata(root);
    const metadata = await createManagedWorkspace(root, source);
    const id = workspaceID(metadata);
    stampCleaningLease(id, randomUUID());
    reloadStaleDbFixture(dbFile);
    const record = hydrateWorkspaceRecord(id);
    expect(record?.state).toBe("active");
    const cleanup = reserveManagedWorkspaceCleanup(id);
    expect(cleanup).toBeDefined();
    expect(rawWorkspaceRow(id)).toMatchObject({
      state: "cleaning",
      owner_instance_id: getInstanceId(),
    });
    releaseManagedWorkspaceCleanup(id);
    expect(rawWorkspaceRow(id)).toMatchObject({ state: "active" });
    teardownStaleDbFixture(previousDb);
  });

  it("does not stomp a cleaning lease held by a live foreign instance in the claim", async () => {
    const { root, source } = await gitFixture();
    const { dbFile, previousDb } = staleDbFixtureMetadata(root);
    const metadata = await createManagedWorkspace(root, source);
    const id = workspaceID(metadata);
    const handle = capturedWorkspaceHandle(id);
    const liveOwnerId = randomUUID();
    insertLiveInstance(liveOwnerId);
    stampCleaningLease(id, liveOwnerId);
    reloadStaleDbFixture(dbFile);
    registerWorkspaceRecord(handle, root);
    expect(reserveManagedWorkspaceCleanup(id)).toBeUndefined();
    expect(rawWorkspaceRow(id)).toMatchObject({
      state: "cleaning",
      owner_instance_id: liveOwnerId,
    });
    teardownStaleDbFixture(previousDb);
  });

  it("keeps a cleaning lease held by this instance in the claim", async () => {
    const { root, source } = await gitFixture();
    const { dbFile, previousDb } = staleDbFixtureMetadata(root);
    const metadata = await createManagedWorkspace(root, source);
    const id = workspaceID(metadata);
    const handle = capturedWorkspaceHandle(id);
    reloadStaleDbFixture(dbFile);
    registerWorkspaceRecord(handle, root);
    stampCleaningLease(id, getInstanceId());
    expect(reserveManagedWorkspaceCleanup(id)).toBeUndefined();
    expect(rawWorkspaceRow(id)).toMatchObject({
      state: "cleaning",
      owner_instance_id: getInstanceId(),
    });
    teardownStaleDbFixture(previousDb);
  });

  it("keeps a cleaning lease held by this instance while hydrating", async () => {
    const { root, source } = await gitFixture();
    const { dbFile, previousDb } = staleDbFixtureMetadata(root);
    const metadata = await createManagedWorkspace(root, source);
    const id = workspaceID(metadata);
    reloadStaleDbFixture(dbFile);
    stampCleaningLease(id, getInstanceId());
    expect(hydrateWorkspaceRecord(id)?.state).toBe("cleaning");
    expect(reserveManagedWorkspaceCleanup(id)).toBeUndefined();
    teardownStaleDbFixture(previousDb);
  });

  it("keeps a cleaning lease held by a live foreign instance while hydrating", async () => {
    const { root, source } = await gitFixture();
    const { dbFile, previousDb } = staleDbFixtureMetadata(root);
    const metadata = await createManagedWorkspace(root, source);
    const id = workspaceID(metadata);
    const liveOwnerId = randomUUID();
    insertLiveInstance(liveOwnerId);
    stampCleaningLease(id, liveOwnerId);
    reloadStaleDbFixture(dbFile);
    expect(hydrateWorkspaceRecord(id)?.state).toBe("cleaning");
    expect(reserveManagedWorkspaceCleanup(id)).toBeUndefined();
    expect(rawWorkspaceRow(id)).toMatchObject({
      state: "cleaning",
      owner_instance_id: liveOwnerId,
    });
    teardownStaleDbFixture(previousDb);
  });

  it("rejects a claim when a live process re-claimed between the gate and the transaction", async () => {
    const { root, source } = await gitFixture();
    const { dbFile, previousDb } = staleDbFixtureMetadata(root);
    const metadata = await createManagedWorkspace(root, source);
    const id = workspaceID(metadata);
    stampCleaningLease(id, randomUUID());
    reloadStaleDbFixture(dbFile);
    expect(hydrateWorkspaceRecord(id)?.state).toBe("active");
    const reclaimerId = randomUUID();
    insertLiveInstance(reclaimerId);
    stampLeaseOwner(id, reclaimerId);
    expect(reserveManagedWorkspaceCleanup(id)).toBeUndefined();
    expect(rawWorkspaceRow(id)).toMatchObject({
      state: "cleaning",
      owner_instance_id: reclaimerId,
    });
    teardownStaleDbFixture(previousDb);
  });

  it("returns undefined when the workspace row disappears before the claim", async () => {
    const { root, source } = await gitFixture();
    const { dbFile, previousDb } = staleDbFixtureMetadata(root);
    const metadata = await createManagedWorkspace(root, source);
    const id = workspaceID(metadata);
    stampCleaningLease(id, randomUUID());
    reloadStaleDbFixture(dbFile);
    expect(hydrateWorkspaceRecord(id)?.state).toBe("active");
    getRawDb().prepare("DELETE FROM workspaces WHERE workspace_id=?").run(id);
    expect(reserveManagedWorkspaceCleanup(id)).toBeUndefined();
    teardownStaleDbFixture(previousDb);
  });

  it("returns undefined when the row is removed while the memory record is active", async () => {
    const { root, source } = await gitFixture();
    const { dbFile, previousDb } = staleDbFixtureMetadata(root);
    const metadata = await createManagedWorkspace(root, source);
    const id = workspaceID(metadata);
    const handle = capturedWorkspaceHandle(id);
    reloadStaleDbFixture(dbFile);
    registerWorkspaceRecord(handle, root);
    getRawDb().prepare("UPDATE workspaces SET state='removed' WHERE workspace_id=?").run(id);
    expect(reserveManagedWorkspaceCleanup(id)).toBeUndefined();
    teardownStaleDbFixture(previousDb);
  });
});

describe("workspace manager uncovered branches", () => {
  it("returns undefined when hydration cannot open the database", () => {
    const dbDir = join(tmpdir(), `wm-dbdir-${Date.now()}`);
    mkdirSync(dbDir, { recursive: true });
    const previousDb = process.env.OPENCODE_MCP_HISTORY_DB;
    process.env.OPENCODE_MCP_HISTORY_DB = dbDir;
    resetDbForTests();
    expect(workspaceMetadata("any")).toBeUndefined();
    resetDbForTests();
    rmSync(dbDir, { recursive: true, force: true });
    if (previousDb === undefined) delete process.env.OPENCODE_MCP_HISTORY_DB;
    else process.env.OPENCODE_MCP_HISTORY_DB = previousDb;
  });

  it("returns undefined when reserve cannot open the database", async () => {
    const { root, source } = await gitFixture();
    const dbFile = join(root, "history.sqlite");
    const previousDb = process.env.OPENCODE_MCP_HISTORY_DB;
    process.env.OPENCODE_MCP_HISTORY_DB = dbFile;
    resetDbForTests();
    const metadata = await createManagedWorkspace(root, source);
    const id = workspaceID(metadata);
    resetDbForTests();
    const dbDir = join(root, "db-as-dir");
    await mkdir(dbDir, { recursive: true });
    process.env.OPENCODE_MCP_HISTORY_DB = dbDir;
    expect(reserveManagedWorkspaceCleanup(id)).toBeUndefined();
    resetDbForTests();
    if (previousDb === undefined) delete process.env.OPENCODE_MCP_HISTORY_DB;
    else process.env.OPENCODE_MCP_HISTORY_DB = previousDb;
  });

  it("handles a missing tasks table during hydration", async () => {
    const { root, source } = await gitFixture();
    const dbFile = join(root, "history.sqlite");
    const previousDb = process.env.OPENCODE_MCP_HISTORY_DB;
    process.env.OPENCODE_MCP_HISTORY_DB = dbFile;
    resetDbForTests();
    const metadata = await createManagedWorkspace(root, source);
    const id = workspaceID(metadata);
    getRawDb().exec("DROP TABLE tasks");
    resetDbForTests();
    resetWorkspaceManagerForTests();
    process.env.OPENCODE_MCP_HISTORY_DB = dbFile;
    getRawDb();
    expect(workspaceMetadata(id)?.state).toBe("active");
    resetDbForTests();
    resetWorkspaceManagerForTests();
    if (previousDb === undefined) delete process.env.OPENCODE_MCP_HISTORY_DB;
    else process.env.OPENCODE_MCP_HISTORY_DB = previousDb;
  });
});

describe("workspace manager task id hydration", () => {
  it("hydrates task ids from the tasks table", async () => {
    const { root, source } = await gitFixture();
    const dbFile = join(root, "history.sqlite");
    const previousDb = process.env.OPENCODE_MCP_HISTORY_DB;
    process.env.OPENCODE_MCP_HISTORY_DB = dbFile;
    resetDbForTests();
    const metadata = await createManagedWorkspace(root, source);
    const id = workspaceID(metadata);
    const now = Date.now();
    getRawDb()
      .prepare(
        "INSERT INTO tasks (task_id, server_id, session_id, workspace_id, created_at, started_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run("task-x", root, "session-x", id, now, now);
    resetDbForTests();
    resetWorkspaceManagerForTests();
    process.env.OPENCODE_MCP_HISTORY_DB = dbFile;
    getRawDb();
    expect(managedWorkspaceTaskIds(id)).toContain("task-x");
    resetDbForTests();
    resetWorkspaceManagerForTests();
    if (previousDb === undefined) delete process.env.OPENCODE_MCP_HISTORY_DB;
    else process.env.OPENCODE_MCP_HISTORY_DB = previousDb;
  });
});

describe("workspace manager branch coverage", () => {
  it("covers hydrate existing-record branch", async () => {
    const { root, source } = await gitFixture();
    const dbFile = join(root, "history.sqlite");
    const previousDb = process.env.OPENCODE_MCP_HISTORY_DB;
    process.env.OPENCODE_MCP_HISTORY_DB = dbFile;
    resetDbForTests();
    const metadata = await createManagedWorkspace(root, source);
    const id = workspaceID(metadata);
    // hydrate once, then again to hit existing branch
    const first = hydrateWorkspaceRecord(id);
    const second = hydrateWorkspaceRecord(id);
    expect(second).toBe(first);
    resetDbForTests();
    resetWorkspaceManagerForTests();
    if (previousDb === undefined) delete process.env.OPENCODE_MCP_HISTORY_DB;
    else process.env.OPENCODE_MCP_HISTORY_DB = previousDb;
  });

  it("covers reserve zero-rows branch", async () => {
    const { root, source } = await gitFixture();
    const dbFile = join(root, "history.sqlite");
    const previousDb = process.env.OPENCODE_MCP_HISTORY_DB;
    process.env.OPENCODE_MCP_HISTORY_DB = dbFile;
    resetDbForTests();
    const metadata = await createManagedWorkspace(root, source);
    const id = workspaceID(metadata);
    // mark DB row non-active while in-memory stays active
    getRawDb().prepare("UPDATE workspaces SET state='cleaning' WHERE workspace_id=?").run(id);
    expect(reserveManagedWorkspaceCleanup(id)).toBeUndefined();
    resetDbForTests();
    resetWorkspaceManagerForTests();
    if (previousDb === undefined) delete process.env.OPENCODE_MCP_HISTORY_DB;
    else process.env.OPENCODE_MCP_HISTORY_DB = previousDb;
  });

  it("covers release hydration branches", async () => {
    const { root, source } = await gitFixture();
    const dbFile = join(root, "history.sqlite");
    const previousDb = process.env.OPENCODE_MCP_HISTORY_DB;
    process.env.OPENCODE_MCP_HISTORY_DB = dbFile;
    resetDbForTests();
    const metadata = await createManagedWorkspace(root, source);
    const id = workspaceID(metadata);
    // existing record branch
    releaseManagedWorkspaceCleanup(id);
    // missing record branch (clear map)
    resetWorkspaceManagerForTests();
    releaseManagedWorkspaceCleanup(id);
    resetDbForTests();
    resetWorkspaceManagerForTests();
    if (previousDb === undefined) delete process.env.OPENCODE_MCP_HISTORY_DB;
    else process.env.OPENCODE_MCP_HISTORY_DB = previousDb;
  });
});
