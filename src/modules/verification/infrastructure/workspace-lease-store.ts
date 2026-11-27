import { realpath } from "node:fs/promises";
import path from "node:path";
import { getInstanceId, getRawDb, isInstanceAlive, withImmediateTx } from "../../platform/index.js";

type WorkspaceLeaseRow = {
  lease_id: string;
  workspace_root: string;
  exclusive: number;
  run_id: string | null;
  owner_instance_id: string;
};

const reservations: Array<{ root: string; exclusive: boolean; token: symbol; leaseId: string }> =
  [];

function pathsOverlap(a: string, b: string): boolean {
  return a === b || a.startsWith(`${b}${path.sep}`) || b.startsWith(`${a}${path.sep}`);
}

function runAwaitsRecovery(runId: string | null): boolean {
  if (runId === null) return false;
  const row = getRawDb()
    .prepare("SELECT dispatch_state FROM task_runs WHERE run_id = ?")
    .get(runId) as { dispatch_state: string } | undefined;
  return row?.dispatch_state === "uncertain";
}

function leaseIsLive(row: WorkspaceLeaseRow): boolean {
  return isInstanceAlive(row.owner_instance_id) || runAwaitsRecovery(row.run_id);
}

export async function reserveWorkspace(
  directory: string,
  exclusive: boolean,
  runId?: string,
): Promise<symbol | undefined> {
  const root = await realpath(directory);
  if (reservations.some((item) => pathsOverlap(root, item.root) && (exclusive || item.exclusive)))
    return undefined;

  const leaseId = globalThis.crypto.randomUUID();
  const acquired = withImmediateTx(() => {
    const rows = getRawDb()
      .prepare(
        "SELECT lease_id, workspace_root, exclusive, run_id, owner_instance_id FROM workspace_leases",
      )
      .all() as WorkspaceLeaseRow[];
    for (const row of rows) {
      if (!pathsOverlap(root, row.workspace_root)) continue;
      if (!exclusive && row.exclusive === 0) continue;
      if (leaseIsLive(row)) return false;
      getRawDb().prepare("DELETE FROM workspace_leases WHERE lease_id = ?").run(row.lease_id);
    }
    getRawDb()
      .prepare(
        "INSERT INTO workspace_leases (lease_id, workspace_root, exclusive, run_id, owner_instance_id, owner_pid, acquired_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        leaseId,
        root,
        exclusive ? 1 : 0,
        runId ?? null,
        getInstanceId(),
        process.pid,
        Date.now(),
      );
    return true;
  });
  if (!acquired) return undefined;

  const token = Symbol(root);
  reservations.push({ root, exclusive, token, leaseId });
  return token;
}

export function releaseWorkspace(token: symbol): void {
  const index = reservations.findIndex((item) => item.token === token);
  if (index < 0) return;
  const [entry] = reservations.splice(index, 1);
  withImmediateTx(() => {
    getRawDb().prepare("DELETE FROM workspace_leases WHERE lease_id = ?").run(entry.leaseId);
  });
}

export function pruneTerminalTaskRuns(ttlMs: number): number {
  const cutoff = Date.now() - ttlMs;
  return withImmediateTx(() => {
    const result = getRawDb()
      .prepare(
        `DELETE FROM task_runs
         WHERE run_id IN (
           SELECT r.run_id
           FROM task_runs r
           JOIN tasks t ON t.task_id = r.task_id
           WHERE r.finalized_at IS NOT NULL
             AND r.finalized_at < ?
             AND r.dispatch_state <> 'uncertain'
             AND r.report_ready = 1
             AND (r.execution_state IS NULL OR r.execution_state NOT IN ('pending', 'running'))
             AND NOT EXISTS (
               SELECT 1 FROM workspaces w
               WHERE w.workspace_id = t.workspace_id
                 AND w.state <> 'removed'
             )
         )`,
      )
      .run(cutoff);
    return result.changes;
  });
}
