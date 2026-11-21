/**
 * Infrastructure adapter: the OpenCode SDK behind the observation gateway port.
 *
 * This is the only place in the tasks module that touches the SDK client for
 * live reads; the legacy `shared/opencode-client.ts` re-exports the fetch
 * helpers until its consumers migrate.
 */
import { createOpencodeClient, type OpencodeClient } from "@opencode-ai/sdk";
import { fetchWithDeadline, getServer, sdkResponseError } from "../../servers/index.js";
import type { ResolveTaskGateway, TaskObservationGateway } from "../application/ports.js";
import type {
  TaskObservation,
  TaskObservationInfo,
  TaskObservationPart,
} from "../domain/observation.js";
import { getTask } from "./task-registry.js";

/** Fetch every assistant message (with its parts) for a session, oldest first. */
export async function fetchAssistantEntries(
  client: OpencodeClient,
  sessionId: string,
  signal?: AbortSignal,
): Promise<TaskObservation[]> {
  const res = await client.session.messages({ path: { id: sessionId }, signal });
  if (sdkResponseError(res)) throw sdkResponseError(res);
  const entries: TaskObservation[] = [];
  for (const message of res.data ?? []) {
    if (message.info.role === "assistant") {
      entries.push({
        info: message.info as unknown as TaskObservationInfo,
        parts: message.parts as unknown as TaskObservationPart[],
      });
    }
  }
  return entries;
}

/** Bind a gateway to an already-resolved SDK client. */
export function observationGatewayForClient(client: OpencodeClient): TaskObservationGateway {
  return {
    async sessionStatus(sessionId, signal) {
      const res = await client.session.status({ signal });
      if (sdkResponseError(res)) throw sdkResponseError(res);
      return res.data?.[sessionId];
    },
    assistantEntries(sessionId, signal) {
      return fetchAssistantEntries(client, sessionId, signal);
    },
  };
}

/**
 * Build an SDK client for a tracked server, resolving the task's project
 * directory the same way the legacy `clientForServer` does.
 */
export function createServerClient(
  serverId: string,
  directory?: string,
): OpencodeClient | undefined {
  const server = getServer(serverId);
  if (!server) return undefined;
  const selectedDirectory = directory ?? server.directory;
  return createOpencodeClient({
    baseUrl: server.baseUrl,
    fetch: fetchWithDeadline,
    ...(selectedDirectory ? { directory: selectedDirectory } : {}),
  });
}

/** Resolve a task to its session id and a gateway bound to its server client. */
export const resolveTaskGateway: ResolveTaskGateway = (taskId) => {
  const task = getTask(taskId);
  if (!task) return undefined;
  const client = createServerClient(task.serverId, task.directory);
  if (!client) return undefined;
  return { sessionId: task.sessionId, gateway: observationGatewayForClient(client) };
};
