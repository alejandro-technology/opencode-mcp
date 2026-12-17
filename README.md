# opencode-mcp
[![CI](https://github.com/alejandro-technology/opencode-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/alejandro-technology/opencode-mcp/actions/workflows/ci.yml)
[![coverage](https://img.shields.io/badge/coverage-100%25-brightgreen)](https://github.com/alejandro-technology/opencode-mcp/blob/main/vitest.config.ts)
[![npm](https://img.shields.io/npm/v/mcp-server-opencode)](https://www.npmjs.com/package/mcp-server-opencode)
[![OpenCode MCP on mcprush](https://mcprush.com/badge/opencode-mcp/score.svg)](https://mcprush.com/to/opencode-mcp)

**Keep your lead agent lean and save tokens by delegating heavy tasks to background subagents.**

`opencode-mcp` is a Model Context Protocol (MCP) server that connects orchestrator hosts (Claude Code, Codex, Cursor, Antigravity, Pi) with [OpenCode](https://opencode.ai) subagents. Instead of polluting your orchestrator's context window with large file reads, extensive search outputs, and repetitive test runs, you delegate those tasks to isolated subagents and receive only concise, structured results.

### Why this matters (Context Window Economics)

- 🧠 **Prevent Context Rot & Bloat**: Monolithic agents suffer reasoning degradation as the context fills up. Keeping your lead agent as an orchestrator preserves high reasoning quality.
- 💰 **Slash Token Costs**: Running large exploratory reads or test-fix loops directly inside your primary (Fable/Opus, Astra/Sol) session repeatedly bills for thousands of cached tokens on every follow-up turn. Subagents run in isolated sessions using optimal models.
- ⚡ **Asynchronous Parallel Execution**: Dispatch multiple investigation or implementation tasks in parallel without blocking the orchestrator.

## Quick install

Requires **Node.js 18+** and **[OpenCode 1.x](https://opencode.ai)** installed and configured (`opencode` must be on your `PATH`, with at least one provider/model set up) — this server spawns and drives OpenCode instances.

For **Claude Code**:

```bash
claude mcp add opencode -- npx -y mcp-server-opencode
```

For **Codex**:
```bash
codex mcp add opencode -- npx -y mcp-server-opencode
```

See [Installation](#installation) for manual config, and from-source options.

## Tools

| Tool                       | Description                                                                                               |
| --------------------------- | -------------------------------------------------------------------------------------------------------- |
| `opencode_start_server`    | Start a new OpenCode server instance in the MCP process working directory                                 |
| `opencode_stop_server`     | Stop a running OpenCode server instance                                                                   |
| `opencode_list_agents`     | List agents/models available on a server instance (optional `directory` selects a project)                 |
| `opencode_start_task`      | Delegate a task to an agent by starting a new session and prompt (optional `agent` / `model` override)    |
| `opencode_continue_task`   | Send a follow-up prompt to an existing task's session for iterative back-and-forth with the subagent      |
| `opencode_cancel_task`     | Abort a running delegated task by cancelling its session                                                  |
| `opencode_cleanup_workspace` | Explicitly remove an owned Git worktree after task reports finalize; dirty worktrees require opt-in discard |
| `opencode_get_task_status` | Poll the status of a delegated task (`pending` / `running` / `completed` / `failed` / `empty` / `cancelled`); optional `include_progress` adds a partial output snippet and the currently running tool while it's still running |
| `opencode_get_task_result` | Fetch the final result of a completed task                                                                |
| `opencode_wait_for_task`   | Long-poll one or more delegated tasks until they finish (`mode: "all"` or `"any"`) or the timeout elapses; optional `include_progress` best-effort enriches unfinished tasks within the same deadline, falling back to the last observed status/progress when time runs out |

Delegation workflow and model-selection guidance are provided through the MCP server instructions. For hosts that ignore MCP server instructions or lazy-load tool schemas, you can also add the optional snippet in [Agent instructions](#agent-instructions).

## How it works
![opencode mcp architecture](./opencode-architecture.svg)

Task delegation is asynchronous: `opencode_start_task` returns a `task_id` and `run_id` without waiting, so hosts can start tasks in parallel. Tasks use the selected directory by default; managed Git worktrees are optional. Poll for status and retrieve results separately. If dispatch is uncertain, use the returned IDs to check or cancel the task instead of retrying it.

### Execution reports and caller checks

Start and continuation calls can include `expected_changes` and `checks`. Status and result responses report workspace changes, verification, diagnostics, and evidence; pass a `run_id` to retrieve a historical run. Workspace changes are best-effort evidence, since concurrent writers can make attribution uncertain.

### Shared directories and managed worktrees

Tasks run in the selected existing directory (`shared`, the default), or in an isolated managed Git worktree based on a commit. Worktrees are kept after execution; use `opencode_cleanup_workspace` with its `workspace_id` after reports are finalized. Cleanup only removes worktrees managed by this server, and dirty worktrees require explicit discard.

### Usage reporting

Status, wait, and result responses include run and session usage snapshots, with metrics broken down by provider and model. Missing metrics remain unknown rather than zero, and cost is OpenCode-reported—not an invoice total. Finalized runs retain their snapshots for historical retrieval.

Task, run, server, workspace, and usage records live in a SQLite database shared by every MCP process on the host (`OPENCODE_MCP_HISTORY_DB` overrides the location). Records survive restarts: retained worktrees are rediscovered for cleanup, and finalized runs remain retrievable by `run_id`.

## Installation

### Prerequisites

- **Node.js 18+**
- **[OpenCode 1.x](https://opencode.ai)** installed and configured (`opencode` must be on your `PATH`, with at least one provider/model set up) — this server spawns and drives OpenCode instances.

The current adapter uses the OpenCode v1 SDK/API and was validated against OpenCode `1.18.34` , `1.19.5`. OpenCode 2.x is not yet supported.

### Option 1 — npm (recommended)

The package is published as [`mcp-server-opencode`](https://www.npmjs.com/package/mcp-server-opencode). No cloning or building needed — point your MCP host at `npx`:

For **Claude Code**, one command does it:

```bash
claude mcp add opencode -- npx -y mcp-server-opencode
```

Or manually

```json
{
  "mcpServers": {
    "opencode": {
      "command": "npx",
      "args": ["-y", "mcp-server-opencode"]
    }
  }
}
```

For **Codex**, add the server to `~/.codex/config.toml`:

```toml
[mcp_servers.opencode]
command = "npx"
args = ["-y", "mcp-server-opencode"]
```

Or install it globally and use the binary directly:

```bash
npm install -g mcp-server-opencode
```

```json
{
  "mcpServers": {
    "opencode": {
      "command": "opencode-mcp"
    }
  }
}
```

### Option 2 — from source

```bash
git clone https://github.com/alejandro-technology/opencode-mcp.git
cd opencode-mcp
pnpm install
pnpm build
```

Then point your MCP host at the built entrypoint:

```json
{
  "mcpServers": {
    "opencode": {
      "command": "node",
      "args": ["/path/to/opencode-mcp/build/src/index.js"]
    }
  }
}
```

Restart your MCP host after editing the config; the `opencode_*` tools should appear in its tool list.

## Agent instructions

Some MCP hosts ignore server-provided instructions or lazy-load MCP tool schemas until a tool is explicitly requested. If you want your agent to be aware of `opencode-mcp` without forcing its use, paste the snippet below into your project or global instruction file (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, Cursor rules, Codex `AGENTS.md`, Antigravity rules, OpenCode `AGENTS.md`, etc.):

```markdown
<!-- OPENCODE AGENTS PROTOCOL-->
## Optional Delegation via `opencode-mcp`

You have optional access to the `opencode-mcp` server (`opencode_*` tools) for delegating work to asynchronous OpenCode subagents. Use it only when offloading genuinely helps—never by default when direct edits or native tools are simpler.

Where it adds value:
- **Context protection**: large codebase exploration, log analysis, or repetitive test-fix loops.
- **Parallelism & model routing**: splitting work into multiple short, independent subtasks running concurrently on `high-volume` OpenCode models.
- **Isolation**: parallel or risky edits in managed Git worktrees (`workspace_mode: "worktree"`).

Workflow & operational rules:
- **Server & discovery**: Check `opencode_list_servers` before spawning a new server (`opencode_start_server`). Run `opencode_list_agents` (passing `directory` when targeting a subproject) and always pass an explicit `model` copied verbatim as `provider/model`—omitting `model` falls back to the server default and can burn quota unexpectedly.
- **Prefer `high-volume` models**: Default strictly to `high-volume` tier models and spread parallel tasks across different `high-volume` models to distribute quota. Only escalate to `balanced`/`scarce` when explicitly requested or when a step genuinely cannot be solved on `high-volume`. If a model fails immediately with `APIError` / empty output, switch to another `high-volume` model instead of retrying the same one. Avoid `*-contributor*` models for confidential code.
- **Small parallel tasks over one large task**: Prefer decomposing work into several short, well-scoped tasks executed in parallel rather than a single monolithic task—shorter tasks stall less, stay focused, and are cheaper to recover if one fails. Assign disjoint files per parallel task and inline any shared interface contracts in each prompt.
- **Prevent recursive delegation**: Subagents inherit workspace instructions (`AGENTS.md`). Always tell delegated prompts explicitly: *"Do not call `opencode_*` tools or delegate to subagents; perform the task directly."*
- **Parallelism & leases (`workspace_busy`)**:
  - `workspace_mode: "shared"` holds an exclusive lease per directory; concurrent tasks on the same directory fail with `workspace_busy`. Queue them, target distinct directories, or use `workspace_mode: "worktree"`.
  - Multiple `worktree` tasks run in parallel on the same repo, but an active `worktree` task also blocks `shared` tasks on the source root.
  - For `worktree` or subdirectory tasks, prefer native agents (`build` / `general`) with self-contained prompts—custom `.opencode/agents/` definitions often fail to resolve outside the server root.
- **Paths & checks**: `start_task.directory` resolves relative to the server's launch directory (not your own `cwd`); check `workspace.source_directory` in the response to avoid accidental path nesting. `checks` execute directly without a shell; omit `checks[].cwd` to default to the task directory.
- **Waiting, stalls & recovery**:
  - `opencode_wait_for_task` intentionally returns early around ~55s with `timed_out: true`—loop it until terminal status, then call `opencode_get_task_result`. Use `opencode_get_task_status` only for non-blocking progress checks.
  - If a task stalls with no progress for >4–5 min, cancel it (`opencode_cancel_task`), inspect/clean up, and relaunch with another `high-volume` model or finish locally. Note that `task_id`s do not survive server restarts.
- **Harvest, verify & cleanup**:
  - Never trust the final report blindly (`expected_changes` / `changes` can be incomplete due to path-prefix mismatches or Unix sockets inside the workspace). Always verify results directly on disk (diff, typecheck, tests).
  - Managed worktrees persist until removed with `opencode_cleanup_workspace` (pass `discard_changes: true` if files were written). Even when a task fails near the end (e.g. permission error), inspect and harvest valid changes from the worktree before cleaning it up.
<!-- END OPENCODE AGENTS PROTOCOL-->

```

## Configuration

### `MCP_TOOL_TIMEOUT`

`opencode_wait_for_task` accepts a `timeout_ms` input, but it's clamped to a server-side maximum so a single call stays inside the calling host's own MCP request timeout. That maximum defaults to **55000 ms** and is configurable via `MCP_TOOL_TIMEOUT`.

The default is deliberately low: MCP hosts abort long tool requests with `MCP error -32001: Request timed out` before the tool can answer (observed on OpenCode hosts and the MCP Inspector at 100s+), so a graceful `timed_out: true` payload at 55s always beats a dead transport. Loop the wait — call `opencode_wait_for_task` again while `timed_out` is `true` — instead of raising `timeout_ms`. Raise this only when your host demonstrably tolerates longer tool requests.

`MCP_TOOL_TIMEOUT` can be set two ways:

- **Environment variable** — set it in the MCP server config:

  ```json
  {
    "mcpServers": {
      "opencode": {
        "command": "node",
        "args": ["/path/to/opencode-mcp/build/src/index.js"],
        "env": { "MCP_TOOL_TIMEOUT": "1200000" }
      }
    }
  }
  ```

- **CLI argument** — pass `MCP_TOOL_TIMEOUT=<ms>` as an extra arg to the server process:

  ```json
  {
    "mcpServers": {
      "opencode": {
        "command": "node",
        "args": [
          "/path/to/opencode-mcp/build/src/index.js",
          "MCP_TOOL_TIMEOUT=1200000"
        ]
      }
    }
  }
  ```

If both are present, the **environment variable takes precedence** over the CLI argument. Invalid or non-numeric values fall back to the 55000 ms default.

### Delegation depth

Delegated task prompts include a nesting context block appended to the caller prompt:

```
[opencode-mcp delegation context]
delegation_depth: 2
max_delegation_depth: 2
chain: server-a -> server-b (you)
You are at the maximum delegation depth (2); opencode_* tools are disabled for this task. Do not delegate to subagents or call opencode_* tools; perform the task directly.
[/opencode-mcp delegation context]
```

Depth and chain come from the process environment and are propagated automatically when a parent spawns an OpenCode server (`OPENCODE_MCP_DEPTH` and `OPENCODE_MCP_CHAIN` are internal inherited values, not host settings). The outer host process starts at depth `0`; a task dispatched to a server it spawned runs at depth `1`.

`OPENCODE_MCP_MAX_DELEGATION_DEPTH` caps the chain (default `1`). Precedence matches `MCP_TOOL_TIMEOUT`: env var > `OPENCODE_MCP_MAX_DELEGATION_DEPTH=<n>` CLI arg > default. Once an MCP process reaches `delegation_depth >= max`, it runs in **terminal mode**: it registers no `opencode_*` tools at all, and its MCP instructions tell the agent to perform the task directly instead of delegating.

Raise the cap when you want nested delegation, for example:

```json
{
  "mcpServers": {
    "opencode": {
      "command": "node",
      "args": ["/path/to/opencode-mcp/build/src/index.js"],
      "env": { "OPENCODE_MCP_MAX_DELEGATION_DEPTH": "2" }
    }
  }
}
```

### Permissions and trust

Headless tasks automatically answer permission prompts. Set `OPENCODE_MCP_EXTERNAL_DIR` to `read-only` (default), `allow`, or `deny` to control external-directory requests. An environment variable takes precedence over an `OPENCODE_MCP_EXTERNAL_DIR=<policy>` CLI argument; explicit OpenCode deny rules remain in effect.

Use this server only with trusted hosts and repositories. Git worktrees isolate source changes, **not OS permissions**: agents and caller-provided checks run as your local user, not in a security sandbox.

## Development

### Project structure

The server is a strict layered architecture. `src/index.ts` is the composition root; everything else lives in `src/modules/`, split into feature modules (`servers`, `tasks`, `workspaces`, `verification`, `usage`), a shared-kernel `platform` module, a shared `presentation` module, and the pure `tools` registry. Each module follows the same layering:

```
src/
├── index.ts                     # Composition root: server, instructions, tools, heartbeat, shutdown
└── modules/
    ├── tools/                   # Pure opencode_* tool registry (presentation wiring only)
    ├── presentation/            # Shared MCP presentation: server instructions
    ├── platform/                # Shared kernel: SQLite state, MCP result mappers, timeout clamp
    │   ├── domain/
    │   ├── infrastructure/      # config.ts + persistence/sqlite (schema, txns, heartbeats)
    │   └── presentation/        # jsonResult / jsonError mappers
    ├── servers/                 # OpenCode server lifecycle + permission responders
    ├── tasks/                   # Task delegation: dispatch, queries, run observer, registry
    ├── workspaces/              # Managed Git worktree lifecycle and cleanup
    ├── verification/            # Execution reports, baselines, leases, check runner
    └── usage/                   # Go quota status, usage ledger, snapshot cache
```

Module boundaries are enforced by a guardrail test (`tests/architecture/module-boundaries.test.ts`): domain/application layers import no frameworks, no infrastructure or presentation; cross-module imports hit only facades or domain/application contracts; the import graph stays acyclic (platform is exempt as a cycle source — its schema references other modules' domain types type-only).

Each module ships with a `*.test.ts` Vitest suite under the parallel `tests/` tree mirroring `src/`.

### Getting started

Use **Node.js 22.18+** for development and smoke tests (native TypeScript execution); CI checks Node.js 22 and 24. The published server retains its Node.js 18+ runtime requirement.

```bash
pnpm install
pnpm dev     # runs the server through the MCP Inspector (tsx, no build needed)
```

Other scripts:

```bash
pnpm test           # vitest run
pnpm test:coverage  # vitest run --coverage
pnpm lint           # biome check
pnpm lint:write     # biome check --write
pnpm build          # clean tsc build to ./build (also the source typecheck)
```

### Real OpenCode smoke tests

The opt-in smoke harness starts a real OpenCode server and removes its temporary fixtures afterward. It is not part of default CI.

```bash
pnpm smoke --message-id-only   # non-billable message-ID contract probe
pnpm smoke                     # full smoke; requires credentials and may incur model charges
```

The full smoke covers reports, usage, continuation, cancellation, isolated worktrees, and cleanup. Its default model is `openai/gpt-6-luna`; override it with an exact enabled model ID:

```bash
OPENCODE_MCP_SMOKE_MODEL=provider/model pnpm smoke
```
