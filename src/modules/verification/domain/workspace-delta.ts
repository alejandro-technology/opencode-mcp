import type { ExpectedChange, FileChange, WorkspaceSnapshot } from "./execution-report.js";

export function compareWorkspace(
  before: WorkspaceSnapshot,
  after: WorkspaceSnapshot,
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

export function missingExpectedChanges(
  changes: FileChange[],
  expected: ExpectedChange[],
): ExpectedChange[] {
  return expected.filter(
    (item) => !changes.some((actual) => actual.path === item.path && actual.change === item.change),
  );
}
