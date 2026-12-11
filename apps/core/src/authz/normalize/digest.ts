// Content digests for interpreter actions (design.md D4; spec "Content digest for interpreter and
// script actions"; RC8): SHA-256 over the sorted list of `[key, sha256(content)]` for every worktree
// file the argv names or the runner resolves — the script file, the `package.json` script body, the
// Makefile / justfile recipe (with the recipes it depends on) and every worktree file those bodies
// name. Only worktree files count. Anything that cannot be resolved gives `null`, which never matches
// a grant, so the action goes to the owner. Nothing is executed.
import { createHash } from "node:crypto";

import { inside } from "../paths.ts";
import type { InterpreterTarget } from "../rules/interpreters.ts";
import { canonical, type NormalizeContext } from "./fs.ts";

type Entries = Map<string, string>;

const sha256 = (content: Uint8Array | string): string => createHash("sha256").update(content).digest("hex");
const relative = (file: string, worktree: string): string =>
  file === worktree ? "." : file.slice(worktree.length + 1);

/** Read a worktree file into `entries`; false when it is outside the worktree or unreadable. */
function addFile(entries: Entries, name: string, cwd: string, ctx: NormalizeContext): boolean {
  const file = canonical(name, cwd, ctx.fs);
  if (!inside(file, ctx.worktree)) return false;
  const content = ctx.fs.readFile(file);
  if (content === undefined) return false;
  entries.set(relative(file, ctx.worktree), sha256(content));
  return true;
}

/** A body is bound by its text; every worktree file it names (as a program or operand) is bound too. */
function addBody(entries: Entries, key: string, body: string, cwd: string, ctx: NormalizeContext): void {
  entries.set(key, sha256(body));
  for (const raw of body.split(/[\s;&|()<>]+/)) {
    const token = raw.replace(/^['"]|['"]$/g, "");
    if (token.length > 0 && !token.startsWith("-") && !token.includes("$") && !token.includes("://")) {
      addFile(entries, token, cwd, ctx);
    }
  }
}

function readText(name: string, cwd: string, ctx: NormalizeContext): { file: string; text: string } | undefined {
  const file = canonical(name, cwd, ctx.fs);
  if (!inside(file, ctx.worktree)) return undefined;
  const content = ctx.fs.readFile(file);
  return content === undefined ? undefined : { file, text: new TextDecoder().decode(content) };
}

function packageScript(name: string, cwd: string, ctx: NormalizeContext): string | undefined {
  const pkg = readText("package.json", cwd, ctx);
  if (pkg === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(pkg.text);
    const scripts: unknown = typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, "scripts") : undefined;
    const body: unknown = typeof scripts === "object" && scripts !== null ? Reflect.get(scripts, name) : undefined;
    return typeof body === "string" ? body : undefined;
  } catch {
    return undefined;
  }
}

interface Recipe {
  readonly header: string;
  readonly body: readonly string[];
  readonly deps: readonly string[];
}

/** Explicit rules of a Makefile / justfile: name → header line, recipe lines, prerequisites. */
function parseRecipes(text: string, runner: "make" | "just"): { recipes: Map<string, Recipe>; first?: string } {
  const recipes = new Map<string, Recipe>();
  let first: string | undefined;
  let current: { names: string[]; header: string; deps: string[]; body: string[] } | undefined;
  const flush = () => {
    for (const name of current?.names ?? []) {
      if (current !== undefined) recipes.set(name, { header: current.header, body: current.body, deps: current.deps });
    }
  };
  const rule = runner === "make" ? /^([^\s:#=][^:=]*?)\s*::?(?!=)(.*)$/ : /^@?([A-Za-z_][\w-]*)[^:]*:(?!=)(.*)$/;
  for (const line of text.split("\n")) {
    const indented = runner === "make" ? line.startsWith("\t") : /^[ \t]/.test(line);
    if (indented && current !== undefined) {
      current.body.push(line);
      continue;
    }
    const match = rule.exec(line);
    if (match === null) {
      if (line.trim().length > 0) {
        flush();
        current = undefined;
      }
      continue;
    }
    flush();
    const names = (match[1] ?? "").trim().split(/\s+/);
    const deps = (match[2] ?? "").split(/[\s;]+/).filter((dep) => /^[\w./-]+$/.test(dep));
    current = { names, header: line, deps, body: [] };
    first ??= names.find((name) => !name.startsWith(".") && !name.includes("%"));
  }
  flush();
  return first === undefined ? { recipes } : { recipes, first };
}

const RECIPE_FILES = { make: ["GNUmakefile", "makefile", "Makefile"], just: ["justfile", "Justfile", ".justfile"] };

function addRecipe(
  entries: Entries,
  target: Extract<InterpreterTarget, { type: "recipe" }>,
  cwd: string,
  ctx: NormalizeContext,
): boolean {
  const names = target.file === null ? RECIPE_FILES[target.runner] : [target.file];
  const found = names.map((name) => readText(name, cwd, ctx)).find((file) => file !== undefined);
  if (found === undefined) return false;
  const { recipes, first } = parseRecipes(found.text, target.runner);
  const start = target.target ?? first;
  if (start === undefined || !recipes.has(start)) return false;
  const key = relative(found.file, ctx.worktree);
  const pending = [start];
  const seen = new Set<string>();
  while (pending.length > 0) {
    const name = pending.pop() ?? "";
    const recipe = recipes.get(name);
    if (seen.has(name) || recipe === undefined) continue;
    seen.add(name);
    addBody(entries, `${key}#${name}`, [recipe.header, ...recipe.body].join("\n"), cwd, ctx);
    pending.push(...recipe.deps);
  }
  return true;
}

function resolveTarget(entries: Entries, target: InterpreterTarget, cwd: string, ctx: NormalizeContext): boolean {
  switch (target.type) {
    case "file":
    case "program":
      return addFile(entries, target.file, cwd, ctx);
    case "package_script": {
      const body = packageScript(target.name, cwd, ctx);
      if (body !== undefined) {
        addBody(entries, `package.json#scripts.${target.name}`, body, cwd, ctx);
        return true;
      }
      return target.fileFallback && addFile(entries, target.name, cwd, ctx);
    }
    case "recipe":
      return addRecipe(entries, target, cwd, ctx);
    case "unresolvable":
      break;
  }
  return false;
}

/** `sha256:<hex>` over the code an interpreter action runs, or `null` when it cannot be resolved. */
export function contentDigest(target: InterpreterTarget, cwd: string, ctx: NormalizeContext): string | null {
  const entries: Entries = new Map();
  if (!resolveTarget(entries, target, cwd, ctx) || entries.size === 0) return null;
  const sorted = [...entries].toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `sha256:${sha256(JSON.stringify(sorted))}`;
}
