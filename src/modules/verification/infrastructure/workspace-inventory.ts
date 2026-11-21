import { createHash } from "node:crypto";
import type { Stats } from "node:fs";
import { lstat, readdir, readFile, readlink, realpath } from "node:fs/promises";
import path from "node:path";
import type { WorkspaceSnapshot } from "../domain/execution-report.js";
import { insideWorkspace } from "./inside-workspace.js";
import { validateRelativePath } from "./relative-path.js";

const MAX_FILES = 20_000;
const MAX_BYTES = 32 * 1024 * 1024;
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
