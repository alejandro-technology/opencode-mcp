/**
 * Infrastructure wiring for the run observer.
 *
 * Binds the application use case to the real store (task registry + SQLite),
 * the SDK gateway, the verification module and the usage ledger. The SQLite
 * run-state operations live here — the only place besides the task registry
 * that writes `task_runs` rows directly.
 */
import { and, eq, isNull, or } from "drizzle-orm";
import { getDb, getInstanceId, taskRuns, withImmediateTx } from "../../platform/index.js";
import { upsertUsageLedger } from "../../usage/index.js";
import {
  abortAndDrainChecks,
  captureReport,
  deleteWorkspaceBaseline,
  loadWorkspaceBaseline,
  releaseWorkspace,
} from "../../verification/index.js";
import {
  finishConfirmedCancellation as finishConfirmedCancellationUseCase,
  observeRun as observeRunUseCase,
  type RunObserverPorts,
  type RunStatePatch,
  resetRunObserversForTests,
  stopRunObservers as stopRunObserversUseCase,
  stopServerObservers as stopServerObserversUseCase,
} from "../application/run-observer.js";
import { resolveTaskGateway } from "./gateway.js";
import { allTasks, evictTaskIfEligible, getTask, tasksForServer } from "./task-registry.js";

export { resetRunObserversForTests };

function evictFinalizedRun(runId: string): void {
  const row = getDb()
    .select({ taskId: taskRuns.taskId })
    .from(taskRuns)
    .where(eq(taskRuns.runId, runId))
    .get();
  if (!row) return;
  evictTaskIfEligible(row.taskId);
}

export function persistRunState(runId: string, patch: RunStatePatch): void {
  getDb().update(taskRuns).set(patch).where(eq(taskRuns.runId, runId)).run();
  if (patch.reportReady === true && patch.finalizedAt != null) {
    evictFinalizedRun(runId);
  }
}

export function claimRunFinalization(runId: string): number | undefined {
  return withImmediateTx(() => {
    const row = getDb()
      .select({
        observerInstanceId: taskRuns.observerInstanceId,
        observerGeneration: taskRuns.observerGeneration,
        finalizationStarted: taskRuns.finalizationStarted,
      })
      .from(taskRuns)
      .where(eq(taskRuns.runId, runId))
      .get();
    if (!row) return undefined;
    if (row.finalizationStarted) return undefined;
    const instanceId = getInstanceId();
    if (row.observerInstanceId !== null && row.observerInstanceId !== instanceId) return undefined;
    const generation = row.observerGeneration + 1;
    getDb()
      .update(taskRuns)
      .set({
        observerInstanceId: instanceId,
        observerGeneration: generation,
        finalizationStarted: true,
      })
      .where(
        and(
          eq(taskRuns.runId, runId),
          eq(taskRuns.finalizationStarted, false),
          or(isNull(taskRuns.observerInstanceId), eq(taskRuns.observerInstanceId, instanceId)),
        ),
      )
      .run();
    return generation;
  });
}

export function writeFinalizedRun(
  runId: string,
  generation: number,
  patch: RunStatePatch,
): boolean {
  const result = getDb()
    .update(taskRuns)
    .set(patch)
    .where(
      and(
        eq(taskRuns.runId, runId),
        eq(taskRuns.observerInstanceId, getInstanceId()),
        eq(taskRuns.observerGeneration, generation),
      ),
    )
    .run();
  if (result.changes === 1 && patch.reportReady === true && patch.finalizedAt != null) {
    evictFinalizedRun(runId);
  }
  return result.changes === 1;
}

const ports: RunObserverPorts = {
  store: {
    getTask,
    allTasks,
    tasksForServer,
    persistRunState,
    claimFinalization: claimRunFinalization,
    writeFinalizedRun,
  },
  gateway: { resolve: resolveTaskGateway },
  verification: {
    captureReport,
    loadBaseline: loadWorkspaceBaseline,
    deleteBaseline: deleteWorkspaceBaseline,
    releaseWorkspace,
    abortAndDrainChecks,
  },
  usageLedger: { upsert: upsertUsageLedger },
};

export function observeRun(taskId: string, runId: string): void {
  observeRunUseCase(ports, taskId, runId);
}

export function stopRunObservers(timeoutMs?: number): Promise<boolean> {
  return stopRunObserversUseCase(ports, timeoutMs);
}

export function stopServerObservers(serverId: string, timeoutMs?: number): Promise<boolean> {
  return stopServerObserversUseCase(ports, serverId, timeoutMs);
}

export function finishConfirmedCancellation(taskId: string): Promise<void> {
  return finishConfirmedCancellationUseCase(ports, taskId);
}
