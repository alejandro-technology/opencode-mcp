/**
 * Ports of the task command use cases (start, continue, cancel).
 *
 * Everything side-effecting or environmental — the SDK prompt/session gateway,
 * the server registry, permission scopes, managed workspaces, workspace lease
 * and baseline capture, id generation and the run observers — arrives through
 * these ports; the use cases hold the frozen dispatch/rollback/cancel logic.
 * Type-only imports of public module contracts keep the payloads intact
 * without pulling foreign runtime code into this layer.
 */

import type { ServerInstance } from "../../servers/index.js";
import type {
  ExpectedChange,
  VerificationCheck,
  WorkspaceSnapshot,
} from "../../verification/domain/execution-report.js";
import type { WorkspaceMetadata } from "../../workspaces/domain/workspace-metadata.js";
import type { TaskRunRecord } from "../domain/task-run.js";
import type { TaskRepository } from "./ports.js";

/** Busy/retry classification of one fire-and-forget prompt dispatch. */
export type PromptDispatchOutcome =
  | { state: "accepted" }
  | { state: "rejected"; status: number; error: string }
  | { state: "uncertain"; status?: number; error: string };

/** A model override already split into the shape the SDK expects. */
export type ParsedModel = { providerID: string; modelID: string };

/** One entry of the server's provider/model catalog, as the SDK reports it. */
export type ProviderCatalogEntry = { id: string; models: Record<string, unknown> };

/**
 * Port: prompt/session operations against one OpenCode server or task,
 * bound to a concrete SDK client by the infrastructure adapter.
 */
export interface PromptSessionGateway {
  /** Create a session; undefined when the response carries no id. Throws on SDK errors. */
  createSession(title: string): Promise<string | undefined>;
  /** The provider catalog, or undefined when the server exposes none. Throws on SDK errors. */
  availableModels(): Promise<ProviderCatalogEntry[] | undefined>;
  /** Fire-and-forget prompt dispatch, classified as accepted/rejected/uncertain. */
  dispatchPrompt(input: {
    sessionId: string;
    messageId: string;
    text: string;
    agent?: string;
    model?: ParsedModel;
  }): Promise<PromptDispatchOutcome>;
  /** Abort a session; true only when OpenCode confirms. Throws on SDK errors. */
  abortSession(sessionId: string): Promise<boolean>;
}

/** Resolve a prompt/session gateway bound to a tracked server's client. */
export type ResolveServerGateway = (
  serverId: string,
  directory?: string,
) => PromptSessionGateway | undefined;

/** Resolve a prompt/session gateway bound to a tracked task's client. */
export type ResolveTaskGateway = (
  taskId: string,
) => { sessionId: string; gateway: PromptSessionGateway } | undefined;

/** Port: the tracked-server reader (launch directory, permission policy). */
export interface ServerReaderPort {
  getServer(serverId: string): ServerInstance | undefined;
}

/** Port: permission scope registration for sessions created outside worktrees. */
export interface PermissionScopesPort {
  registerSession(
    serverId: string,
    directory: string,
    sessionId: string,
    policy?: ServerInstance["permissionPolicy"],
  ): void;
  unregisterSession(serverId: string, directory: string, sessionId: string): void;
}

/** Port: managed-workspace lifecycle used by start/continue dispatch. */
export interface WorkspacesDispatchPort {
  createManagedWorkspace(
    serverId: string,
    sourceDirectory: string,
    baseRef?: string,
  ): Promise<WorkspaceMetadata>;
  sharedWorkspaceMetadata(sourceDirectory: string): WorkspaceMetadata;
  /** Claim the workspace dispatch reservation; the release fn, or undefined. */
  acquireDispatch(workspaceId: string | undefined): (() => void) | undefined;
  /** Attach a session to a managed workspace; false when unavailable. */
  registerWorkspaceSession(workspaceId: string, sessionId: string): boolean;
  associateWorkspaceTask(workspaceId: string, taskId: string): boolean;
}

/**
 * Port: source-directory resolution plus the workspace lease/baseline seams
 * of the verification module. `resolveSourceDirectory` throws:
 * - `code: "ENOENT" | "ENOTDIR"` when the directory does not exist,
 * - `code: "NOT_A_DIRECTORY"` when it resolves to a non-folder,
 * - anything else (ELOOP etc.) verbatim for the caller to surface as an error.
 */
export interface WorkspaceVerificationPort {
  resolveSourceDirectory(serverDirectory: string | undefined, directory?: string): Promise<string>;
  /** Reserve the workspace lease; symbol when granted, undefined when busy. */
  reserveWorkspace(workspace: string, verified: boolean): Promise<symbol | undefined>;
  releaseWorkspace(lease: symbol): void;
  captureBaseline(workspace: string, expectedPaths?: string[]): Promise<WorkspaceSnapshot>;
}

/** Port: caller-supplied identifiers (OpenCode msg_ namespace plus UUIDs). */
export interface DispatchIdsPort {
  messageId(): string;
  taskId(): string;
  runId(): string;
}

/** Port: background run observers, wired to the tasks run-observer. */
export interface DispatchObserversPort {
  observeRun(taskId: string, runId: string): void;
  finishConfirmedCancellation(taskId: string): Promise<void>;
}

/** Runtime resources a fresh run carries until the registry/observer take over. */
export interface ProvisionedRun extends TaskRunRecord {
  baseline?: WorkspaceSnapshot;
  workspaceLease?: symbol;
  controller?: AbortController;
}

/** Ports of the start use case. */
export interface StartTaskPorts {
  registry: TaskRepository;
  servers: ServerReaderPort & { resolveGateway: ResolveServerGateway };
  permissions: PermissionScopesPort;
  workspaces: WorkspacesDispatchPort;
  verification: WorkspaceVerificationPort;
  ids: DispatchIdsPort;
  observers: Pick<DispatchObserversPort, "observeRun">;
}

/** Ports of the continue use case. */
export interface ContinueTaskPorts {
  registry: Pick<
    TaskRepository,
    "get" | "reserveDispatch" | "releaseDispatch" | "acceptRun" | "snapshotDispatch" | "rollbackRun"
  >;
  resolveTaskGateway: ResolveTaskGateway;
  workspaces: Pick<WorkspacesDispatchPort, "acquireDispatch">;
  verification: Pick<
    WorkspaceVerificationPort,
    "reserveWorkspace" | "releaseWorkspace" | "captureBaseline"
  >;
  ids: DispatchIdsPort;
  observers: Pick<DispatchObserversPort, "observeRun">;
}

/** Ports of the cancel use case. */
export interface CancelTaskPorts {
  registry: Pick<TaskRepository, "get" | "markCancelled" | "reserveDispatch" | "releaseDispatch">;
  resolveTaskGateway: ResolveTaskGateway;
  observers: Pick<DispatchObserversPort, "finishConfirmedCancellation">;
}

export type StartTaskInput = {
  server_id: string;
  prompt: string;
  directory?: string;
  workspace_mode?: "shared" | "worktree";
  base_ref?: string;
  agent?: string;
  model?: string;
  expected_changes?: ExpectedChange[];
  checks?: VerificationCheck[];
};

export type ContinueTaskInput = {
  task_id: string;
  prompt: string;
  agent?: string;
  model?: string;
  expected_changes?: ExpectedChange[];
  checks?: VerificationCheck[];
};

export type CancelTaskInput = {
  task_id: string;
};
