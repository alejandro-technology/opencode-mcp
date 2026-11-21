import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { getDb } from "../../shared/db/index.js";
import { quotaSnapshots } from "../../shared/db/schema.js";
import type { UsageSnapshotStore } from "../application/usage-limits.js";
import type { UsageLimits } from "../domain/quota.js";

/**
 * The meters are live numbers that move with every request, so a fresh
 * snapshot is only trusted for a minute. `OPENCODE_MCP_LIMITS_TTL_MS`
 * overrides the default.
 */
const DEFAULT_TTL_MS = 60_000;
const CACHE_FILE_NAME = "usage-limits.json";
const QUOTA_SNAPSHOT_ID = "opencode-go";

/**
 * Resolve where the snapshot is persisted.
 *
 * Precedence: `OPENCODE_MCP_CACHE_DIR` > `XDG_CACHE_HOME` > `~/.cache`, always
 * under an `opencode-mcp/` subdirectory. Read lazily so tests can redirect it.
 */
export function getCachePath(): string {
  const override = process.env.OPENCODE_MCP_CACHE_DIR?.trim();
  if (override) return join(override, CACHE_FILE_NAME);

  const xdg = process.env.XDG_CACHE_HOME?.trim();
  const base = xdg ? xdg : join(homedir(), ".cache");
  return join(base, "opencode-mcp", CACHE_FILE_NAME);
}

/** Snapshot lifetime in ms; `OPENCODE_MCP_LIMITS_TTL_MS` overrides the default. */
export function getCacheTtlMs(): number {
  const raw = process.env.OPENCODE_MCP_LIMITS_TTL_MS?.trim();
  if (!raw) return DEFAULT_TTL_MS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return DEFAULT_TTL_MS;
  return parsed;
}

/** The freshest usable snapshot across the JSON file cache and the DB row. */
function readUsageSnapshot(): UsageLimits | null {
  const file = readCache();
  const db = readDbSnapshot();
  if (!db) return file;
  if (!file) return db;

  const dbFetched = Date.parse(db.fetchedAt);
  const fileFetched = Date.parse(file.fetchedAt);
  if (Number.isNaN(dbFetched)) return file;
  if (Number.isNaN(fileFetched)) return db;
  return dbFetched >= fileFetched ? db : file;
}

function readCache(): UsageLimits | null {
  try {
    const parsed = JSON.parse(readFileSync(getCachePath(), "utf8")) as UsageLimits;
    if (typeof parsed?.fetchedAt !== "string" || !Array.isArray(parsed?.models)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeUsageSnapshot(limits: UsageLimits): void {
  writeCache(limits);
  writeDbSnapshot(limits);
}

function writeCache(limits: UsageLimits): void {
  const path = getCachePath();
  try {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, `${JSON.stringify(limits, null, 2)}\n`, "utf8");
  } catch {
    // A read-only cache directory must not stop the server from starting; the
    // only cost is re-fetching on the next boot.
  }
}

function readDbSnapshot(): UsageLimits | null {
  try {
    const row = getDb()
      .select()
      .from(quotaSnapshots)
      .where(eq(quotaSnapshots.id, QUOTA_SNAPSHOT_ID))
      .get();
    if (!row || !Array.isArray(row.models)) return null;
    return {
      source: row.source,
      fetchedAt: row.fetchedAt,
      plan: row.plan ?? null,
      allowance: row.allowance ?? null,
      allowanceReason: row.allowanceReason ?? null,
      models: row.models,
    };
  } catch {
    // The DB is an optional extra cache: an unavailable database must leave
    // the JSON file path as the only persistence layer.
    return null;
  }
}

function writeDbSnapshot(limits: UsageLimits): void {
  try {
    getDb()
      .insert(quotaSnapshots)
      .values({
        id: QUOTA_SNAPSHOT_ID,
        source: limits.source,
        fetchedAt: limits.fetchedAt,
        plan: limits.plan,
        allowance: limits.allowance,
        allowanceReason: limits.allowanceReason,
        models: limits.models,
      })
      .onConflictDoUpdate({
        target: quotaSnapshots.id,
        set: {
          source: limits.source,
          fetchedAt: limits.fetchedAt,
          plan: limits.plan,
          allowance: limits.allowance,
          allowanceReason: limits.allowanceReason,
          models: limits.models,
        },
      })
      .run();
  } catch {
    // The DB is an optional extra cache: a read-only or unavailable database
    // must leave the JSON file path as the only persistence layer.
  }
}

/** The single snapshot-persistence instance wired into the application ports. */
export const usageSnapshotStore: UsageSnapshotStore = {
  read: readUsageSnapshot,
  write: writeUsageSnapshot,
};
