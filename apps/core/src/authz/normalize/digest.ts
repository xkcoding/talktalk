// Content digests for interpreter actions (design.md D4; spec "Content digest for interpreter and
// script actions"; RC8; cross-review #6, #8): SHA-256 over the sorted list of `[key, sha256(content)]`
// for every executable input the runner will run — the script and every code-loader file, the
// `package.json` script body with its `pre`/`post` lifecycle scripts, the whole Makefile / justfile
// with the recipe and its prerequisites (read by the closed subset in recipes.ts; round 2 N7),
// `bunfig.toml` with its preloads (absent is recorded as absent; round 2 N6; a `.npmrc` or yarnrc,
// which can name a shell or a runner binary, leaves the digest null; round 2 N5),
// and, recursively, every worktree program or interpreter target those bodies run. Only worktree
// files count. Anything that cannot be resolved exactly gives `null`, which never matches a grant, so
// the action goes to the owner. Nothing is executed.
import { createHash } from "node:crypto";

import { inside } from "../paths.ts";
import { interpreterTarget, type InterpreterTarget } from "../rules/interpreters.ts";
import { bunfigPreloads } from "./bunfig.ts";
import { canonical, type NormalizeContext } from "./fs.ts";
import { readRecipes } from "./recipes.ts";
import { splitCommands } from "./split.ts";

type Entries = Map<string, string>;

const ABSENT = "absent";
/** Nested scripts (a script that runs another script, …) deeper than this are unresolved. */
const MAX_DEPTH = 4;

const sha256 = (content: Uint8Array | string): string => createHash("sha256").update(content).digest("hex");
const relative = (file: string, worktree: string): string =>
  file === worktree ? "." : file.slice(worktree.length + 1);

/** Read a required worktree file into `entries`; false when it is outside the worktree or unreadable. */
function addFile(entries: Entries, name: string, cwd: string, ctx: NormalizeContext): boolean {
  const file = canonical(name, cwd, ctx.fs);
  if (!inside(file, ctx.worktree)) return false;
  const content = ctx.fs.readFile(file);
  if (content === undefined) return false;
  entries.set(relative(file, ctx.worktree), sha256(content));
  return true;
}

/**
 * `bunfig.toml` (round 2 N6): its content, or `absent` so creating it later changes the digest, plus the
 * content of every preload it names. A bunfig the closed reader (bunfig.ts) cannot resolve is unresolved.
 */
function addBunfig(entries: Entries, cwd: string, ctx: NormalizeContext): boolean {
  const file = canonical("bunfig.toml", cwd, ctx.fs);
  if (!inside(file, ctx.worktree)) return false;
  const content = ctx.fs.readFile(file);
  entries.set(relative(file, ctx.worktree), content === undefined ? ABSENT : sha256(content));
  if (content === undefined) return true;
  const preloads = bunfigPreloads(new TextDecoder().decode(content));
  return preloads !== undefined && preloads.every((preload) => addFile(entries, preload, cwd, ctx));
}

const present = (name: string, cwd: string, ctx: NormalizeContext): boolean =>
  ctx.fs.realpath(canonical(name, cwd, ctx.fs)) !== undefined;

/** The executable inputs of one simple command inside a script body. */
function commandInputs(
  argv: readonly string[],
  cwd: string,
  ctx: NormalizeContext,
  entries: Entries,
  depth: number,
): boolean {
  const argv0 = argv[0] ?? "";
  if (argv0.includes("/")) {
    const program = canonical(argv0, cwd, ctx.fs);
    if (inside(program, ctx.worktree)) return addFile(entries, argv0, cwd, ctx);
  } else {
    // Package managers put node_modules/.bin on PATH: a bare name may be a worktree program.
    const bin = `node_modules/.bin/${argv0}`;
    if (present(bin, cwd, ctx) && !addFile(entries, bin, cwd, ctx)) return false;
  }
  const target = interpreterTarget(argv);
  return target === undefined || resolveTarget(entries, target, cwd, ctx, depth + 1);
}

/** A body is bound by its text and by the executable inputs of every command in it. */
function bodyInputs(
  key: string,
  body: string,
  cwd: string,
  ctx: NormalizeContext,
  entries: Entries,
  depth: number,
): boolean {
  entries.set(key, sha256(body));
  const commands = splitCommands(body);
  return commands !== undefined && commands.every((argv) => commandInputs(argv, cwd, ctx, entries, depth));
}

function readText(name: string, cwd: string, ctx: NormalizeContext): { file: string; text: string } | undefined {
  const file = canonical(name, cwd, ctx.fs);
  if (!inside(file, ctx.worktree)) return undefined;
  const content = ctx.fs.readFile(file);
  return content === undefined ? undefined : { file, text: new TextDecoder().decode(content) };
}

function packageScripts(text: string): Readonly<Record<string, unknown>> | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    const scripts: unknown = typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, "scripts") : undefined;
    return typeof scripts === "object" && scripts !== null ? Object.fromEntries(Object.entries(scripts)) : {};
  } catch {
    return undefined;
  }
}

/** A package script with its `pre`/`post` lifecycle scripts and the runner config that can inject code. */
function addPackageScript(
  entries: Entries,
  target: Extract<InterpreterTarget, { type: "package_script" }>,
  cwd: string,
  ctx: NormalizeContext,
  depth: number,
): boolean {
  // `.npmrc` can set script-shell / node-options, and a yarnrc names `yarnPath` and plugins (round 2
  // N5): the code that runs is not readable from the script.
  const configs = target.runner === "yarn" ? [".yarnrc.yml", ".yarnrc"] : target.runner === "bun" ? [] : [".npmrc"];
  if (configs.some((config) => present(config, cwd, ctx) || present(config, ctx.worktree, ctx))) return false;
  if (target.runner === "bun" && !addBunfig(entries, cwd, ctx)) return false;
  const pkg = readText("package.json", cwd, ctx);
  const scripts = pkg === undefined ? undefined : packageScripts(pkg.text);
  const body = scripts?.[target.name];
  if (typeof body !== "string") {
    return (
      target.fileFallback &&
      resolveTarget(entries, { type: "files", files: [target.name], runner: "bun" }, cwd, ctx, depth)
    );
  }
  for (const name of [`pre${target.name}`, target.name, `post${target.name}`]) {
    const script = scripts?.[name];
    const key = `package.json#scripts.${name}`;
    if (typeof script !== "string") entries.set(key, ABSENT);
    else if (!bodyInputs(key, script, cwd, ctx, entries, depth)) return false;
  }
  return true;
}

const RECIPE_FILES = { make: ["GNUmakefile", "makefile", "Makefile"], just: ["justfile", "Justfile", ".justfile"] };

function addRecipe(
  entries: Entries,
  target: Extract<InterpreterTarget, { type: "recipe" }>,
  cwd: string,
  ctx: NormalizeContext,
  depth: number,
): boolean {
  const names = target.file === null ? RECIPE_FILES[target.runner] : [target.file];
  const found = names.map((name) => readText(name, cwd, ctx)).find((file) => file !== undefined);
  if (found === undefined) return false;
  // Includes, a custom shell and every other syntax outside the closed reader: unresolved (#7, N7).
  const read = readRecipes(found.text, target.runner);
  if (read === undefined) return false;
  const { recipes, first } = read;
  const start = target.target ?? first;
  if (start === undefined || !recipes.has(start)) return false;
  const key = relative(found.file, ctx.worktree);
  // The whole file: variables, SHELL / `set shell`, .ONESHELL and implicit rules change what runs.
  entries.set(key, sha256(found.text));
  const pending = [start];
  const seen = new Set<string>();
  while (pending.length > 0) {
    const name = pending.pop() ?? "";
    const recipe = recipes.get(name);
    if (seen.has(name) || recipe === undefined) continue;
    seen.add(name);
    const lines = recipe.body.map((line) => line.trimStart().replace(/^[@+-]+/, ""));
    if (!bodyInputs(`${key}#${name}`, lines.join("\n"), cwd, ctx, entries, depth)) return false;
    pending.push(...recipe.deps);
  }
  return true;
}

function resolveTarget(
  entries: Entries,
  target: InterpreterTarget,
  cwd: string,
  ctx: NormalizeContext,
  depth = 0,
): boolean {
  if (depth > MAX_DEPTH) return false;
  switch (target.type) {
    case "files":
      if (target.runner === "bun" && !addBunfig(entries, cwd, ctx)) return false;
      return target.files.every((file) => addFile(entries, file, cwd, ctx));
    case "program":
      return addFile(entries, target.file, cwd, ctx);
    case "package_script":
      return addPackageScript(entries, target, cwd, ctx, depth);
    case "recipe":
      return addRecipe(entries, target, cwd, ctx, depth);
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
