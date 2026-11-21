import type {
  CheckResult,
  ExecutionReport,
  ExpectedChange,
  FileChange,
  VerificationState,
} from "./execution-report.js";
import { missingExpectedChanges } from "./workspace-delta.js";

export type VerificationOutcomeInput = {
  expectedCount: number;
  checkCount: number;
  execution: string;
  aborted: boolean;
  checksPassed: boolean;
  diffUsable: boolean;
  missingCount: number;
  resultsCount: number;
  hasBaseline: boolean;
};

export function deriveVerificationState(input: VerificationOutcomeInput): VerificationState {
  if (input.checkCount === 0 && input.expectedCount === 0) return "not_requested";
  if (input.execution === "cancelled" || input.aborted) return "cancelled";
  if (input.execution !== "completed") return "failed";
  if (!input.checksPassed) return "failed";
  if (input.diffUsable) return input.missingCount === 0 ? "passed" : "failed";
  if (input.resultsCount > 0 && (input.expectedCount === 0 || input.hasBaseline)) return "passed";
  return "unavailable";
}

export function checksPassed(results: CheckResult[]): boolean {
  return results.every(
    (result) => result.exit_code === 0 && result.timed_out !== true && !result.error,
  );
}

export function expectedChangeDiagnostics(
  changes: FileChange[],
  expected: ExpectedChange[],
  diffUsable: boolean,
): string[] {
  if (diffUsable) return missingExpectedChanges(changes, expected).map(describeMissingExpected);
  return expected.map(describeUnverifiedExpected);
}

function describeMissingExpected(item: ExpectedChange): string {
  return `expected ${item.change}: ${item.path} was not observed`;
}

function describeUnverifiedExpected(item: ExpectedChange): string {
  return `expected ${item.change}: ${item.path} could not be verified (workspace baseline unavailable)`;
}

export function buildWorkspaceEvidence(errors: string[]): ExecutionReport["evidence"] {
  return {
    source: "workspace_delta",
    inventory_scope:
      "recursive_except_git_node_modules_and_generated_build_dirs_plus_explicit_paths",
    complete: errors.length === 0,
    errors,
    attribution: "uncertain_shared_workspace",
  };
}
