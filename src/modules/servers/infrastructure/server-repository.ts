import type { ServerRepositoryPort } from "../application/list-servers.js";
import {
  currentAdapterVersion,
  currentInstanceId,
  listActiveTaskAggregates,
  listServerRecords,
  listTaskAggregates,
} from "./server-registry.js";

/** DB-backed repository wired into the server listing use case. */
export const serverRepository: ServerRepositoryPort = {
  listServers: listServerRecords,
  listTaskAggregates,
  listActiveTaskAggregates,
  instanceId: currentInstanceId,
  adapterVersion: currentAdapterVersion,
};
