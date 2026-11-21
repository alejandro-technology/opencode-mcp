import { realpath, stat } from "node:fs/promises";
import { resolve } from "node:path";
import type { DirectoryResolution } from "../domain/agents.js";

/** Resolve the canonical launch root of this MCP process. */
export function resolveRootDirectory(): Promise<string> {
  return realpath(process.cwd());
}

/**
 * Canonicalize a requested project directory against the server launch
 * directory. A missing path and a file (rather than a folder) are distinct
 * outcomes; any other canonicalization failure propagates.
 */
export async function resolveProjectDirectory(
  baseDirectory: string | undefined,
  requested: string | undefined,
): Promise<DirectoryResolution> {
  try {
    const directory = await realpath(resolve(baseDirectory ?? process.cwd(), requested ?? "."));
    if (!(await stat(directory)).isDirectory()) return { status: "not_folder" };
    return { status: "ok", directory };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return { status: "missing" };
    throw error;
  }
}
