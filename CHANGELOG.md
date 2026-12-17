# Changelog

All notable changes to this project are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Releases before `1.2.0` predate this file and are not documented here.

## [1.8.0] — 2026-12-17

Delegation chains now carry their nesting level from the process tree into
every dispatched prompt, and a terminal-depth mode stops recursion at the
configured maximum.

- **Delegation context injected into task prompts.** `opencode_start_task` and
  `opencode_continue_task` append an `[opencode-mcp delegation context]` block
  to every dispatched prompt with `delegation_depth`, `max_delegation_depth`,
  the server `chain` (marking the current server `(you)`), and explicit
  guidance: at the maximum depth the task is told `opencode_*` tools are
  disabled and to work directly; below a raised maximum it may delegate only
  if strictly necessary and never beyond the cap.
- **Depth and chain propagate through spawned servers.** Before launching an
  OpenCode server the MCP process sets `OPENCODE_MCP_DEPTH`,
  `OPENCODE_MCP_CHAIN` (ancestors plus the new server id), and the resolved
  max depth on the child process environment, which child MCP processes
  inherit. The server id is now generated before launch so it can join the
  chain; the parent's own environment is restored immediately after the
  synchronous spawn.
- **`OPENCODE_MCP_MAX_DELEGATION_DEPTH` caps nesting.** Default `1` (outer host
  at depth `0`, tasks in its spawned server at depth `1`); precedence matches
  `MCP_TOOL_TIMEOUT` (env var > CLI arg > default), invalid/non-positive values
  fall back to the default. `getDelegationDepth`, `getDelegationChain`,
  `getMaxDelegationDepth`, and `isTerminalDelegationDepth` are exported from
  the platform facade.
- **Terminal mode.** Once `delegation_depth >= max`, the MCP process registers
  no `opencode_*` tools at all and serves terminal instructions stating the
  depth, max, and chain and telling the agent to perform the task directly
  (skipping the live usage fetch). README documents the context block,
  inherited env vars, terminal behavior, and how to raise the cap.

Validation: 805 tests pass with 100% coverage; build and lint clean.

## [1.7.1] — 2026-12-17

Documentation-only release.

- **Optional agent instructions snippet in the README.** For MCP hosts that
  ignore server-provided instructions or lazy-load tool schemas, the README now
  documents an `AGENTS.md`-style `OPENCODE AGENTS PROTOCOL` block that can be
  pasted into project or global instruction files.
- **Refreshed delegation guidance.** The snippet defaults to `high-volume`
  models with explicit `provider/model` overrides, prefers small parallel
  tasks, explains `workspace_busy` lease behavior, and covers stall recovery
  and result verification.
- **mcprush badge** added to the README header.

## [1.7.0] — 2026-11-27

Every unbounded SQL path is bounded, indexed, or pushed into the database:
tool responses stop growing with the accumulated history and the hot cache
stops retaining finalized work.

- **`opencode_list_servers` is bounded and filterable.** New optional inputs:
  `limit` (integer 1..200, default 20), `since` and `until` (ISO-8601 strings,
  inclusive/exclusive bounds on `started_at`). Live servers are always
  included regardless of filters or limit (hiding a reusable server would
  break the reuse flow); stopped servers are selected newest-first within the
  remaining slots and the response stays ordered oldest-first. The payload
  gains `returned_count` and `truncated`; `total_count`/`active_count` keep
  their meaning but now come from SQL `COUNT(*)`. The in-JS aggregation that
  loaded every task row and every run row (with report/usage/result JSON
  blobs) to compute three counters is gone: per-page aggregates now run as
  `COUNT(*)`/`COUNT(DISTINCT session_id)`/`GROUP BY` queries restricted to
  the returned server ids.
- **Missing indexes added via schema migration to `user_version` 3.** SQLite
  does not auto-index foreign keys, so every task lookup by run rows, server
  lookup by tasks, run pruning by `finalized_at`, and the servers listing
  order were full scans. Migration 3 creates `idx_task_runs_task_id`,
  `idx_tasks_server_id`, `idx_task_runs_finalized_at`, and
  `idx_servers_started_at` idempotently; a v2 database keeps every row
  (the `quota_snapshots` drop is now gated behind pre-v2 upgrades).
- **Run pruning filters live in SQL.** `pruneTerminalTaskRuns` scanned the
  whole `task_runs` table and queried `workspaces` once per candidate; it is
  now a single `DELETE ... WHERE run_id IN (SELECT ...)` preserving the exact
  semantics (`uncertain` dispatch, failed checks, retained workspaces).
- **The task hot cache evicts finalized work.** The in-memory task map never
  dropped anything, so after a restart the shutdown drain hydrated every task
  ever recorded (including sibling processes') with all their JSON blobs.
  Tasks are evicted once finalized or cancelled with no runtime resources
  attached (controller, baseline, workspace lease) and no dispatch in
  flight; on-demand re-hydration already existed. A `WeakRef` registry keeps
  externally-held stale records in sync on continuation, and dead references
  are dropped.

## [1.6.0] — 2026-11-27

The codebase is restructured into a modular layered architecture, all 13
findings of the end-to-end audit are resolved, and the workspaces/tasks
registries gain five correctness fixes.

- **Modular layered architecture.** The former two-module layout
  (`tools` + `shared`) becomes eight modules under `src/modules/` —
  `platform`, `servers`, `tasks`, `workspaces`, `verification`, `usage`,
  `presentation`, and `tools` — each layered (`domain` / `application` /
  `infrastructure` / `presentation`) with a root facade `index.ts` as its
  only public runtime surface. Modules import each other only through
  facades or `domain`/`application` contracts, and an architecture
  guardrail (`tests/architecture/module-boundaries.test.ts`) auto-discovers
  new modules and enforces the rules: no frameworks in domain/application,
  an acyclic import graph (type-only imports included), and no cross-module
  internals. `src/modules/shared/` is gone; SQLite persistence lives in
  `platform/infrastructure/persistence/sqlite/`.
- **All 13 E2E audit findings resolved** (`AUDIT-E2E.md`). Verification
  heartbeat/progress and mid-flight cancel semantics are reworked (1-4);
  the evidence inventory ignores generated build directories (5);
  `adapter_version` composes with a git build-id (11); stale legacy
  `mcp_instances` rows are pruned at open() (12); and the workspace
  inventory is socket-proof with declared checks decoupled from the
  evidence baseline (13).
- **Five workspaces/tasks correctness fixes.** `GitWorkspace` handles keep
  their identity across re-hydration (a retry after a `dirty` cleanup no
  longer fails with `not_owned`); workspace removal is finalized before
  scope cleanup so memory and the database agree; cleanup leases orphaned
  by a dead owner instance are recovered with a CAS-style claim-time owner
  stamp that never stomps a live sibling's lease; a just-created worktree
  is rolled back when its workspace row cannot persist; and task removal
  holds the workspace lease until in-flight check processes drain.
- **Real OpenCode Go quota data replaces the docs scrape.** `usage-limits.ts`
  now fetches `https://opencode.ai/console/api/go/status` (plan +
  shared-allowance meters for the 5h/week/month windows, real used/limit
  dollars with reset timestamps) and the public
  `https://opencode.ai/inference/go/v1/models` catalog (per-model
  `go.monthly_usage` per plan and real token prices per 1M tokens) instead of
  scraping a docs page that changed shape three times since it was first
  parsed. Requires the account key in `OPENCODE_GO_API_KEY` for the meters;
  without it the key falls back to the `opencode-go` credential opencode
  already stores in `~/.local/share/opencode/auth.json` (written by
  `/connect`), so a configured opencode needs no extra setup; if neither
  source has a key the per-model catalog still loads and the meters report
  what is missing.
- **`opencode_list_agents` quota contract change.** Per-model `quota` is now
  `{ monthly_usage, input_per_mtok, output_per_mtok, tier }` — the old
  `per_5h` estimate is gone. `monthly_usage` is plan-specific allowance
  dollars (`null` without a configured key or for free models); `tier` is
  derived from the real output token price (≤ $0.75/1M → `high-volume`,
  ≤ $3 → `balanced`, > $3 → `scarce`, $0 → `free`, no prices → `null`) and
  may be `null`. Models sort by output price ascending. A new
  `models.allowance` block carries the live meters (`{ meters, reason }`),
  `models.quota_snapshot` gains `plan`, and ids join the catalog by exact id
  (no slug mangling).
- **Server instructions now embed the real plan and meters** (e.g.
  `- Month: $68.85 used of $240.00 (resets …)`) with a hint to configure
  `OPENCODE_GO_API_KEY` when they are unavailable, and the tier legend is
  keyed by token price instead of the old req/5h estimates.
- The snapshot TTL drops from 24h to 60s (the meters are live numbers;
  `OPENCODE_MCP_LIMITS_TTL_MS` still overrides). DB `user_version` 2 drops
  and recreates the v1 `quota_snapshots` shape (it only holds a refetchable
  cache): `spend_budget` is replaced by `plan`, `allowance` and
  `allowance_reason`.

## [1.5.0] — 2026-11-12

Task, run, server, workspace, and usage records now live in a shared SQLite
database instead of process-local memory, implementing
`docs/sqlite-persistence-plan.md`. Because OpenCode 1.19.x spawns one MCP
process per session directory, this state was previously invisible to
sibling processes and was lost on every restart.

### Behavior changes callers must handle

- **History survives restarts.** `opencode_get_task_status` /
  `opencode_get_task_result` (including historical `run_id` retrieval) and
  `opencode_cleanup_workspace` now work after the MCP process restarts and
  across the sibling processes OpenCode spawns per session directory;
  retained worktrees are rediscovered from the durable record instead of
  reporting `workspace_not_found`.
- **Workspace leases are enforced across processes.** A verified run held a
  directory lease only inside its own process, so a second MCP process
  could mutate and verify the same directory concurrently. Overlapping
  verified runs in different processes now conflict with `workspace_busy`.
- A durably-cancelled task whose OpenCode server/session can no longer be
  resolved now reports `cancelled` from `opencode_get_task_status` /
  `opencode_get_task_result` instead of `backend_unavailable`.

### Added

- **SQLite state foundation** (`src/modules/shared/db/`): `better-sqlite3`
  under `drizzle-orm` opens a WAL database, bootstraps its schema
  idempotently (`CREATE TABLE IF NOT EXISTS` guarded by
  `PRAGMA user_version`), and registers the process in `mcp_instances`
  with heartbeats and PID-reuse protection. Location: `OPENCODE_MCP_HISTORY_DB`
  > `$XDG_STATE_HOME` > `~/.local/state/opencode-mcp/history.sqlite`.
  Writes use short synchronous `BEGIN IMMEDIATE` transactions and never
  span async I/O.
- **New tool `opencode_list_servers`**: lists every server known to this
  host — active and stopped — with base URL, port, directory, permission
  policy, owner instance, an 800 ms liveness probe, and per-server
  task/session aggregates. Server instructions now direct agents to call
  it before `opencode_start_server`, and `opencode_start_server`
  responses include `existing_active_servers`.
- **`opencode_list_agents` reports `local_usage`**: rolling 5 h and 7 d
  aggregates from the durable usage ledger (message counts, token totals,
  OpenCode-reported cost, per-model breakdown) alongside the static quota
  tiers; `local_usage_reason` explains an empty or unavailable ledger.
- **Durable managed worktrees**: worktree identity (canonical paths, base
  commit, state) persists in `workspaces`; cleanup, metadata, and removal
  re-hydrate after restarts, and conditional `active`→`cleaning`
  transitions stop two processes racing the same cleanup. All previous
  Git safety checks are preserved.
- **Durable tasks and runs**: `tasks` / `task_runs` /
  `task_dispatch_leases` are the source of truth for task registration,
  per-prompt runs, dispatch reservations (stale leases of dead processes
  are reaped), cancellation stamps, reports, cached results, and usage
  snapshots. Run baselines moved out of the JS heap into
  `workspace_baselines` rows, deleted once the report is captured.
- **Cross-process workspace leases** (`workspace_leases`): shared/exclusive
  path-overlap checks run inside `BEGIN IMMEDIATE` transactions, leases of
  dead processes are reaped, and finalized terminal runs older than a
  bounded retention window are pruned without touching active, uncertain,
  or dirty-worktree records.
- **Usage ledger and quota snapshot persistence**: run finalization
  upserts direct-message metrics into `usage_ledger` (indexed by timestamp
  for rolling-window queries); the quota snapshot persists to
  `quota_snapshots` with the JSON file cache kept as fallback.
- **Durable run finalization**: the background observer's state
  transitions (`execution_state`, report, usage, cached result) persist
  with `observer_generation` fencing so only one process finalizes a run.

### Changed

- Add `better-sqlite3` and `drizzle-orm` runtime dependencies; the test
  suite defaults to `OPENCODE_MCP_HISTORY_DB=":memory:"` so it stays
  hermetic (point the variable at a file to exercise persistence).
- README and AGENTS.md no longer describe task, server, or workspace state
  as process-local.

## [1.4.0] — 2026-11-08

Version `1.3.1` was prepared in the repository but never published to npm — its
changes are folded into this release, so npm users go directly from `1.3.0` to
`1.4.0`. On top of that, this release makes headless delegation work on
OpenCode `1.19.5`, verified against a live server.

### Behavior changes callers must handle

- **`opencode_wait_for_task` clamps timeouts at 55 s by default** (was 300 s).
  The calling host's own MCP request timeout aborts longer tool calls with
  `MCP error -32001: Request timed out` before the tool's graceful
  `timed_out` payload can be delivered (observed live at 290 s and 100 s
  waits). Returning gracefully at 55 s with `timed_out: true` always beats
  getting the transport error; agents should loop the wait instead of raising
  `timeout_ms`. `MCP_TOOL_TIMEOUT` (env var or `MCP_TOOL_TIMEOUT=<ms>` CLI
  arg) raises the clamp only when the host demonstrably tolerates longer
  requests.

### Added

- **Permission approvals for OpenCode `1.19.5`, verified live.** The headless
  permission responder now drains both surfaces: the legacy `/event` SSE
  subscription (for `1.18.x` servers) and — when the base URL is known — a 1 s
  REST drain of `GET /api/permission/request` + reply, because the `1.19.x`
  core v2 tool stack publishes permission asks only on the REST endpoint. A
  FIFO dedupe set prevents double replies, and 404s from already-resolved asks
  are swallowed.
- **Everything under the launch root is auto-approved.** Under the default
  `read-only` policy with a launch directory, the `external_directory`
  permission becomes a root-object rule (`{ "<root>/**": "allow" }`), so tasks
  scoped to any directory below the launch root touch anything inside the
  server's tree with zero permission round-trips; `read`/`edit`/`bash` deny
  globs survive the deep merge untouched.
- **Subagent (child) sessions are auto-accepted.** Permission responses route
  by server, directory, and registered session; a delegated task's subagents
  run as child sessions whose asks were previously skipped by responders bound
  to registered ids, wedging unattended tasks. A 3 s children poller closes
  the race where an ask arrives just before the child session is known.
- `opencode_start_server` accepts an optional `external_directory` input
  (`read-only` | `allow` | `deny`) with precedence tool param >
  `OPENCODE_MCP_EXTERNAL_DIR` env var > `OPENCODE_MCP_EXTERNAL_DIR=<policy>`
  CLI arg > `read-only` default. It reports its effective launch directory and
  walks to the next port when the default is taken.
- Shell permission asks are grounded by resource pattern: a bash ask whose
  patterns sit inside the launch root is approved `once`, and one outside the
  root is rejected under `read-only` (`allow`/`deny` policies unchanged).
  External reads are answered `once`, never `always`, because an `always`
  reply persists keyed by directory pattern rather than by operation.
- Tool errors now state the directory anchor: OpenCode spawns MCP processes
  per session with cwd = the session location, and `workspace.source_directory`
  in `start_task` responses is the machine-checkable truth for where a task ran.
- `docs/sqlite-persistence-plan.md` — plan for SQLite-based persistence of
  task history, server records, and retained worktrees across restarts.
- Three live-verified reports under `docs/`: task execution, MCP tool
  evaluation, and permission behavior on OpenCode `1.19.5`.

### Changed

- Declare the existing Node.js 18+ runtime requirement in package metadata.
  Document Node.js 22.18+ for development and native TypeScript smoke tests;
  CI now checks the development suite on Node.js 22 and 24.
- Shorten the README's "How it works" section while retaining execution
  reports, managed worktrees, and usage reporting. Document process-local
  state, permission policies, and the trust boundary; lead the README with the
  context-window economics of delegating to subagents.
- Clarify that the adapter targets OpenCode `1.x` (now validated against
  `1.18.34` and `1.19.5`); OpenCode 2.x compatibility is not yet supported.
  The OpenCode SDK dependency is bumped to `^1.19.5`.
- Sort the models in each `opencode_list_agents` provider entry by descending
  5h request estimate so the cheapest-to-run listings are surfaced first.
  Free/preview model ids absent from the OpenCode Go quota table now report a
  `"free"` tier with `per_5h: 3000` instead of a null quota and an `unlisted`
  tier, and Quota rows whose request cells read `Unlimited`/`Ilimitado` parse
  to unlimited estimates instead of empty. Slug indexing also matches model
  ids containing dots (dot normalized to hyphen).

### Fixed

- Delegated tasks stop wedging forever on unattended permission asks: pending
  requests are drained over REST as well as SSE, subagent asks are
  auto-accepted, and shell asks are grounded against the launch root.
- Terminal wait results propagate the run's cached failure diagnosis, so the
  reason a task failed is visible in `opencode_wait_for_task` output rather
  than only through status/result.
- All `not_found` / `invalid_directory` tool errors carry actionable messages
  that name what could not be resolved.
- The advertised version is derived from the package version with a regression
  test to catch future drift.
- Use the system temporary directory for smoke fixtures instead of a
  machine-specific path. Allow the paid smoke model to be selected with
  `OPENCODE_MCP_SMOKE_MODEL`, preserving the existing default.
- Remove references to the unregistered `delegate_task` prompt and nonexistent
  source directories; correct contributor test commands and typechecking
  guidance.
- Limit TypeScript compilation to existing source paths and exclude test
  utilities from build output and the npm package.

## [1.3.0] — 2026-10-19

### Added

- Caller-provided expected workspace changes and bounded executable checks, with additive per-run `workspace_delta` reports and verification states.
- Workspace-wide overlapping-directory leases, report-aware waits, and an independent lifecycle observer for accepted runs.
- Prompt dispatch now distinguishes definite HTTP 4xx rejection from ambiguous ACK failures. Ambiguous runs remain tracked with their writer lease held and return `dispatch_uncertain`; definite rejection rolls back only the provisional run.
- Caller message IDs use OpenCode's required `msg_` namespace; the real smoke includes a non-billable bare-UUID runtime probe.
- Bounded filesystem inventory, check output, and direct `shell: false` execution; report diagnostics disclose incomplete evidence and shared-workspace attribution uncertainty.
- Historical `run_id` status/result retrieval and cached final text/progress/report; tool getters do not execute checks again.
- Opt-in real OpenCode stdio smoke command (`pnpm smoke`) using only the exact `openai/gpt-6-luna` model, including directory-scoped permission handling and independent managed worktrees.
- Each accepted prompt has an additive `run_id` and run-history record. Explicit user-message IDs scope status, progress, and results to the active prompt; earlier assistant turns cannot appear as a pending continuation's output.
- Continuation dispatches are reserved per task, cancellation state is recorded only after an accepted abort, and accepted continuations clear prior cancellation state.
- Status and wait share terminal-state rules; `empty` and `cancelled` now finish long polls.
- SDK HTTP requests use a 30-second abort deadline; long-polling bounds each status read by the remaining total wait deadline.
- Server/task records optionally retain the canonical server working directory.
- Status, wait, and result payloads report direct assistant INFO usage with run/session snapshots, provider/model breakdowns, completeness metadata, and immutable per-run historical snapshots; missing metrics remain unknown and cost currency is unspecified.
- Optional task directories and managed detached Git worktrees bind SDK requests and per-session permission responders to the selected project. Worktree IDs/metadata appear in task history, and `opencode_cleanup_workspace` performs explicit serialized cleanup while preserving cached reports and usage.

### Fixed

- SDK response-level errors are surfaced for prompt dispatch, abort, status/message reads, and permission responses, including HTTP failures returned without throwing.
- Permission responder diagnostics go to stderr rather than MCP stdio.
- `opencode_wait_for_task` progress enrichment now shares the absolute wait deadline; a slow enrichment is aborted and returns the last observed task status/progress rather than extending the call.

## [1.2.0] — 2026-08-28

Delegated tasks could hang forever, or report `completed` after doing nothing.
Both are fixed, and the result payload now carries evidence of what a task
actually did. See `docs/incident-2026-08-21-silent-noop-tasks.md` for the full
report this release closes out.

### Behavior changes callers must handle

- `opencode_get_task_status` and `opencode_get_task_result` can now return two
  new statuses: **`empty`** and **`cancelled`**. Both were previously reported
  as `completed`. Code that switches exhaustively on task status needs a branch
  for them; code that only special-cases `completed` will now correctly stop
  treating a no-op or an aborted task as a success.
- `opencode_get_task_result` now includes a `progress` object. Previously it
  returned only `status` and `result`.
- `opencode_start_server` now reports its permission posture under
  `permissions` (`{ external_directory, auto_approved }`).

### Added

- **Permission responder for headless servers.** A headless `opencode serve`
  has no interactive approver, so any permission resolved to `ask` blocked the
  agent forever — the session stayed genuinely busy and the task neither
  completed nor failed. `opencode_start_server` now passes a permission config
  to the OpenCode server *and* subscribes to its event stream to answer every
  request.
- **`OPENCODE_MCP_EXTERNAL_DIR`** selects how the delegated agent may touch
  paths outside the directory the server was launched in. Precedence: env var >
  `OPENCODE_MCP_EXTERNAL_DIR=<policy>` CLI arg > default.
  - `read-only` (default) — reads outside the cwd are approved, writes rejected.
  - `allow` — no boundary.
  - `deny` — nothing outside the cwd is reachable.

  Inside the cwd everything is auto-approved; the caller already owns that
  directory. The config is deep-merged per permission key, so existing
  `read` / `edit` / `bash` deny globs (secrets, keys, `.env`) survive untouched.
- **Side-effect evidence in `TaskProgress`**: `mutating_tool_calls` and
  `files_touched`, collected across every assistant turn in the session.
  `completed` with an empty `files_touched` on a task whose whole purpose was
  writing files is the signal that catches a silent no-op.
- **Per-model quota annotations.** `opencode_list_agents` now returns each model
  as `{ id, quota }` with a `per_5h` estimate and a tier (`high-volume`,
  `balanced`, `scarce`), scraped from the OpenCode Go docs and cached on disk
  for 24h. A sibling `models.quota_snapshot` distinguishes "this model has no
  quota row" from "we never got the table". Overridable with
  `OPENCODE_MCP_CACHE_DIR` and `OPENCODE_MCP_LIMITS_TTL_MS`; a failed fetch
  falls back to the stale snapshot, so startup never depends on the network.

### Fixed

- **Tasks no longer hang on a permission prompt.** Previously, any task reading
  or writing a path outside the server cwd wedged indefinitely with no way for a
  caller to tell "working" from "stuck".
- **`completed` is now a work check, not a timestamp check.** An assistant turn
  that ended with no text and no tool calls reports `empty` instead of
  `completed` with an empty result. A completed timestamp says the turn ended,
  not that it did anything.
- **Evidence is collected across the whole session, not just the last turn.** An
  agent's edits land in earlier turns while the final turn is usually just
  "DONE", so reading evidence off the last message alone reported
  `files_touched: []` for a task that had rewritten the workspace.
- **Cancelled tasks report `cancelled`.** `opencode_cancel_task` now records the
  cancellation, and status derivation checks it first. An aborted session keeps
  its completed timestamp, so a deliberately killed task was previously
  indistinguishable from one that finished on its own. A cancelled task still
  returns whatever it produced before the abort, `files_touched` included.
- **The stall guard covers the empty-turn case.** `PENDING_STALL_MS` was only
  reachable when no assistant message existed at all; once any message existed —
  including an empty or aborted one — the guard was bypassed permanently.

### Notes for contributors

- The generated `@opencode-ai/sdk` types lag the running binary. Verified
  against opencode `1.18.18` with SDK `1.17.20`: the live permission event is
  `permission.asked` (the SDK declares only `permission.updated`), its kind
  arrives as `properties.permission` (the SDK says `type`), and the call id is
  nested under `properties.tool.callID` (the SDK puts it at the top level).
  Verify wire shapes against a live server before trusting a generated type — a
  mismatch here fails silently, because a permission that is never answered just
  hangs.
- Two bugs in this release passed a green unit suite and were caught only by
  running against a live server. Mocks reproduce the contract you believe in,
  not the one the system implements.

### Not addressed

- **F3** from the incident report: there is still no staleness signal on the
  `running` path. `buildProgress` reports `current_tool` and
  `current_tool_status` but no timing, so a caller has no field to compare
  across polls to tell a slow task from a wedged one.
