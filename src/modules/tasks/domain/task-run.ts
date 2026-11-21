import type { ExecutionUsageSnapshot } from "../../usage/domain/usage.js";
import type {
  ExecutionReport,
  ExpectedChange,
  VerificationCheck,
} from "../../verification/domain/execution-report.js";
import type { CachedTaskResult } from "./cached-task-result.js";

/**
 * Persisted run contract.
 *
 * In-memory-only resources travel with the legacy registry extension instead:
 * `workspaceLease` (symbol), `controller` (AbortController) and the transient
 * `baseline` snapshot. They are intentionally absent here so this module stays
 * a pure, serializable model.
 */
export type TaskRunDispatchState = "dispatching" | "accepted" | "uncertain" | "rejected";

export interface TaskRunRecord {
  run_id: string;
  message_id: string;
  startedAt: number;
  cancelledAt?: number;
  finalizedAt?: number;
  report?: ExecutionReport;
  /** Immutable direct-message usage snapshot captured when this run was finalized. */
  usage?: ExecutionUsageSnapshot;
  result?: CachedTaskResult;
  expectedChanges?: ExpectedChange[];
  checks?: VerificationCheck[];
  baselineRoot?: string;
  baselineError?: string;
  executionState?: string;
  reportReady?: boolean;
  finalizationStarted?: boolean;
  finalizationError?: string;
  dispatchState?: TaskRunDispatchState;
  dispatchError?: string;
  agentName?: string;
  requestedProviderId?: string;
  requestedModelId?: string;
  observerInstanceId?: string;
  observerGeneration?: number;
}
