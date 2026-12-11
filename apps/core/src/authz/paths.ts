// Path coverage over canonical paths (design.md D3: scope checks compare canonical paths only).

/** `path` equals `root` or lies below it. */
export function inside(path: string, root: string): boolean {
  if (root === "/") return path.startsWith("/");
  return path === root || path.startsWith(`${root}/`);
}

/** A pattern is an exact path, or `<dir>/**` for everything at or below `<dir>`. */
export function covered(path: string, patterns: readonly string[]): boolean {
  return patterns.some((pattern) =>
    pattern.endsWith("/**") ? inside(path, pattern.slice(0, -3) || "/") : path === pattern,
  );
}

/** Path segments of an absolute path. */
export const segments = (path: string): string[] => path.split("/").filter((part) => part.length > 0);
