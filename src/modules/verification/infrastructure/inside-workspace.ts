import path from "node:path";

/** Pure containment predicate over a path already made relative to a workspace root. */
export function isRelativeInside(relative: string): boolean {
  return (
    relative === "" ||
    (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  );
}

export function insideWorkspace(root: string, candidate: string): boolean {
  return isRelativeInside(path.relative(root, candidate));
}
