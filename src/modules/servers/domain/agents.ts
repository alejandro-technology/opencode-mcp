/**
 * Pure contracts for discovering an OpenCode server's agents, providers and
 * quotas. The SDK/HTTP shapes are mapped onto these descriptors at the
 * infrastructure edge; quota types are imported as public contracts from the
 * usage module.
 */
import type { GoPlanId, ModelQuota, QuotaTier } from "../../usage/index.js";

/** An agent as reported by the OpenCode server. */
export interface AgentDescriptor {
  name: string;
  mode: string;
  description?: string;
  model?: { providerID: string; modelID: string };
  /** Current servers report the built-in flag as `native`. */
  native?: boolean;
  /** Generated-SDK spelling of the same flag. */
  builtIn?: boolean;
}

/** A provider with the ids of the models it exposes. */
export interface ProviderDescriptor {
  id: string;
  name: string;
  modelIds: string[];
}

export interface AgentsResult {
  data?: AgentDescriptor[];
  error?: unknown;
}

export interface ProvidersResult {
  data?: { providers: ProviderDescriptor[]; default: Record<string, string> };
  error?: unknown;
}

/** Minimal read surface of an OpenCode client for agent discovery. */
export interface AgentsClient {
  listAgents: () => Promise<AgentsResult>;
  listProviders: () => Promise<ProvidersResult>;
}

export interface AgentSummary {
  name: string;
  mode: string;
  description?: string;
  /** Pre-assigned model as "provider/model"; can still be overridden per task. */
  model?: string;
}

export interface ModelSummary {
  /** The model id to combine with `provider` as "provider/id". */
  id: string;
  /** OpenCode Go quota for this model, or `null` when the Go catalog lists none. */
  quota: {
    monthly_usage: number | null;
    input_per_mtok: number | null;
    output_per_mtok: number | null;
    tier: QuotaTier | null;
  } | null;
}

export interface ProviderSummary {
  provider: string;
  name: string;
  models: ModelSummary[];
}

export interface QuotaSnapshot {
  source: string;
  checked: string;
  plan: GoPlanId | null;
}

export interface Allowance {
  meters: unknown;
  reason: string | null;
}

/** Outcome of canonicalizing the requested project directory. */
export type DirectoryResolution =
  | { status: "ok"; directory: string }
  | { status: "missing" }
  | { status: "not_folder" };

export interface ListAgentsInput {
  serverId: string;
  directory?: string;
}

export interface ListAgentsPayload {
  server_id: string;
  directory: string;
  agents: {
    native: AgentSummary[];
    custom: AgentSummary[];
  };
  models: {
    defaults: Record<string, string>;
    quota_snapshot: QuotaSnapshot | null;
    allowance: Allowance | null;
    local_usage: unknown;
    local_usage_reason: string | null;
    providers: ProviderSummary[];
  };
}

export type ListAgentsOutcome =
  | { status: "ok"; payload: ListAgentsPayload }
  | { status: "not_found" }
  | { status: "invalid_directory"; directory?: string; message: string }
  | { status: "error"; message: string };

/** Structural quota row used by the summary builders. */
export type { ModelQuota };
