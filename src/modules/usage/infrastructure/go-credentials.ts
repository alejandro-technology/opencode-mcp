import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { GoCredentials } from "../application/usage-limits.js";
import { isRecord } from "./go-parsers.js";

/** Provider id under which opencode's `/connect` stores the OpenCode Go key. */
const GO_PROVIDER_ID = "opencode-go";

/**
 * The account's OpenCode Go API key, when available. Precedence: the
 * `OPENCODE_GO_API_KEY` environment variable wins over the credential opencode
 * itself stores when the user connects OpenCode Go via `/connect`. The Go
 * status endpoint authenticates with it; the model catalog is public but also
 * accepts it.
 */
export function getGoApiKey(): string | undefined {
  const fromEnv = process.env.OPENCODE_GO_API_KEY?.trim();
  if (fromEnv) return fromEnv;

  return readAuthFileKey();
}

/**
 * Resolve opencode's credential store, `~/.local/share/opencode/auth.json`.
 *
 * Precedence: `XDG_DATA_HOME` > `~/.local/share`, always under an `opencode/`
 * directory. Read lazily so tests can redirect it.
 */
export function getAuthFilePath(): string {
  const xdg = process.env.XDG_DATA_HOME?.trim();
  const base = xdg ? xdg : join(homedir(), ".local", "share");
  return join(base, "opencode", "auth.json");
}

function readAuthFileKey(): string | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(getAuthFilePath(), "utf8"));
    if (!isRecord(parsed)) return undefined;
    const entry = parsed[GO_PROVIDER_ID];
    if (typeof entry === "string") return trimmedKey(entry);
    // opencode writes API credentials as { type: "api", key }; oauth entries
    // carry tokens instead of a key, so they are not usable here.
    if (!isRecord(entry) || entry.type !== "api") return undefined;
    return typeof entry.key === "string" ? trimmedKey(entry.key) : undefined;
  } catch {
    // A missing auth.json, malformed JSON or unreadable permissions all mean
    // the same thing: no stored key; callers degrade to the unconfigured state.
    return undefined;
  }
}

function trimmedKey(value: string): string | undefined {
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

/** The single credential-lookup instance wired into the application ports. */
export const goCredentials: GoCredentials = {
  getApiKey: getGoApiKey,
};
