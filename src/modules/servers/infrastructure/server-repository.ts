import type { ServerRepositoryPort } from "../application/list-servers.js";
import {
  currentAdapterVersion,
  currentInstanceId,
  listRunRecords,
  listServerRecords,
  listTaskRecords,
} from "./server-registry.js";

/** DB-backed repository wired into the server listing use case. */
export const serverRepository: ServerRepositoryPort = {
  listServers: listServerRecords,
  listTasks: listTaskRecords,
  listRuns: listRunRecords,
  instanceId: currentInstanceId,
  adapterVersion: currentAdapterVersion,
};
