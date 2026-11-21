/**
 * Legacy SDK client helpers for tasks (Fase 6B).
 *
 * Status/progress derivation and the run observer moved to the tasks module;
 * this file keeps only the client builders and the session fetch helpers the
 * legacy start/continue/cancel adapters still need. Its derivation surface is
 * re-exported by the tasks facade (`modules/tasks/index.ts`).
 */
import {
  type AssistantMessage,
  createOpencodeClient,
  type OpencodeClient,
  type Part,
} from "@opencode-ai/sdk";
import { fetchWithDeadline, getServer } from "../servers/index.js";
import { fetchAssistantEntries, getTask } from "../tasks/index.js";

export { sdkResponseError } from "../servers/index.js";

/** Build an HTTP client for a tracked server, or undefined if the id is unknown. */
export function clientForServer(serverId: string, directory?: string): OpencodeClient | undefined {
  const server = getServer(serverId);
  if (!server) return undefined;
  const selectedDirectory = directory ?? server.directory;
  return createOpencodeClient({
    baseUrl: server.baseUrl,
    fetch: fetchWithDeadline,
    ...(selectedDirectory ? { directory: selectedDirectory } : {}),
  });
}

/** Resolve a task to its server client and session id, or undefined if unknown. */
export function clientForTask(
  taskId: string,
): { client: OpencodeClient; sessionId: string } | undefined {
  const task = getTask(taskId);
  if (!task) return undefined;
  const client = clientForServer(task.serverId, task.directory);
  if (!client) return undefined;
  return { client, sessionId: task.sessionId };
}

export interface AssistantEntry {
  info: AssistantMessage;
  parts: Part[];
}

/** Fetch every assistant message (with its parts) for a session, oldest first. */
export async function assistantEntries(
  client: OpencodeClient,
  sessionId: string,
  signal?: AbortSignal,
): Promise<AssistantEntry[]> {
  return (await fetchAssistantEntries(client, sessionId, signal)) as unknown as AssistantEntry[];
}

/** Every part the assistant emitted across the whole session, oldest first. */
export function sessionParts(entries: AssistantEntry[]): Part[] {
  return entries.flatMap((entry) => entry.parts);
}
