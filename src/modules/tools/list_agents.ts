import { realpath, stat } from "node:fs/promises";
import { resolve } from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Agent, Provider } from "@opencode-ai/sdk";
import { z } from "zod";
import { jsonError, jsonResult } from "../shared/mcp-result.js";
import { clientForServer } from "../shared/opencode-client.js";
import { getServer } from "../shared/server-registry.js";
import {
  type GoPlanId,
  getUsageLimits,
  type ModelQuota,
  type QuotaTier,
  quotaByModelId,
  type UsageLimits,
} from "../usage/index.js";
import {
  getRollingUsageSummary,
  type RollingUsageSummary,
} from "../usage/infrastructure/usage-ledger.js";

interface AgentSummary {
  name: string;
  mode: Agent["mode"];
  description?: string;
  /** Pre-assigned model as "provider/model"; can still be overridden per task. */
  model?: string;
}

// Current opencode servers report the built-in flag as `native`; the SDK types
// still declare the older `builtIn` field, so check both.
function isNativeAgent(agent: Agent): boolean {
  return (agent as Agent & { native?: boolean }).native ?? agent.builtIn ?? false;
}

function toAgentSummary(agent: Agent): AgentSummary {
  return {
    name: agent.name,
    mode: agent.mode,
    ...(agent.description ? { description: agent.description } : {}),
    ...(agent.model ? { model: `${agent.model.providerID}/${agent.model.modelID}` } : {}),
  };
}

// The Go status payload names the plan "go-plus"; the catalog's monthly_usage
// keys are camel-cased the same way the snapshot stores them.
const PLAN_KEY: Record<GoPlanId, "go" | "goPlus" | "goTeams"> = {
  go: "go",
  "go-plus": "goPlus",
  "go-teams": "goTeams",
};

interface ModelSummary {
  /** The model id to combine with `provider` as "provider/id". */
  id: string;
  /** OpenCode Go quota for this model, or `null` when the Go catalog lists none. */
  quota: {
    /** Allowance dollars a month of typical use of this model burns on the current plan. */
    monthly_usage: number | null;
    /** Real token price, USD per 1M input tokens. */
    input_per_mtok: number | null;
    /** Real token price, USD per 1M output tokens. */
    output_per_mtok: number | null;
    tier: QuotaTier | null;
  } | null;
}

function modelSortScore(model: ModelSummary): number {
  const output = model.quota?.output_per_mtok;
  return output ?? Number.POSITIVE_INFINITY;
}

function toProviderSummary(
  provider: Provider,
  quotas: Map<string, ModelQuota>,
  plan: GoPlanId | null,
) {
  return {
    provider: provider.id,
    name: provider.name,
    models: Object.keys(provider.models)
      .map((id) => toModelSummary(id, quotas.get(id), plan))
      .sort((a, b) => modelSortScore(a) - modelSortScore(b)),
  };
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

function toQuotaSnapshot(limits: UsageLimits | null) {
  if (!limits) return null;
  return { source: limits.source, checked: limits.fetchedAt.slice(0, 10), plan: limits.plan };
}

// `meters` carries the real allowance windows (used/limit/resetsAt) when the
// Go status endpoint answered; `reason` explains their absence otherwise.
function toAllowance(limits: UsageLimits | null) {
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

const FIVE_HOURS_MS = 5 * 3600 * 1000;
const SEVEN_DAYS_MS = 7 * 24 * 3600 * 1000;

interface LocalUsage {
  five_hours: RollingUsageSummary;
  seven_days: RollingUsageSummary;
}

function collectLocalUsage(): {
  local_usage: LocalUsage | null;
  local_usage_reason: string | null;
} {
  try {
    const fiveHours = getRollingUsageSummary(FIVE_HOURS_MS);
    const sevenDays = getRollingUsageSummary(SEVEN_DAYS_MS);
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

export function registerOpencodeListAgents(server: McpServer) {
  server.registerTool(
    "opencode_list_agents",
    {
      description:
        "List agents (native and custom) and available models/providers on an OpenCode server instance",
      inputSchema: {
        server_id: z.string().describe("Id of the server instance to query"),
        directory: z
          .string()
          .optional()
          .describe("Project directory, relative to the server directory unless absolute"),
      },
    },
    async ({ server_id, directory }) => {
      const instance = getServer(server_id);
      if (!instance) {
        return jsonError({
          server_id,
          status: "not_found",
          message:
            "server_id is not registered in this MCP process; call opencode_start_server and use the server_id it returned",
        });
      }

      try {
        let projectDirectory: string;
        try {
          projectDirectory = await realpath(
            resolve(instance.directory ?? process.cwd(), directory ?? "."),
          );
          if (!(await stat(projectDirectory)).isDirectory()) {
            return jsonError({
              server_id,
              status: "invalid_directory",
              directory,
              message: `directory is not a folder; paths resolve against the server launch directory (${instance.directory})`,
            });
          }
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code === "ENOENT" || code === "ENOTDIR") {
            return jsonError({
              server_id,
              status: "invalid_directory",
              directory,
              message: `directory does not exist; paths resolve against the server launch directory (${instance.directory})`,
            });
          }
          throw error;
        }
        const client = clientForServer(server_id, projectDirectory);
        if (!client)
          return jsonError({
            server_id,
            status: "not_found",
            message:
              "server_id is not registered in this MCP process; call opencode_start_server and use the server_id it returned",
          });
        // getUsageLimits() reads a disk-cached snapshot (60s TTL by default,
        // OPENCODE_MCP_LIMITS_TTL_MS overrides), so a warm cache adds no
        // network round-trip and the call never throws.
        const [agentsResult, providersResult, limits] = await Promise.all([
          client.app.agents(),
          client.config.providers(),
          getUsageLimits(),
        ]);

        const failure = agentsResult.error ?? providersResult.error;
        if (failure) {
          return jsonError({ server_id, status: "error", message: errorMessage(failure) });
        }

        const allAgents = agentsResult.data ?? [];
        const providers = providersResult.data?.providers ?? [];
        const defaults = providersResult.data?.default ?? {};
        const quotas = limits ? quotaByModelId(limits) : new Map<string, ModelQuota>();

        return jsonResult({
          server_id,
          directory: projectDirectory,
          agents: {
            native: allAgents.filter(isNativeAgent).map(toAgentSummary),
            custom: allAgents.filter((a) => !isNativeAgent(a)).map(toAgentSummary),
          },
          models: {
            defaults,
            quota_snapshot: toQuotaSnapshot(limits),
            allowance: toAllowance(limits),
            ...collectLocalUsage(),
            providers: providers.map((provider) =>
              toProviderSummary(provider, quotas, limits?.plan ?? null),
            ),
          },
        });
      } catch (error) {
        return jsonError({ server_id, status: "error", message: errorMessage(error) });
      }
    },
  );
}
