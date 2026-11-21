/**
 * Public surface of the workspaces module.
 *
 * Legacy consumers (src/index, modules/tools, modules/shared) import from
 * this facade rather than reaching into infrastructure, per the module-bound
 * guardrail. The single instances — the Git handles Map, the workspace
 * records Map — each live in exactly one infrastructure module; the wired use
 * cases live in `./composition.ts` (re-exported here), and the MCP
 * presentation is registered here without pulling legacy `shared/` code in.
 */
export {
  acquireManagedWorkspaceDispatch,
  associateManagedWorkspaceTask,
  type CleanupWorkspaceInput,
  type CleanupWorkspaceOutcome,
  cleanupWorkspace,
  createManagedWorkspace,
  managedWorkspaceTaskIds,
  registerManagedWorkspaceSession,
  releaseManagedWorkspaceCleanup,
  removeManagedWorkspace,
  reserveManagedWorkspaceCleanup,
  workspaceMetadata,
} from "./composition.js";
export type { GitRunner, GitWorkspace } from "./domain/git-workspace.js";
export { GitWorkspaceError } from "./domain/git-workspace.js";
export { sharedWorkspaceMetadata, type WorkspaceMetadata } from "./domain/workspace-metadata.js";
export {
  createGitWorkspace,
  describeGitWorkspace,
  getGitWorkspaceById,
  hydrateGitWorkspace,
  removeGitWorkspace,
  resetGitWorkspaceForTests,
} from "./infrastructure/git-worktree.js";
export {
  hydrateWorkspaceRecord,
  resetWorkspaceManagerForTests,
} from "./infrastructure/workspace-registry.js";
export {
  type CleanupWorkspaceFn,
  registerOpencodeCleanupWorkspace,
} from "./presentation/mcp/cleanup-workspace.js";
