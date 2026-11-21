/**
 * Infrastructure adapter: the OpenCode SDK behind the prompt/session gateway
 * port, plus the source-directory resolver the start use case needs.
 *
 * This is the only place in the tasks module that touches the SDK for
 * dispatching prompts, creating sessions, validating models and aborting
 * sessions; live reads (status/messages) stay in `gateway.ts`.
 */

import { randomUUID } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { resolve } from "node:path";
import type { OpencodeClient } from "@opencode-ai/sdk";
import { sdkResponseError } from "../../servers/index.js";
import type {
  DispatchIdsPort,
  PromptSessionGateway,
  ProviderCatalogEntry,
  ResolveServerGateway,
  ResolveTaskGateway,
} from "../application/dispatch-ports.js";
import { createServerClient } from "./gateway.js";
import { createMessageId } from "./message-id.js";
import { sendPromptAndClassify } from "./prompt-dispatch.js";
import { getTask } from "./task-registry.js";

/** Bind the prompt/session gateway port to an already-resolved SDK client. */
export function sessionGatewayForClient(client: OpencodeClient): PromptSessionGateway {
  return {
    async createSession(title) {
      const created = await client.session.create({ body: { title } });
      if (sdkResponseError(created)) throw sdkResponseError(created);
      return created.data?.id;
    },
    async availableModels() {
      // The legacy adapter treated an unusable catalog (error payload included)
      // as "validation unavailable", not as a hard failure; a transport throw
      // still propagates to the caller's error handling.
      const providersRes = await client.config.providers();
      const providers = providersRes.data?.providers;
      if (!providers) return undefined;
      return providers as unknown as ProviderCatalogEntry[];
    },
    dispatchPrompt({ sessionId, messageId, text, agent, model }) {
      return sendPromptAndClassify(() =>
        client.session.promptAsync({
          path: { id: sessionId },
          body: {
            messageID: messageId,
            parts: [{ type: "text", text }],
            ...(agent ? { agent } : {}),
            ...(model ? { model } : {}),
          },
        }),
      );
    },
    async abortSession(sessionId) {
      const response = await client.session.abort({ path: { id: sessionId } });
      if (
        typeof response === "object" &&
        response !== null &&
        "error" in response &&
        response.error
      ) {
        throw response.error;
      }
      return (
        typeof response === "object" &&
        response !== null &&
        "data" in response &&
        response.data === true
      );
    },
  };
}

/** Resolve a prompt/session gateway for a tracked server, or undefined. */
export const resolveServerSessionGateway: ResolveServerGateway = (serverId, directory) => {
  const client = createServerClient(serverId, directory);
  if (!client) return undefined;
  return sessionGatewayForClient(client);
};

/** Resolve a prompt/session gateway for a tracked task, or undefined. */
export const resolveTaskSessionGateway: ResolveTaskGateway = (taskId) => {
  const task = getTask(taskId);
  if (!task) return undefined;
  const client = createServerClient(task.serverId, task.directory);
  if (!client) return undefined;
  return { sessionId: task.sessionId, gateway: sessionGatewayForClient(client) };
};

/**
 * Resolve the source directory for a start dispatch, canonicalized like the
 * legacy adapter: realpath first, then a folder check that reports a distinct
 * `NOT_A_DIRECTORY` code so the use case can keep both remediation messages.
 */
export async function resolveSourceDirectory(
  serverDirectory: string | undefined,
  directory?: string,
): Promise<string> {
  const sourceDirectory = await realpath(
    resolve(serverDirectory ?? process.cwd(), directory ?? "."),
  );
  if (!(await stat(sourceDirectory)).isDirectory()) {
    const notFolder = new Error("directory is not a folder") as NodeJS.ErrnoException;
    notFolder.code = "NOT_A_DIRECTORY";
    throw notFolder;
  }
  return sourceDirectory;
}

/** Caller-supplied identifiers: OpenCode msg_ namespace plus UUID v4. */
export const dispatchIds: DispatchIdsPort = {
  messageId: createMessageId,
  taskId: randomUUID,
  runId: randomUUID,
};
