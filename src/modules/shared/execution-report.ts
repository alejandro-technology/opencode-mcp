import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import type { Stats } from "node:fs";
import { lstat, readdir, readFile, readlink, realpath } from "node:fs/promises";
import path from "node:path";
import { getInstanceId, getRawDb, isInstanceAlive, withImmediateTx } from "./db/index.js";

export type ExpectedChange = { path: string; change: "created" | "modified" | "deleted" };
export type VerificationCheck = {
  executable: string;
  argv: string[];
  cwd?: string;
  timeout_ms?: number;
};
export type WorkspaceSnapshot = { root: string; files: Map<string, string> };
export type FileChange = ExpectedChange & { evidence: "workspace_delta" };
export type VerificationState =
  | "not_requested"
  | "pending"
  | "running"
  | "passed"
  | "failed"
  | "unavailable"
  | "cancelled";
export type CheckResult = {
  executable: string;
  argv: string[];
  exit_code: number | null;
  signal: NodeJS.Signals | null;
  duration_ms: number;
  stdout: string;
  stderr: string;
  stdout_truncated: boolean;
  stderr_truncated: boolean;
  timed_out?: boolean;
  termination_confirmed?: boolean;
  error?: string;
};
export type ExecutionReport = {
  changes: FileChange[];
  verification: { state: VerificationState; checks: CheckResult[]; execution_state?: string };
  diagnostics: string[];
  evidence: {
    source: "workspace_delta";
    inventory_scope:
      | "recursive_except_git_node_modules_and_generated_build_dirs_plus_explicit_paths"
      | "recursive_except_git_and_node_modules_plus_explicit_paths";
    complete: boolean;
    errors: string[];
    attribution: "uncertain_shared_workspace";
  };
};

const MAX_FILES = 20_000;
const MAX_BYTES = 32 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 16 * 1024;
const GENERATED_BUILD_DIRECTORIES = new Set([
  ".next",
  "dist",
  "out",
  "build",
  "target",
  "coverage",
  ".turbo",
  ".output",
]);

function insideWorkspace(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return (
    relative === "" ||
    (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  );
}

/** @internal Signal a direct check child and its descendants without invoking a shell. */
export function signalCheckProcess(
  child: Pick<ChildProcess, "pid" | "kill">,
  force: boolean,
  platform = process.platform,
  spawnKiller: typeof spawn = spawn,
): Promise<boolean> {
  const signalName = force ? "SIGKILL" : "SIGTERM";
  const childPid = child.pid;
  if (platform === "win32" && childPid) {
    return new Promise((resolve) => {
      const killer = spawnKiller(
        "taskkill.exe",
        ["/PID", String(childPid), "/T", ...(force ? ["/F"] : [])],
        { shell: false, stdio: "ignore", windowsHide: true },
      );
      killer.once("error", () => {
        child.kill(signalName);
        resolve(false);
      });
      killer.once("close", (code) => resolve(code === 0));
      killer.unref();
    });
  }
  if (childPid) {
    try {
      process.kill(-childPid, signalName);
    } catch (error) {
      if (force && error instanceof Error && "code" in error && error.code === "ESRCH")
        return Promise.resolve(true);
      if (!(error instanceof Error && "code" in error && error.code === "ESRCH"))
        return Promise.resolve(false);
    }
    return force ? waitForProcessGroupExit(childPid) : Promise.resolve(true);
  }
  child.kill(signalName);
  return Promise.resolve(false);
}

const activeChecks = new WeakMap<AbortSignal, Set<Promise<boolean>>>();

/** Abort in-flight checks and wait until every check process has drained or the deadline expires. */
export async function abortAndDrainChecks(
  controller: AbortController,
  timeoutMs = 5_000,
): Promise<boolean> {
  controller.abort(new Error("workspace execution is stopping"));
  const checks = [...(activeChecks.get(controller.signal) ?? [])];
  if (checks.length === 0) return true;
  let resolveTimeout!: (drained: boolean) => void;
  const timeout = new Promise<boolean>((resolve) => {
    resolveTimeout = resolve;
  });
  const timer = setTimeout(() => resolveTimeout(false), timeoutMs);
  timer.unref?.();
  try {
    return await Promise.race([
      Promise.all(checks).then((confirmations) => confirmations.every(Boolean)),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** @internal Confirm process-group termination, with an injectable state probe for tests. */
export async function waitForProcessGroupExit(
  pid: number,
  timeoutMs = 2_000,
  readStates: (groupId: number) => Promise<string[] | undefined> = processGroupStates,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      process.kill(-pid, 0);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ESRCH") return true;
      const states = await readStates(pid);
      if (
        states &&
        (states.length === 0 ||
          states.every((state) => state.startsWith("Z") || state.startsWith("X")))
      )
        return true;
      return false;
    }
    const states = await readStates(pid);
    if (
      states &&
      states.length > 0 &&
      states.every((state) => state.startsWith("Z") || state.startsWith("X"))
    )
      return true;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return false;
}

/** @internal Read process-group states, with an injectable spawner for failure-path tests. */
export async function processGroupStates(
  groupId: number,
  spawnProcess: typeof spawn = spawn,
): Promise<string[] | undefined> {
  return new Promise((resolve) => {
    const ps = spawnProcess("ps", ["-axo", "pgid=,stat="], {
      shell: false,
      stdio: ["ignore", "pipe", "ignore"],
    });
    let output = "";
    ps.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
    });
    ps.once("error", () => resolve(undefined));
    ps.once("close", (code) => {
      if (code !== 0) return resolve(undefined);
      const states = output.split("\n").flatMap((line) => {
        const [pidText, state] = line.trim().split(/\s+/);
        return Number(pidText) === groupId && state ? [state] : [];
      });
      resolve(states);
    });
  });
}

/** @internal Identify non-regular filesystem entries without reading through them. */
export function specialMarker(
  info: Pick<Stats, "isSocket" | "isFIFO" | "isCharacterDevice" | "isBlockDevice" | "mode">,
): string {
  if (info.isSocket()) return `socket:${info.mode}`;
  if (info.isFIFO()) return `fifo:${info.mode}`;
  if (info.isCharacterDevice()) return `chardev:${info.mode}`;
  if (info.isBlockDevice()) return `blockdev:${info.mode}`;
  return `special:${info.mode}`;
}

export function validateRelativePath(value: string): boolean {
  return (
    value.length > 0 &&
    !path.isAbsolute(value) &&
    !value.split(/[\\/]/).includes("..") &&
    value !== "."
  );
}

export function validateRelativeCwd(value: string): boolean {
  return value === "." || value === "" || validateRelativePath(value);
}

async function walk(
  root: string,
  dir = root,
  result = new Map<string, string>(),
  budget = { bytes: 0 },
): Promise<Map<string, string>> {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === ".git" || entry.name === "node_modules") continue;
    const full = path.join(dir, entry.name);
    const rel = path.relative(root, full);
    if (result.size >= MAX_FILES) throw new Error(`file inventory exceeded ${MAX_FILES} entries`);
    const info = await lstat(full);
    if (info.isDirectory()) {
      if (GENERATED_BUILD_DIRECTORIES.has(entry.name.toLowerCase())) continue;
      await walk(root, full, result, budget);
    } else {
      if (info.isFile() && budget.bytes + info.size > MAX_BYTES)
        throw new Error(`file inventory exceeded ${MAX_BYTES} bytes`);
      const content = info.isSymbolicLink()
        ? `symlink:${await readlink(full)}`
        : info.isFile()
          ? await readFile(full)
          : specialMarker(info);
      budget.bytes += typeof content === "string" ? Buffer.byteLength(content) : content.length;
      if (budget.bytes > MAX_BYTES) throw new Error(`file inventory exceeded ${MAX_BYTES} bytes`);
      result.set(rel, createHash("sha256").update(content).digest("hex"));
    }
  }
  return result;
}

export async function captureWorkspace(
  directory: string,
  explicitPaths: string[] = [],
): Promise<WorkspaceSnapshot> {
  const root = await realpath(directory);
  const files = await walk(root);
  let explicitBytes = 0;
  for (const relative of explicitPaths) {
    if (!validateRelativePath(relative))
      throw new Error(`invalid expected workspace path: ${relative}`);
    const full = path.resolve(root, relative);
    const info = await lstat(full).catch(() => undefined);
    if (!info || info.isDirectory()) continue;
    const alreadyInventoried = files.has(relative);
    if (info.isFile() && !alreadyInventoried && explicitBytes + info.size > MAX_BYTES)
      throw new Error(`explicit files exceeded ${MAX_BYTES} bytes`);
    let content: string | Buffer;
    if (info.isSymbolicLink()) content = `symlink:${await readlink(full)}`;
    else if (info.isFile()) {
      const canonicalFile = await realpath(full);
      if (!insideWorkspace(root, canonicalFile))
        throw new Error(`expected workspace path resolves outside the workspace: ${relative}`);
      if (!alreadyInventoried) explicitBytes += info.size;
      content = await readFile(full);
    } else content = specialMarker(info);
    files.set(relative, createHash("sha256").update(content).digest("hex"));
  }
  return { root, files };
}

export function compareWorkspace(
  before: Awaited<ReturnType<typeof captureWorkspace>>,
  after: Awaited<ReturnType<typeof captureWorkspace>>,
): FileChange[] {
  const changes: FileChange[] = [];
  for (const [file, hash] of after.files) {
    const old = before.files.get(file);
    if (old !== hash)
      changes.push({
        path: file,
        change: old === undefined ? "created" : "modified",
        evidence: "workspace_delta",
      });
  }
  for (const file of before.files.keys())
    if (!after.files.has(file))
      changes.push({ path: file, change: "deleted", evidence: "workspace_delta" });
  return changes.sort((a, b) => a.path.localeCompare(b.path));
}

export async function runCheck(
  check: VerificationCheck,
  workspace: string,
  signal?: AbortSignal,
): Promise<CheckResult> {
  const started = Date.now();
  const canonicalWorkspace = await realpath(workspace).catch(() => "");
  const cwd = check.cwd ? path.resolve(canonicalWorkspace, check.cwd) : canonicalWorkspace;
  const canonical = await realpath(cwd).catch(() => "");
  if (!canonicalWorkspace || !canonical || !insideWorkspace(canonicalWorkspace, canonical)) {
    return {
      executable: check.executable,
      argv: check.argv,
      exit_code: null,
      signal: null,
      duration_ms: Date.now() - started,
      stdout: "",
      stderr: "",
      stdout_truncated: false,
      stderr_truncated: false,
      error: "check cwd is missing or outside workspace",
    };
  }
  if (signal?.aborted) {
    return {
      executable: check.executable,
      argv: check.argv,
      exit_code: null,
      signal: null,
      duration_ms: Date.now() - started,
      stdout: "",
      stderr: "",
      stdout_truncated: false,
      stderr_truncated: false,
      error: "check cancelled",
    };
  }
  let resolveDrain!: (terminated: boolean) => void;
  const drained = new Promise<boolean>((resolve) => {
    resolveDrain = resolve;
  });
  if (signal) {
    const checks = activeChecks.get(signal) ?? new Set<Promise<boolean>>();
    checks.add(drained);
    activeChecks.set(signal, checks);
  }
  return new Promise((resolve) => {
    let stdout: Buffer<ArrayBufferLike> = Buffer.alloc(0);
    let stderr: Buffer<ArrayBufferLike> = Buffer.alloc(0);
    let stdoutTruncated = false;
    let stderrTruncated = false;
    let settled = false;
    let timedOut = false;
    let cancelled = false;
    let closeResult: { code: number | null; signal: NodeJS.Signals | null } | undefined;
    let termination: Promise<boolean> | undefined;
    const child = spawn(check.executable, check.argv, {
      cwd: canonical,
      shell: false,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const terminate = () => {
      if (termination) return;
      termination = (async () => {
        const graceful = await signalCheckProcess(child, false);
        if (graceful) {
          await new Promise((resolve) => {
            killTimer = setTimeout(resolve, 250);
            killTimer.unref?.();
          });
        }
        killTimer = undefined;
        return signalCheckProcess(child, true);
      })();
      void termination.then((confirmed) => {
        if (closeResult) finish(closeResult.code, closeResult.signal, undefined, confirmed);
      });
    };
    const append = (
      target: Buffer,
      chunk: Buffer,
      set: (value: Buffer) => void,
      truncated: () => void,
    ) => {
      const combined = Buffer.concat([target, chunk]);
      if (combined.length > MAX_OUTPUT_BYTES) truncated();
      set(combined.subarray(-MAX_OUTPUT_BYTES));
    };
    child.stdout.on("data", (chunk: Buffer) => {
      append(
        stdout,
        chunk,
        (value) => {
          stdout = value;
        },
        () => {
          stdoutTruncated = true;
        },
      );
    });
    child.stderr.on("data", (chunk: Buffer) => {
      append(
        stderr,
        chunk,
        (value) => {
          stderr = value;
        },
        () => {
          stderrTruncated = true;
        },
      );
    });
    const timer = setTimeout(() => {
      timedOut = true;
      terminate();
    }, check.timeout_ms ?? 30_000);
    const onAbort = () => {
      cancelled = true;
      terminate();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    const finish = (
      code: number | null,
      closeSignal: NodeJS.Signals | null,
      error?: Error,
      terminationConfirmed?: boolean,
    ) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(killTimer);
      killTimer = undefined;
      signal?.removeEventListener("abort", onAbort);
      if (signal) {
        const checks = activeChecks.get(signal);
        checks?.delete(drained);
        if (checks?.size === 0) activeChecks.delete(signal);
      }
      resolveDrain(terminationConfirmed !== false);
      resolve({
        executable: check.executable,
        argv: check.argv,
        exit_code: code,
        signal: closeSignal,
        duration_ms: Date.now() - started,
        stdout: stdout.toString("utf8"),
        stderr: stderr.toString("utf8"),
        stdout_truncated: stdoutTruncated,
        stderr_truncated: stderrTruncated,
        timed_out: timedOut,
        ...(terminationConfirmed === undefined
          ? {}
          : { termination_confirmed: terminationConfirmed }),
        ...(cancelled ? { error: "check cancelled" } : {}),
        ...(terminationConfirmed === false
          ? { error: "check process termination could not be confirmed" }
          : {}),
        ...(error ? { error: error.message } : {}),
      });
    };
    child.once("error", (error) => finish(null, null, error));
    child.once("close", (code, closeSignal) => {
      closeResult = { code, signal: closeSignal };
      if (termination) {
        void termination.then((confirmed) => finish(code, closeSignal, undefined, confirmed));
      } else finish(code, closeSignal);
    });
  });
}

const INSERT_BASELINE_SQL =
  "INSERT OR REPLACE INTO workspace_baselines (run_id, relative_path, sha256) VALUES (?, ?, ?)";

export function insertWorkspaceBaselineRows(runId: string, snapshot: WorkspaceSnapshot): void {
  if (snapshot.files.size === 0) return;
  const statement = getRawDb().prepare(INSERT_BASELINE_SQL);
  for (const [relativePath, sha256] of snapshot.files) statement.run(runId, relativePath, sha256);
}

export function loadWorkspaceBaseline(runId: string): WorkspaceSnapshot | undefined {
  const run = getRawDb()
    .prepare("SELECT baseline_root FROM task_runs WHERE run_id = ?")
    .get(runId) as { baseline_root: string | null } | undefined;
  if (!run || run.baseline_root === null) return undefined;
  const rows = getRawDb()
    .prepare("SELECT relative_path, sha256 FROM workspace_baselines WHERE run_id = ?")
    .all(runId) as Array<{ relative_path: string; sha256: string }>;
  const files = new Map<string, string>();
  for (const row of rows) files.set(row.relative_path, row.sha256);
  return { root: run.baseline_root, files };
}

export function deleteWorkspaceBaseline(runId: string): void {
  getRawDb().prepare("DELETE FROM workspace_baselines WHERE run_id = ?").run(runId);
}

type WorkspaceLeaseRow = {
  lease_id: string;
  workspace_root: string;
  exclusive: number;
  run_id: string | null;
  owner_instance_id: string;
};

const reservations: Array<{ root: string; exclusive: boolean; token: symbol; leaseId: string }> =
  [];

function pathsOverlap(a: string, b: string): boolean {
  return a === b || a.startsWith(`${b}${path.sep}`) || b.startsWith(`${a}${path.sep}`);
}

function runAwaitsRecovery(runId: string | null): boolean {
  if (runId === null) return false;
  const row = getRawDb()
    .prepare("SELECT dispatch_state FROM task_runs WHERE run_id = ?")
    .get(runId) as { dispatch_state: string } | undefined;
  return row?.dispatch_state === "uncertain";
}

function leaseIsLive(row: WorkspaceLeaseRow): boolean {
  return isInstanceAlive(row.owner_instance_id) || runAwaitsRecovery(row.run_id);
}

export async function reserveWorkspace(
  directory: string,
  exclusive: boolean,
  runId?: string,
): Promise<symbol | undefined> {
  const root = await realpath(directory);
  if (reservations.some((item) => pathsOverlap(root, item.root) && (exclusive || item.exclusive)))
    return undefined;

  const leaseId = globalThis.crypto.randomUUID();
  const acquired = withImmediateTx(() => {
    const rows = getRawDb()
      .prepare(
        "SELECT lease_id, workspace_root, exclusive, run_id, owner_instance_id FROM workspace_leases",
      )
      .all() as WorkspaceLeaseRow[];
    for (const row of rows) {
      if (!pathsOverlap(root, row.workspace_root)) continue;
      if (!exclusive && row.exclusive === 0) continue;
      if (leaseIsLive(row)) return false;
      getRawDb().prepare("DELETE FROM workspace_leases WHERE lease_id = ?").run(row.lease_id);
    }
    getRawDb()
      .prepare(
        "INSERT INTO workspace_leases (lease_id, workspace_root, exclusive, run_id, owner_instance_id, owner_pid, acquired_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        leaseId,
        root,
        exclusive ? 1 : 0,
        runId ?? null,
        getInstanceId(),
        process.pid,
        Date.now(),
      );
    return true;
  });
  if (!acquired) return undefined;

  const token = Symbol(root);
  reservations.push({ root, exclusive, token, leaseId });
  return token;
}

export function releaseWorkspace(token: symbol): void {
  const index = reservations.findIndex((item) => item.token === token);
  if (index < 0) return;
  const [entry] = reservations.splice(index, 1);
  withImmediateTx(() => {
    getRawDb().prepare("DELETE FROM workspace_leases WHERE lease_id = ?").run(entry.leaseId);
  });
}

const ACTIVE_EXECUTION_STATES = new Set(["pending", "running"]);

type PrunableRunRow = {
  run_id: string;
  dispatch_state: string;
  execution_state: string | null;
  report_ready: number;
  finalized_at: number | null;
  workspace_id: string | null;
};

function workspaceRetained(workspaceId: string | null): boolean {
  if (workspaceId === null) return false;
  const row = getRawDb()
    .prepare("SELECT state FROM workspaces WHERE workspace_id = ?")
    .get(workspaceId) as { state: string } | undefined;
  return row !== undefined && row.state !== "removed";
}

export function pruneTerminalTaskRuns(ttlMs: number): number {
  const cutoff = Date.now() - ttlMs;
  return withImmediateTx(() => {
    const rows = getRawDb()
      .prepare(
        "SELECT r.run_id, r.dispatch_state, r.execution_state, r.report_ready, r.finalized_at, t.workspace_id FROM task_runs r JOIN tasks t ON t.task_id = r.task_id",
      )
      .all() as PrunableRunRow[];
    const prunable = rows.filter(
      (row) =>
        row.finalized_at !== null &&
        row.finalized_at < cutoff &&
        row.dispatch_state !== "uncertain" &&
        row.report_ready === 1 &&
        !ACTIVE_EXECUTION_STATES.has(row.execution_state ?? "") &&
        !workspaceRetained(row.workspace_id),
    );
    const statement = getRawDb().prepare("DELETE FROM task_runs WHERE run_id = ?");
    for (const row of prunable) statement.run(row.run_id);
    return prunable.length;
  });
}

export async function captureReport(
  before: Awaited<ReturnType<typeof captureWorkspace>> | undefined,
  expected: ExpectedChange[],
  checks: VerificationCheck[],
  execution: string,
  signal?: AbortSignal,
  fallback?: { root?: string; baselineError?: string },
): Promise<ExecutionReport> {
  const root = before?.root ?? fallback?.root;
  const errors: string[] = [];
  let changes: FileChange[] = [];
  let missing: ExpectedChange[] = [];
  if (before) {
    try {
      changes = compareWorkspace(
        before,
        await captureWorkspace(
          before.root,
          expected.map((item) => item.path),
        ),
      );
      missing = expected.filter(
        (item) =>
          !changes.some((actual) => actual.path === item.path && actual.change === item.change),
      );
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
      changes = [];
      missing = [];
    }
  } else {
    errors.push(fallback?.baselineError ?? "workspace baseline unavailable");
  }
  const results: CheckResult[] = [];
  if (!root)
    for (const check of checks)
      results.push({
        executable: check.executable,
        argv: check.argv,
        exit_code: null,
        signal: null,
        duration_ms: 0,
        stdout: "",
        stderr: "",
        stdout_truncated: false,
        stderr_truncated: false,
        error: "workspace root unavailable",
      });
  else if (execution !== "cancelled")
    for (const check of checks) results.push(await runCheck(check, root, signal));
  const diffUsable = before !== undefined && errors.length === 0;
  const checksPassed = results.every(
    (result) => result.exit_code === 0 && result.timed_out !== true && !result.error,
  );
  const state: VerificationState =
    checks.length === 0 && expected.length === 0
      ? "not_requested"
      : execution === "cancelled" || signal?.aborted
        ? "cancelled"
        : execution !== "completed"
          ? "failed"
          : !checksPassed
            ? "failed"
            : diffUsable
              ? missing.length === 0
                ? "passed"
                : "failed"
              : results.length > 0 && (expected.length === 0 || before !== undefined)
                ? "passed"
                : "unavailable";
  return {
    changes,
    verification: { state, checks: results },
    diagnostics: [
      ...errors,
      ...(diffUsable
        ? missing.map((item) => `expected ${item.change}: ${item.path} was not observed`)
        : expected.map(
            (item) =>
              `expected ${item.change}: ${item.path} could not be verified (workspace baseline unavailable)`,
          )),
    ],
    evidence: {
      source: "workspace_delta",
      inventory_scope:
        "recursive_except_git_node_modules_and_generated_build_dirs_plus_explicit_paths",
      complete: errors.length === 0,
      errors,
      attribution: "uncertain_shared_workspace",
    },
  };
}
