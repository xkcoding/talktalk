// Makefile / justfile reading for content digests (design.md D4; cross-review #7, round 2 N7). A closed
// subset: explicit rules whose prerequisites are plain words, tab- (make) or space-indented (just)
// recipes, plain variable assignments, comments, and the make special targets listed below. Anything
// outside it makes the whole file unresolved (digest null, owner): includes and imports, a custom
// shell or recipe prefix, code run while the file is read (`$(shell)`, `!=`, backticks, `shell()`),
// exports, PATH or MAKEFLAGS changes, inline `target: ; recipe`, pattern, suffix and `.DEFAULT` rules,
// conditionals and `define`, a target named on two rule lines, make expansions in a recipe (`$`, even
// inside quotes, which make expands first), just interpolation (`{{`), `set` and attributes.

export type RecipeRunner = "make" | "just";

export interface Recipe {
  readonly header: string;
  readonly body: readonly string[];
  readonly deps: readonly string[];
}

export interface Recipes {
  readonly recipes: ReadonlyMap<string, Recipe>;
  readonly first?: string;
}

const UNSUPPORTED: Readonly<Record<RecipeRunner, readonly RegExp[]>> = {
  make: [
    /^\s*(-?include|sinclude|export|unexport|override|private|define|endef|ifeq|ifneq|ifdef|ifndef|else|endif|vpath)\b/m,
    /^\s*(SHELL|\.SHELLFLAGS|\.RECIPEPREFIX|MAKEFLAGS|MFLAGS|GNUMAKEFLAGS|MAKEFILES|PATH|VPATH)\s*[:?+!]*=/m,
    /\$[({](shell|eval|file|guile)\b/,
    /^[^\t#].*!=/m,
  ],
  just: [/^\s*(import|mod|set|export)\b/m, /^\s*\[/m, /`/, /\bshell\s*\(/],
};

/** Make special targets that select no code; any other target starting with `.` is unresolved. */
const SPECIAL = new Set([
  ".PHONY",
  ".SILENT",
  ".IGNORE",
  ".ONESHELL",
  ".NOTPARALLEL",
  ".DELETE_ON_ERROR",
  ".PRECIOUS",
  ".SECONDARY",
  ".INTERMEDIATE",
  ".POSIX",
]);
const RULE: Readonly<Record<RecipeRunner, RegExp>> = {
  make: /^([^\s:#=][^:=]*?)\s*::?(?!=)(.*)$/,
  just: /^@?([A-Za-z_][\w-]*)[^:]*:(?!=)(.*)$/,
};
const PLAIN = /^[\w./-]+$/;

/** A recipe line this reader cannot bind: make expands `$` first, just expands `{{ }}`. */
const expands = (line: string, runner: RecipeRunner): boolean =>
  runner === "make" ? line.includes("$") : line.includes("{{");

/** The explicit rules of a Makefile / justfile, or `undefined` when the file is outside the subset. */
export function readRecipes(text: string, runner: RecipeRunner): Recipes | undefined {
  if (UNSUPPORTED[runner].some((pattern) => pattern.test(text))) return undefined;
  const recipes = new Map<string, Recipe>();
  const named = new Set<string>();
  let first: string | undefined;
  let current: { names: string[]; header: string; deps: string[]; body: string[] } | undefined;
  const flush = () => {
    for (const name of current?.names ?? []) {
      if (current !== undefined) recipes.set(name, { header: current.header, body: current.body, deps: current.deps });
    }
  };
  for (const line of text.split("\n")) {
    const indented = runner === "make" ? line.startsWith("\t") : /^[ \t]/.test(line);
    if (indented && current !== undefined) {
      if (expands(line, runner)) return undefined;
      current.body.push(line);
      continue;
    }
    const match = RULE[runner].exec(line);
    if (match === null) {
      if (line.trim().length > 0) {
        flush();
        current = undefined;
      }
      continue;
    }
    flush();
    const names = (match[1] ?? "").trim().split(/\s+/);
    const rest = (match[2] ?? "").replace(/#.*$/, "");
    if (runner === "make" && rest.includes(";")) return undefined;
    const deps = rest.split(/\s+/).filter((dep) => dep.length > 0 && dep !== "|");
    if (deps.some((dep) => !PLAIN.test(dep))) return undefined;
    for (const name of names) {
      if (SPECIAL.has(name)) continue;
      if (!PLAIN.test(name) || name.startsWith(".") || named.has(name)) return undefined;
      named.add(name);
    }
    current = { names, header: line, deps, body: [] };
    first ??= names.find((name) => !name.startsWith("."));
  }
  flush();
  return first === undefined ? { recipes } : { recipes, first };
}
