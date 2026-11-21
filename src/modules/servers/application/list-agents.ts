/**
 * Use case: list an OpenCode server's agents, providers and quota data.
 *
 * The project directory is canonicalized through a port (fs), the client is
 * created through a port (SDK), and usage/quota data arrives from the usage
 * module's public contracts behind a port. This layer only shapes the payload.
 */

import type { GoPlanId, ModelQuota, RollingUsageSummary, UsageLimits } from "../../usage/index.js";
import type {
  AgentDescriptor,
  AgentSummary,
  AgentsClient,
  Allowance,
  DirectoryResolution,
  ListAgentsInput,
  ListAgentsOutcome,
  ListAgentsPayload,
  ModelSummary,
  ProviderDescriptor,
  ProviderSummary,
  QuotaSnapshot,
} from "../domain/agents.js";
import type { ServerInstance } from "../domain/server.js";

// The Go status payload names the plan "go-plus"; the catalog's monthly_usage
// keys are camel-cased the same way the snapshot stores them.
const PLAN_KEY: Record<GoPlanId, "go" | "goPlus" | "goTeams"> = {
  go: "go",
  "go-plus": "goPlus",
  "go-teams": "goTeams",
};

const FIVE_HOURS_MS = 5 * 3600 * 1000;
const SEVEN_DAYS_MS = 7 * 24 * 3600 * 1000;

export interface ListAgentsUsagePort {
  getLimits: () => Promise<UsageLimits | null>;
  quotaByModelId: (limits: UsageLimits) => Map<string, ModelQuota>;
  getRollingUsageSummary: (windowMs: number) => RollingUsageSummary;
}

export interface ListAgentsPorts {
  registry: { get: (serverId: string) => ServerInstance | undefined };
  directories: {
    resolve: (
      baseDirectory: string | undefined,
      requested: string | undefined,
    ) => Promise<DirectoryResolution>;
  };
  clients: { create: (serverId: string, directory: string) => AgentsClient | undefined };
  usage: ListAgentsUsagePort;
}

function isNativeAgent(agent: AgentDescriptor): boolean {
  return agent.native ?? agent.builtIn ?? false;
}

function toAgentSummary(agent: AgentDescriptor): AgentSummary {
  return {
    name: agent.name,
    mode: agent.mode,
    ...(agent.description ? { description: agent.description } : {}),
    ...(agent.model ? { model: `${agent.model.providerID}/${agent.model.modelID}` } : {}),
  };
}

function modelSortScore(model: ModelSummary): number {
  const output = model.quota?.output_per_mtok;
  return output ?? Number.POSITIVE_INFINITY;
}

function toModelSummary(
  id: string,
  quota: ModelQuota | undefined,
  plan: GoPlanId | null,
): ModelSummary {
  if (!quota) return { id, quota: null };
  return {
    id,
    quota: {
      monthly_usage: plan ? (quota.monthlyUsage?.[PLAN_KEY[plan]] ?? null) : null,
      input_per_mtok: quota.inputPerMTok,
      output_per_mtok: quota.outputPerMTok,
      tier: quota.tier,
    },
  };
}

function toProviderSummary(
  provider: ProviderDescriptor,
  quotas: Map<string, ModelQuota>,
  plan: GoPlanId | null,
): ProviderSummary {
  return {
    provider: provider.id,
    name: provider.name,
    models: provider.modelIds
      .map((id) => toModelSummary(id, quotas.get(id), plan))
      .sort((a, b) => modelSortScore(a) - modelSortScore(b)),
  };
}

function toQuotaSnapshot(limits: UsageLimits | null): QuotaSnapshot | null {
  if (!limits) return null;
  return { source: limits.source, checked: limits.fetchedAt.slice(0, 10), plan: limits.plan };
}

// `meters` carries the real allowance windows (used/limit/resetsAt) when the
// Go status endpoint answered; `reason` explains their absence otherwise.
function toAllowance(limits: UsageLimits | null): Allowance | null {
  if (!limits) return null;
  return { meters: limits.allowance, reason: limits.allowanceReason };
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && "message" in error) {
    return String(error.message);
  }
  return String(error);
}

interface LocalUsage {
  five_hours: RollingUsageSummary;
  seven_days: RollingUsageSummary;
}

function collectLocalUsage(usage: ListAgentsUsagePort): {
  local_usage: LocalUsage | null;
  local_usage_reason: string | null;
} {
  try {
    const fiveHours = usage.getRollingUsageSummary(FIVE_HOURS_MS);
    const sevenDays = usage.getRollingUsageSummary(SEVEN_DAYS_MS);
    if (sevenDays.ledger_runs === 0) {
      return { local_usage: null, local_usage_reason: "no usage ledger rows in the last 7 days" };
    }
    return {
      local_usage: { five_hours: fiveHours, seven_days: sevenDays },
      local_usage_reason: null,
    };
  } catch (error) {
    return {
      local_usage: null,
      local_usage_reason: `usage ledger unavailable: ${errorMessage(error)}`,
    };
  }
}

function buildPayload(
  ports: ListAgentsPorts,
  serverId: string,
  directory: string,
  agents: AgentDescriptor[],
  providers: ProviderDescriptor[],
  defaults: Record<string, string>,
  limits: UsageLimits | null,
): ListAgentsPayload {
  const quotas = limits ? ports.usage.quotaByModelId(limits) : new Map<string, ModelQuota>();
  return {
    server_id: serverId,
    directory,
    agents: {
      native: agents.filter(isNativeAgent).map(toAgentSummary),
      custom: agents.filter((agent) => !isNativeAgent(agent)).map(toAgentSummary),
    },
    models: {
      defaults,
      quota_snapshot: toQuotaSnapshot(limits),
      allowance: toAllowance(limits),
      ...collectLocalUsage(ports.usage),
      providers: providers.map((provider) =>
        toProviderSummary(provider, quotas, limits?.plan ?? null),
      ),
    },
  };
}

export async function listAgents(
  ports: ListAgentsPorts,
  input: ListAgentsInput,
): Promise<ListAgentsOutcome> {
  const instance = ports.registry.get(input.serverId);
  if (!instance) return { status: "not_found" };

  try {
    const resolution = await ports.directories.resolve(instance.directory, input.directory);
    if (resolution.status === "not_folder") {
      return {
        status: "invalid_directory",
        directory: input.directory,
        message: `directory is not a folder; paths resolve against the server launch directory (${instance.directory})`,
      };
    }
    if (resolution.status === "missing") {
      return {
        status: "invalid_directory",
        directory: input.directory,
        message: `directory does not exist; paths resolve against the server launch directory (${instance.directory})`,
      };
    }

    const client = ports.clients.create(input.serverId, resolution.directory);
    if (!client) return { status: "not_found" };

    // getUsageLimits() reads a disk-cached snapshot (60s TTL by default,
    // OPENCODE_MCP_LIMITS_TTL_MS overrides), so a warm cache adds no network
    // round-trip and the call never throws.
    const [agentsResult, providersResult, limits] = await Promise.all([
      client.listAgents(),
      client.listProviders(),
      ports.usage.getLimits(),
    ]);

    const failure = agentsResult.error ?? providersResult.error;
    if (failure) return { status: "error", message: errorMessage(failure) };

    const allAgents = agentsResult.data ?? [];
    const providers = providersResult.data?.providers ?? [];
    const defaults = providersResult.data?.default ?? {};

    return {
      status: "ok",
      payload: buildPayload(
        ports,
        input.serverId,
        resolution.directory,
        allAgents,
        providers,
        defaults,
        limits,
      ),
    };
  } catch (error) {
    return { status: "error", message: errorMessage(error) };
  }
}
