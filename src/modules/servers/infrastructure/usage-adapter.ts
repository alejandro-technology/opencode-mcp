import { getRollingUsageSummary, getUsageLimits, quotaByModelId } from "../../usage/index.js";
import type { ListAgentsUsagePort } from "../application/list-agents.js";

/** Usage-module public surface wired into agent listing. */
export const usageAdapter: ListAgentsUsagePort = {
  getLimits: getUsageLimits,
  quotaByModelId,
  getRollingUsageSummary,
};
