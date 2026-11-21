import path from "node:path";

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
