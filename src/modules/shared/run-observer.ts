/**
 * Transitory re-export: the run observer moved to the tasks module in Fase 6B
 * (`modules/tasks/application/run-observer.ts` + infrastructure wiring).
 * Import the tasks facade (`modules/tasks/index.ts`) directly; only the legacy
 * consumers that cannot reach it without a module cycle (tools adapters and
 * src/index shutdown) still resolve through here.
 */

export {
  claimRunFinalization,
  finishConfirmedCancellation,
  observeRun,
  persistRunState,
  resetRunObserversForTests,
  stopRunObservers,
  stopServerObservers,
  writeFinalizedRun,
} from "../tasks/index.js";
