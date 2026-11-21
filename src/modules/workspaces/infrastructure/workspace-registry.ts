/**
 * Infrastructure: managed workspace records — the process-wide single
 * instance of the workspace Map, its SQLite re-hydration, task/session
 * association, dispatch counters and the short synchronous cleanup-lease
 * state machine (BEGIN IMMEDIATE, state 'active' -> 'cleaning' ->
 * 'removed'; orphaned 'cleaning' leases from dead owner instances are
 * reclaimable when hydrating and on the cleanup claim).
 */
import { eq } from "drizzle-orm";
import {
  getDb,
  getInstanceId,
  getRawDb,
  isInstanceAlive,
  schema,
  withImmediateTx,
} from "../../platform/index.js";
import type {
  CleanupReservation,
  WorkspaceRecordView,
  WorkspaceStorePort,
} from "../application/ports.js";
import type { GitWorkspace } from "../domain/git-workspace.js";
import type { WorkspaceMetadata } from "../domain/workspace-metadata.js";
import { workspaceMetadataFromHandle } from "../domain/workspace-metadata.js";
import { ownedGitWorkspace } from "./git-worktree.js";

type ManagedWorkspaceRecord = {
  handle: GitWorkspace;
  serverId: string;
  taskIds: Set<string>;
  sessionIDs: Set<string>;
  activeDispatches: number;
  state: "active" | "cleaning" | "removed";
};

const workspaces = new Map<string, ManagedWorkspaceRecord>();

export function hydrateWorkspaceRecord(workspaceId: string): ManagedWorkspaceRecord | undefined {
  const existing = workspaces.get(workspaceId);
  if (existing) return existing;

  let row: (typeof schema.workspaces)["$inferSelect"] | undefined;
  try {
    row = getDb()
      .select()
      .from(schema.workspaces)
      .where(eq(schema.workspaces.workspaceId, workspaceId))
      .all()[0];
    if (
      row?.state === "cleaning" &&
      row.ownerInstanceId !== getInstanceId() &&
      !isInstanceAlive(row.ownerInstanceId)
    ) {
      // Orphaned cleanup lease from a dead owner: treat as recoverable.
      row = { ...row, state: "active" };
    }
  } catch {
    return undefined;
  }
  if (!row) return undefined;
  const handle = ownedGitWorkspace(row.workspaceId);
  if (!handle) return undefined;

  let taskIds = new Set<string>();
  try {
    const rows = getDb()
      .select({ taskId: schema.tasks.taskId })
      .from(schema.tasks)
      .where(eq(schema.tasks.workspaceId, workspaceId))
      .all();
    taskIds = new Set(rows.map((entry) => entry.taskId));
  } catch {
    taskIds = new Set();
  }

  const record: ManagedWorkspaceRecord = {
    handle,
    serverId: row.serverId,
    taskIds,
    sessionIDs: new Set(),
    activeDispatches: 0,
    state: row.state,
  };
  workspaces.set(workspaceId, record);
  return record;
}

export function registerWorkspaceRecord(handle: GitWorkspace, serverId: string): void {
  workspaces.set(handle.id, {
    handle,
    serverId,
    taskIds: new Set(),
    sessionIDs: new Set(),
    activeDispatches: 0,
    state: "active",
  });
}

function reservationFor(record: ManagedWorkspaceRecord): CleanupReservation {
  return {
    handle: record.handle,
    taskIds: [...record.taskIds],
    serverId: record.serverId,
    executionDirectory: record.handle.executionDirectory,
    sessionIds: [...record.sessionIDs],
    finalize: () => {
      record.state = "removed";
    },
  };
}

export function findActiveWorkspaceRecord(workspaceId: string): WorkspaceRecordView | undefined {
  const record = workspaces.get(workspaceId) ?? hydrateWorkspaceRecord(workspaceId);
  if (record?.state !== "active") return undefined;
  return {
    serverId: record.serverId,
    handle: record.handle,
    attachSession: (sessionId) => record.sessionIDs.add(sessionId),
  };
}

export function reserveWorkspaceCleanup(workspaceId: string): CleanupReservation | undefined {
  let record = workspaces.get(workspaceId);
  if (!record) record = hydrateWorkspaceRecord(workspaceId);
  if (!record) return undefined;
  if (record.state !== "active" || record.activeDispatches > 0) return undefined;
  let changed = false;
  try {
    const result = withImmediateTx(() => {
      const claim = getRawDb()
        .prepare(
          "UPDATE workspaces SET state='cleaning', owner_instance_id=? WHERE workspace_id=? AND state='active'",
        )
        .run(getInstanceId(), workspaceId);
      if (claim.changes > 0) return claim;
      const row = getRawDb()
        .prepare("SELECT state, owner_instance_id FROM workspaces WHERE workspace_id=?")
        .get(workspaceId) as { state: string; owner_instance_id: string } | undefined;
      if (row?.state !== "cleaning") return claim;
      if (row.owner_instance_id === getInstanceId() || isInstanceAlive(row.owner_instance_id)) {
        return claim; // live owner (or ourselves): the lease is legitimately held
      }
      // Dead owner: reclaim the orphaned lease for this instance.
      return getRawDb()
        .prepare(
          "UPDATE workspaces SET state='cleaning', owner_instance_id=? WHERE workspace_id=? AND state='cleaning' AND owner_instance_id=?",
        )
        .run(getInstanceId(), workspaceId, row.owner_instance_id);
    });
    changed = result.changes > 0;
  } catch {
    return undefined;
  }
  if (!changed) return undefined;
  record.state = "cleaning";
  return reservationFor(record);
}

export function releaseWorkspaceCleanup(workspaceId: string): void {
  let record = workspaces.get(workspaceId);
  if (!record) record = hydrateWorkspaceRecord(workspaceId);
  if (record?.state === "cleaning") record.state = "active";
  try {
    withImmediateTx(() => {
      getRawDb()
        .prepare("UPDATE workspaces SET state='active' WHERE workspace_id=? AND state='cleaning'")
        .run(workspaceId);
    });
  } catch {
    // Best-effort durable reset.
  }
}

export const workspaceStore: WorkspaceStorePort = {
  register: registerWorkspaceRecord,

  metadata(workspaceId: string): WorkspaceMetadata | undefined {
    const record = workspaces.get(workspaceId) ?? hydrateWorkspaceRecord(workspaceId);
    if (!record) return undefined;
    return workspaceMetadataFromHandle(
      record.handle,
      record.state === "removed" ? "removed" : "active",
    );
  },

  taskIds(workspaceId: string): string[] {
    const record = workspaces.get(workspaceId) ?? hydrateWorkspaceRecord(workspaceId);
    return record ? [...record.taskIds] : [];
  },

  associateTask(workspaceId: string, taskId: string): boolean {
    const record = workspaces.get(workspaceId) ?? hydrateWorkspaceRecord(workspaceId);
    if (record?.state !== "active") return false;
    record.taskIds.add(taskId);
    return true;
  },

  activeRecord: findActiveWorkspaceRecord,

  acquireDispatch(workspaceId: string | undefined): (() => void) | undefined {
    if (!workspaceId) return () => {};
    const record = workspaces.get(workspaceId) ?? hydrateWorkspaceRecord(workspaceId);
    if (record?.state !== "active") return undefined;
    record.activeDispatches++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      record.activeDispatches = Math.max(0, record.activeDispatches - 1);
    };
  },

  reserveCleanup: reserveWorkspaceCleanup,
  releaseCleanup: releaseWorkspaceCleanup,

  requireCleanupReservation(workspaceId: string): CleanupReservation {
    const record = workspaces.get(workspaceId) ?? hydrateWorkspaceRecord(workspaceId);
    if (!record) throw new Error("workspace cleanup lease is not held");
    if (record.state !== "cleaning") throw new Error("workspace cleanup lease is not held");
    return reservationFor(record);
  },
};

export function resetWorkspaceManagerForTests(): void {
  workspaces.clear();
}
