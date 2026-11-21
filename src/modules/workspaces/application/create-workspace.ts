/**
 * Use case: create a managed workspace associated with a server.
 *
 * Provisioning runs entirely inside the Git adapter (worktree creation plus
 * its durable row); the use case registers the in-memory record and maps the
 * handle to the descriptor payload.
 */

import type { WorkspaceMetadata } from "../domain/workspace-metadata.js";
import { workspaceMetadataFromHandle } from "../domain/workspace-metadata.js";
import type { WorkspacePorts } from "./ports.js";

export async function createWorkspace(
  ports: WorkspacePorts,
  serverId: string,
  sourceDirectory: string,
  baseRef?: string,
): Promise<WorkspaceMetadata> {
  const handle = await ports.git.create(sourceDirectory, { baseRef, serverId });
  ports.store.register(handle, serverId);
  return workspaceMetadataFromHandle(handle, "active");
}
