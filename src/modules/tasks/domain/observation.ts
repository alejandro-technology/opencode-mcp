/**
 * Neutral, SDK-free observation contracts for task status derivation.
 *
 * The derivation in `./status.ts` reads a small, well-known subset of the
 * assistant messages a session exposes, so it must not depend on the OpenCode
 * SDK. The infrastructure gateway (`../infrastructure/gateway.ts`) adapts the
 * SDK wire shapes into these types; the adapter keeps satisfying the platform
 * `AssistantObservation` contract structurally.
 */
import type { AssistantObservation } from "../../platform/domain/assistant-observation.js";

export interface TaskObservationInfo {
  id?: string;
  parentID?: string;
  role?: string;
  providerID?: string;
  modelID?: string;
  cost?: number;
  tokens?: unknown;
  error?: { name?: string } | null;
  time?: { completed?: number } | null;
}

export interface TaskObservationPart {
  type?: string;
  text?: string;
  tool?: string;
  callID?: string;
  id?: string;
  state?: {
    status?: string;
    input?: Record<string, unknown>;
    error?: string;
  };
}

export type TaskObservation = AssistantObservation<TaskObservationInfo, TaskObservationPart>;

/** Every part the assistant emitted across the given entries, oldest first. */
export function sessionParts(entries: readonly TaskObservation[]): TaskObservationPart[] {
  return entries.flatMap((entry) => [...entry.parts]);
}

/**
 * Assistant entries parented to the given run prompt message, or every entry
 * when the run (and therefore its message id) is unknown.
 */
export function entriesForRun(
  entries: readonly TaskObservation[],
  messageID: string | undefined,
): TaskObservation[] {
  if (!messageID) return [...entries];
  return entries.filter((entry) => entry.info.parentID === messageID);
}
