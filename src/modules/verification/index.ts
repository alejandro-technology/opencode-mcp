/**
 * Public surface and composition root of the verification module.
 *
 * Legacy consumers (tools, task-registry, run-observer) import from here. The
 * single ports instance below is the only place where infrastructure
 * implementations are wired into the application use case.
 */
import {
  captureReport as captureReportWithPorts,
  type VerificationPorts,
} from "./application/capture-report.js";
import type {
  CheckResult,
  ExecutionReport,
  ExpectedChange,
  FileChange,
  VerificationCheck,
  VerificationState,
  WorkspaceSnapshot,
} from "./domain/execution-report.js";
import { compareWorkspace } from "./domain/workspace-delta.js";
import {
  abortAndDrainChecks,
  processGroupStates,
  runCheck,
  signalCheckProcess,
  waitForProcessGroupExit,
} from "./infrastructure/check-runner.js";
import { validateRelativeCwd, validateRelativePath } from "./infrastructure/relative-path.js";
import {
  deleteWorkspaceBaseline,
  insertWorkspaceBaselineRows,
  loadWorkspaceBaseline,
} from "./infrastructure/workspace-baseline-store.js";
import { captureWorkspace, specialMarker } from "./infrastructure/workspace-inventory.js";
import {
  pruneTerminalTaskRuns,
  releaseWorkspace,
  reserveWorkspace,
} from "./infrastructure/workspace-lease-store.js";

const ports: VerificationPorts = {
  inventory: { captureWorkspace },
  checks: { runCheck },
};

export function captureReport(
  before: WorkspaceSnapshot | undefined,
  expected: ExpectedChange[],
  checks: VerificationCheck[],
  execution: string,
  signal?: AbortSignal,
  fallback?: { root?: string; baselineError?: string },
): Promise<ExecutionReport> {
  return captureReportWithPorts(ports, before, expected, checks, execution, signal, fallback);
}

export type {
  CheckResult,
  ExecutionReport,
  ExpectedChange,
  FileChange,
  VerificationCheck,
  VerificationState,
  WorkspaceSnapshot,
};
export {
  abortAndDrainChecks,
  captureWorkspace,
  compareWorkspace,
  deleteWorkspaceBaseline,
  insertWorkspaceBaselineRows,
  loadWorkspaceBaseline,
  processGroupStates,
  pruneTerminalTaskRuns,
  releaseWorkspace,
  reserveWorkspace,
  runCheck,
  signalCheckProcess,
  specialMarker,
  validateRelativeCwd,
  validateRelativePath,
  waitForProcessGroupExit,
};
