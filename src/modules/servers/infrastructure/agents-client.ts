import { type Agent, createOpencodeClient, type Provider } from "@opencode-ai/sdk";
import type { AgentDescriptor, AgentsClient, ProviderDescriptor } from "../domain/agents.js";
import { fetchWithDeadline } from "./fetch-with-deadline.js";
import { getServer } from "./server-registry.js";

function toAgentDescriptor(agent: Agent): AgentDescriptor {
  const extra = agent as Agent & { native?: boolean };
  return {
    name: agent.name,
    mode: agent.mode,
    ...(agent.description ? { description: agent.description } : {}),
    ...(agent.model
      ? { model: { providerID: agent.model.providerID, modelID: agent.model.modelID } }
      : {}),
    ...(extra.native !== undefined ? { native: extra.native } : {}),
    ...(agent.builtIn !== undefined ? { builtIn: agent.builtIn } : {}),
  };
}

function toProviderDescriptor(provider: Provider): ProviderDescriptor {
  return {
    id: provider.id,
    name: provider.name,
    modelIds: Object.keys(provider.models),
  };
}

/**
 * Build the agent-discovery surface for a tracked server, or `undefined` when
 * the id is unknown. The client is created directly from the registry handle
 * so this module never reaches into the legacy shared client.
 */
export function createAgentsClient(serverId: string, directory: string): AgentsClient | undefined {
  const server = getServer(serverId);
  if (!server) return undefined;
  const client = createOpencodeClient({
    baseUrl: server.baseUrl,
    fetch: fetchWithDeadline,
    directory,
  });
  return {
    listAgents: async () => {
      const response = await client.app.agents();
      return {
        ...(response.data ? { data: response.data.map(toAgentDescriptor) } : {}),
        ...(response.error !== undefined ? { error: response.error } : {}),
      };
    },
    listProviders: async () => {
      const response = await client.config.providers();
      return {
        ...(response.data
          ? {
              data: {
                providers: response.data.providers.map(toProviderDescriptor),
                default: response.data.default,
              },
            }
          : {}),
        ...(response.error !== undefined ? { error: response.error } : {}),
      };
    },
  };
}
