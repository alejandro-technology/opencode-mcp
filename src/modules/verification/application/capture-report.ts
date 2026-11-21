import type {
  CheckResult,
  ExecutionReport,
  ExpectedChange,
  FileChange,
  VerificationCheck,
  WorkspaceSnapshot,
} from "../domain/execution-report.js";
import {
  buildWorkspaceEvidence,
  checksPassed,
  deriveVerificationState,
  expectedChangeDiagnostics,
} from "../domain/report-policy.js";
import { compareWorkspace, missingExpectedChanges } from "../domain/workspace-delta.js";

/** Port: filesystem workspace inventory, injected by the composition root. */
export type WorkspaceInventoryPort = {
  captureWorkspace(directory: string, explicitPaths?: string[]): Promise<WorkspaceSnapshot>;
};

/** Port: bounded check processes, injected by the composition root. */
export type CheckRunnerPort = {
  runCheck(check: VerificationCheck, workspace: string, signal?: AbortSignal): Promise<CheckResult>;
};

export type VerificationPorts = {
  inventory: WorkspaceInventoryPort;
  checks: CheckRunnerPort;
};

export async function captureReport(
  ports: VerificationPorts,
  before: WorkspaceSnapshot | undefined,
  expected: ExpectedChange[],
  checks: VerificationCheck[],
  execution: string,
  signal?: AbortSignal,
  fallback?: { root?: string; baselineError?: string },
): Promise<ExecutionReport> {
  const root = before?.root ?? fallback?.root;
  const errors: string[] = [];
  let changes: FileChange[] = [];
  let missing: ExpectedChange[] = [];
  if (before) {
    try {
      changes = compareWorkspace(
        before,
        await ports.inventory.captureWorkspace(
          before.root,
          expected.map((item) => item.path),
        ),
      );
      missing = missingExpectedChanges(changes, expected);
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
      changes = [];
      missing = [];
    }
  } else {
    errors.push(fallback?.baselineError ?? "workspace baseline unavailable");
  }
  const results: CheckResult[] = [];
  if (!root) for (const check of checks) results.push(unavailableCheckResult(check));
  else if (execution !== "cancelled")
    for (const check of checks) results.push(await ports.checks.runCheck(check, root, signal));
  const diffUsable = before !== undefined && errors.length === 0;
  const state = deriveVerificationState({
    expectedCount: expected.length,
    checkCount: checks.length,
    execution,
    aborted: signal?.aborted === true,
    checksPassed: checksPassed(results),
    diffUsable,
    missingCount: missing.length,
    resultsCount: results.length,
    hasBaseline: before !== undefined,
  });
  return {
    changes,
    verification: { state, checks: results },
    diagnostics: [...errors, ...expectedChangeDiagnostics(changes, expected, diffUsable)],
    evidence: buildWorkspaceEvidence(errors),
  };
}

function unavailableCheckResult(check: VerificationCheck): CheckResult {
  return {
    executable: check.executable,
    argv: check.argv,
    exit_code: null,
    signal: null,
    duration_ms: 0,
    stdout: "",
    stderr: "",
    stdout_truncated: false,
    stderr_truncated: false,
    error: "workspace root unavailable",
  };
}
