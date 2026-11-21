/**
 * Pure task status/progress derivation.
 *
 * Everything here is SDK-free: it operates on the neutral observation
 * contracts from `./observation.ts` and the public usage types. The in-process
 * first-observation clock behind `current_tool_elapsed_ms` is module state
 * because the wire carries no tool-start timestamp.
 */
import type { ExecutionUsageSnapshot } from "../../usage/domain/usage.js";
import type { TaskObservation, TaskObservationPart } from "./observation.js";
import { sessionParts } from "./observation.js";

export type TaskStatus = "pending" | "running" | "completed" | "failed" | "empty" | "cancelled";

export interface TaskProgress {
  /** Last ~500 chars of concatenated TextPart text from the last assistant message. */
  text_snippet: string;
  /** Count of ToolPart parts whose state.status is "completed". */
  tool_calls_completed: number;
  /** Completed tool calls that can mutate the workspace. */
  mutating_tool_calls: number;
  /** Distinct file paths touched by completed mutating tool calls. */
  files_touched: string[];
  /** Tool name of the last ToolPart whose state.status is "running" or "pending". */
  current_tool?: string;
  /** state.status of that tool part. */
  current_tool_status?: string;
  /** Milliseconds since this tool was first observed in flight in this process (a floor estimate). */
  current_tool_elapsed_ms?: number;
}

export interface TaskStatusResult {
  task_id: string;
  status: TaskStatus;
  error?: string;
  progress?: TaskProgress;
  usage?: ExecutionUsageSnapshot;
}

export function isTerminalTaskStatus(status: string): boolean {
  return ["completed", "failed", "empty", "cancelled", "error"].includes(status);
}

const TEXT_SNIPPET_MAX_LENGTH = 500;

/**
 * Tools that can change the workspace. Verified against the live tool catalog
 * (`client.tool.ids()` on opencode 1.18.18): the patch tool is `apply_patch`,
 * and there is no `list` tool. `task` delegates to a subagent, which can write
 * through any of the others.
 */
const MUTATING_TOOLS = new Set(["write", "edit", "apply_patch", "bash", "task"]);

/**
 * Whether an assistant turn actually produced anything.
 *
 * A completed timestamp only says the turn ended, not that it did work: an
 * aborted or rejected turn carries a completed timestamp with no parts at all,
 * which is byte-for-byte indistinguishable from a task that succeeded quietly.
 */
export function hasWork(parts: readonly TaskObservationPart[]): boolean {
  for (const part of parts) {
    if (part.type === "tool") return true;
    if (part.type === "text" && typeof part.text === "string" && part.text.trim() !== "") {
      return true;
    }
  }
  return false;
}

/**
 * How long an idle session may stay without any assistant message before the
 * task is considered dead (e.g. the fire-and-forget prompt was rejected).
 */
export const PENDING_STALL_MS = 15_000;

/** Message returned alongside the `cancelled` status, shared by status and result. */
export const CANCELLED_TASK_MESSAGE =
  "the task was cancelled via opencode_cancel_task; any output below is whatever the agent produced before the abort";

/** Message returned alongside the `empty` status, shared by status and result. */
export const EMPTY_TURN_MESSAGE =
  "the session finished without producing any text or tool calls; the prompt was likely rejected or the turn was aborted";

const UNSCOPED_PROGRESS_SCOPE = "unscoped";
const currentToolFirstSeen = new Map<string, number>();

function progressElapsedKey(scope: string, identity: string): string {
  return `${scope}::${identity}`;
}

function pruneProgressElapsed(scope: string, keepKey?: string): void {
  const prefix = `${scope}::`;
  for (const key of currentToolFirstSeen.keys()) {
    if (key === keepKey) continue;
    if (key.startsWith(prefix)) currentToolFirstSeen.delete(key);
  }
}

/** Forget the in-flight tool clock for a scope (run or task id). */
export function clearProgressElapsed(scope: string): void {
  pruneProgressElapsed(scope);
}

function toolStatus(part: TaskObservationPart): string | undefined {
  const status = part.state?.status;
  return typeof status === "string" ? status : undefined;
}

function toolInput(part: TaskObservationPart): Record<string, unknown> | undefined {
  return part.state?.input;
}

/**
 * The workspace path a completed tool call wrote to, if it names one.
 *
 * Verified against a live server: `write` and `edit` carry the path as
 * `state.input.filePath`; `bash` carries only `command`, so it counts as
 * mutating without contributing a path.
 */
function touchedFilePath(input: Record<string, unknown> | undefined): string | undefined {
  const filePath = input?.filePath;
  return typeof filePath === "string" && filePath !== "" ? filePath : undefined;
}

/**
 * Build a TaskProgress summary.
 *
 * `latest` is the current assistant turn — it drives the text snippet and the
 * in-flight tool. `whole` is every assistant part in the session and drives the
 * side-effect evidence, because an agent's edits land in earlier turns while
 * the final turn is usually just "DONE". Reading evidence off the last message
 * alone reports `files_touched: []` for a task that rewrote the workspace.
 *
 * `scope` (a run or task id) keys the in-process first-observation clock behind
 * `current_tool_elapsed_ms`. The wire carries no tool-start timestamp, so the
 * elapsed value is a floor estimate: zero on first observation, then growing.
 */
export function buildProgress(
  latest: readonly TaskObservationPart[],
  whole: readonly TaskObservationPart[] = latest,
  scope?: string,
): TaskProgress {
  let text = "";
  let currentTool: string | undefined;
  let currentToolStatus: string | undefined;
  let currentToolIdentity: string | undefined;

  for (const part of latest) {
    if (part.type === "text") {
      text += typeof part.text === "string" ? part.text : "";
      continue;
    }
    const status = toolStatus(part);
    if (part.type === "tool" && (status === "running" || status === "pending")) {
      currentTool = part.tool;
      currentToolStatus = status;
      currentToolIdentity = part.callID || part.id || part.tool;
    }
  }

  let toolCallsCompleted = 0;
  let mutatingToolCalls = 0;
  const filesTouched = new Set<string>();

  for (const part of whole) {
    if (part.type !== "tool" || toolStatus(part) !== "completed") continue;
    toolCallsCompleted++;
    if (part.tool === undefined || !MUTATING_TOOLS.has(part.tool)) continue;
    mutatingToolCalls++;
    const filePath = touchedFilePath(toolInput(part));
    if (filePath !== undefined) filesTouched.add(filePath);
  }

  let currentToolElapsedMs: number | undefined;
  const progressScope = scope ?? UNSCOPED_PROGRESS_SCOPE;
  if (currentToolIdentity !== undefined) {
    const key = progressElapsedKey(progressScope, currentToolIdentity);
    pruneProgressElapsed(progressScope, key);
    const firstSeenAt = currentToolFirstSeen.get(key);
    if (firstSeenAt === undefined) {
      currentToolFirstSeen.set(key, Date.now());
      currentToolElapsedMs = 0;
    } else {
      currentToolElapsedMs = Date.now() - firstSeenAt;
    }
  } else {
    clearProgressElapsed(progressScope);
  }

  return {
    text_snippet: text.slice(-TEXT_SNIPPET_MAX_LENGTH),
    tool_calls_completed: toolCallsCompleted,
    mutating_tool_calls: mutatingToolCalls,
    files_touched: [...filesTouched],
    current_tool: currentTool,
    current_tool_status: currentToolStatus,
    ...(currentToolElapsedMs !== undefined
      ? { current_tool_elapsed_ms: currentToolElapsedMs }
      : {}),
  };
}

/** Derive the status of a single assistant turn from its message and parts. */
export function deriveAssistantTurnStatus(
  entry: TaskObservation | undefined,
): Pick<TaskStatusResult, "status" | "error"> {
  if (!entry) return { status: "pending" };
  if (entry.info.error) return { status: "failed", error: entry.info.error.name };
  if (!entry.info.time?.completed) return { status: "running" };
  const failedTool = entry.parts.find(
    (part) => part.type === "tool" && toolStatus(part) === "error",
  );
  if (failedTool?.type === "tool" && toolStatus(failedTool) === "error")
    return { status: "failed", error: `${failedTool.tool} failed: ${failedTool.state?.error}` };
  if (!hasWork(entry.parts)) return { status: "empty", error: EMPTY_TURN_MESSAGE };
  return { status: "completed" };
}

export { sessionParts };
