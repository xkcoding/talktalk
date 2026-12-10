#!/usr/bin/env bun
/**
 * icons.ts — the icon source (ADR 0002 §2.4: morphicons + Lucide).
 *
 *   bun scripts/icons.ts build   write system/icons.ts from system/icons.json (+ the status glyphs in status.json)
 *   bun scripts/icons.ts check   validate icons.json; exit 1 on any error or if icons.ts is stale
 *
 * Canonical: system/icons.json (UI icons, sizes, stroke rule, morph pairs). Status glyphs stay in status.json; both
 * share ONE generated node table, so every Lucide IconNode the UI draws is copied once, from the pinned `lucide`
 * package (ISC). Generated: system/icons.ts — `type IconName` (UI icons), `type NodeName` (UI icons ∪ status
 * glyphs), `IconSize`, `STROKE_PX`, `ICONS`, `MORPHS`, `NODES`.
 *
 * check:
 *   - schema (sizes, stroke, icons, morphs; unknown fields rejected)
 *   - every icon is a CANONICAL Lucide name in the pinned lucide (aliases rejected, with the canonical name)
 *   - every morph pair names two listed icons, is declared once, and `revertMs` only on a one-way (`->`) pair
 *   - every listed icon is used: a string literal in the HeroUI prototype sources or an `icon` field in a screen's
 *     content.json; and every content.json `icon` is listed
 *   - system/icons.ts is current
 * Code-side discipline (no other icon source, no undeclared morph in code) is lint.ts: icon-source, icon-morph.
 */
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { glyphsUsed, lucideNames, type Registry } from "./status";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(ROOT, "system", "icons.json");
const OUT = join(ROOT, "system", "icons.ts");
const STATUS = join(ROOT, "system", "status.json");
const LUCIDE = join(ROOT, "node_modules", "lucide");
const USAGE_DIRS = ["prototypes/heroui/src", "prototypes/shared"];
const SCREENS = join(ROOT, "screens");

type Json = Record<string, unknown>;
type IconNode = [string, Record<string, string>][];
export type Morph = { a: string; b: string; direction: "<->" | "->"; use: string; revertMs?: number };
export type IconSet = { sizes: number[]; stroke: Record<string, number>; icons: Record<string, string>; morphs: Morph[] };

const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const strip = (o: Json) => Object.fromEntries(Object.entries(o).filter(([k]) => !k.startsWith("$")));

// ─── Validation ───────────────────────────────────────────────────────────
export function validate(raw: unknown, lucide = lucideNames()): string[] {
  const errors: string[] = [];
  const err = (path: string, msg: string) => errors.push(`${path}: ${msg}`);
  const allowed = (path: string, o: Json, keys: string[]) => {
    for (const k of Object.keys(o)) if (!k.startsWith("$") && !keys.includes(k)) err(path, `unknown field "${k}"`);
  };
  if (!isObj(raw)) return ["icons.json: not an object"];
  allowed("icons.json", raw, ["sizes", "stroke", "icons", "morphs"]);

  const sizes = raw.sizes;
  if (!Array.isArray(sizes) || !sizes.length || sizes.some((s) => !Number.isInteger(s) || s < 10 || s > 32)) err("sizes", "must be a non-empty list of integers 10–32 (px)");
  else if (sizes.some((s, i) => i > 0 && s <= sizes[i - 1])) err("sizes", "must be ascending, no duplicates");

  if (!isObj(raw.stroke)) err("stroke", "missing");
  else {
    const stroke = strip(raw.stroke);
    const keys = Object.keys(stroke);
    if (Array.isArray(sizes) && keys.join() !== sizes.join()) err("stroke", `needs exactly one value per size: ${sizes.join(", ")}`);
    let prev = 0;
    for (const k of keys) {
      const px = stroke[k];
      if (typeof px !== "number" || px < 1 || px > 2) err(`stroke.${k}`, "must be a number 1–2 (rendered CSS px)");
      else if (px < prev) err(`stroke.${k}`, "must not be thinner than a smaller size");
      else prev = px;
    }
  }

  const icons = isObj(raw.icons) ? strip(raw.icons) : {};
  if (!isObj(raw.icons) || !Object.keys(icons).length) err("icons", "missing or empty");
  for (const [name, use] of Object.entries(icons)) {
    const p = `icons.${name}`;
    if (typeof use !== "string" || !use) err(p, "needs a non-empty description of where it is used");
    if (lucide.canonical.has(name)) continue;
    const canon = lucide.aliases.get(name);
    err(p, canon ? `"${name}" is an alias in lucide@${lucide.version}; use the canonical name "${canon}"` : `"${name}" does not exist in lucide@${lucide.version}`);
  }

  if (!Array.isArray(raw.morphs)) err("morphs", "must be a list");
  else {
    const seen = new Set<string>();
    raw.morphs.forEach((m: unknown, i: number) => {
      const p = `morphs[${i}]`;
      if (!isObj(m)) return err(p, "not an object");
      allowed(p, m, ["a", "b", "direction", "use", "revertMs"]);
      for (const k of ["a", "b"] as const) {
        if (typeof m[k] !== "string" || !((m[k] as string) in icons)) err(`${p}.${k}`, `"${String(m[k])}" is not a listed icon`);
      }
      if (m.a === m.b) err(p, "a morph needs two different icons");
      if (m.direction !== "<->" && m.direction !== "->") err(`${p}.direction`, 'must be "<->" (both ways) or "->" (a to b only)');
      if (typeof m.use !== "string" || !m.use) err(`${p}.use`, "needs a description of where it is wired");
      if (m.revertMs !== undefined) {
        if (m.direction !== "->") err(`${p}.revertMs`, 'only a one-way ("->") pair reverts on a timer');
        else if (!Number.isInteger(m.revertMs) || (m.revertMs as number) <= 0) err(`${p}.revertMs`, "must be an integer > 0 (ms)");
      }
      const key = [m.a, m.b].sort().join(" ");
      if (seen.has(key)) err(p, `pair ${m.a} / ${m.b} is declared twice`);
      seen.add(key);
    });
  }
  return errors;
}

// ─── Usage (every listed icon is drawn somewhere; every fixture icon is listed) ──
function walk(dir: string, exts: Set<string>): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p, exts));
    else if (exts.has(extname(p))) out.push(p);
  }
  return out;
}

export function usage(set: IconSet): string[] {
  const errors: string[] = [];
  const names = Object.keys(strip(set.icons as Json));
  const used = new Set<string>();
  for (const f of USAGE_DIRS.flatMap((d) => walk(join(ROOT, d), new Set([".ts", ".tsx"])))) {
    const src = readFileSync(f, "utf8");
    for (const n of names) if (src.includes(`"${n}"`)) used.add(n);
  }
  for (const f of walk(SCREENS, new Set([".json"])).filter((f) => f.endsWith("content.json"))) {
    for (const m of readFileSync(f, "utf8").matchAll(/"icon"\s*:\s*"([^"]+)"/g)) {
      if (names.includes(m[1])) used.add(m[1]);
      else errors.push(`${relative(ROOT, f)}: icon "${m[1]}" is not listed in system/icons.json`);
    }
  }
  for (const n of names) if (!used.has(n)) errors.push(`icons.${n}: listed but not used (no "${n}" literal in ${USAGE_DIRS.join(", ")} and no content.json icon field)`);
  return errors;
}

// ─── Generation ───────────────────────────────────────────────────────────
async function iconNode(name: string): Promise<IconNode> {
  const mod = await import(join(LUCIDE, "dist", "esm", "icons", `${name}.mjs`));
  return mod.default as IconNode;
}

const J = (v: unknown) => JSON.stringify(v);
const union = (xs: (string | number)[]) => (xs.length ? xs.map((x) => J(x)).join(" | ") : "never");

export async function generate(set: IconSet, registry: Registry): Promise<string> {
  const lucide = lucideNames();
  const icons = strip(set.icons as Json) as Record<string, string>;
  const ui = Object.keys(icons).sort();
  const glyphs = glyphsUsed(registry);
  const nodes = [...new Set([...ui, ...glyphs])].sort();
  const morphs = set.morphs.map(({ a, b, direction, use, revertMs }) => ({ a, b, direction, use, ...(revertMs ? { revertMs } : {}) }));
  return [
    `// Generated from icons.json and the status.json glyphs by \`bun run icons:build\`. Do not edit.`,
    `// NODES: Lucide IconNodes from lucide@${lucide.version} (ISC, see vendor/lucide-LICENSE), 24-unit grid. One table for`,
    `// UI icons (<Icon>) and status glyphs (StatusIndicator); morphicons draws and morphs them.`,
    ``,
    `export type IconNode = ReadonlyArray<readonly [string, Readonly<Record<string, string>>]>;`,
    `/** UI icons (icons.json): what <Icon name> accepts. */`,
    `export type IconName =`,
    ...ui.map((n, i) => `  | ${J(n)}${i === ui.length - 1 ? ";" : ""}`),
    `/** Every glyph in NODES: UI icons ∪ status glyphs. */`,
    `export type NodeName =`,
    ...nodes.map((n, i) => `  | ${J(n)}${i === nodes.length - 1 ? ";" : ""}`),
    `export type IconSize = ${union(set.sizes)};`,
    `export type IconMorph = { a: IconName; b: IconName; direction: "<->" | "->"; use: string; revertMs?: number };`,
    ``,
    `export const LUCIDE_VERSION = ${J(lucide.version)};`,
    `export const ICON_SIZES = ${J(set.sizes)} as const satisfies readonly IconSize[];`,
    `/** Rendered stroke in CSS px per size token: strokeWidth (24 grid) = px × 24 / size. */`,
    `export const STROKE_PX = ${J(Object.fromEntries(set.sizes.map((s) => [s, set.stroke[String(s)]])))} as const satisfies Record<IconSize, number>;`,
    ``,
    `/** UI icon → where it is used. */`,
    `export const ICONS = {`,
    ...ui.map((n) => `  ${J(n)}: ${J(icons[n])},`),
    `} as const satisfies Record<IconName, string>;`,
    ``,
    `/** Declared morph pairs: "<->" morphs both ways, "->" only a → b (b → a swaps). Any other change swaps. */`,
    `export const MORPHS = [`,
    ...morphs.map((m) => `  ${J(m)},`),
    `] as const satisfies readonly IconMorph[];`,
    ``,
    `export const NODES = {`,
    ...(await Promise.all(nodes.map(async (n) => `  ${J(n)}: ${J(await iconNode(n))},`))),
    `} as const satisfies Record<NodeName, IconNode>;`,
    ``,
  ].join("\n");
}

// ─── CLI ──────────────────────────────────────────────────────────────────
if (import.meta.main) {
  const mode = process.argv[2];
  if (mode !== "build" && mode !== "check") {
    console.error("usage: bun scripts/icons.ts <build|check>");
    process.exit(1);
  }
  const raw = JSON.parse(readFileSync(SRC, "utf8"));
  const errors = validate(raw);
  if (!errors.length && mode === "check") errors.push(...usage(raw as IconSet));
  if (errors.length) {
    for (const e of errors) console.error(`icons.json  ${e}`);
    console.error(`\nicons: ${errors.length} error(s).`);
    process.exit(1);
  }
  const set = raw as IconSet;
  const registry = JSON.parse(readFileSync(STATUS, "utf8")) as Registry;
  const want = await generate(set, registry);
  const nUi = Object.keys(strip(set.icons as Json)).length;
  const nNodes = new Set([...Object.keys(strip(set.icons as Json)), ...glyphsUsed(registry)]).size;
  if (mode === "build") {
    const before = existsSync(OUT) ? readFileSync(OUT, "utf8") : "";
    if (before !== want) writeFileSync(OUT, want);
    console.log(`${before === want ? "unchanged" : "wrote    "}  system/icons.ts (${nUi} UI icons, ${set.morphs.length} morph pairs, ${nNodes} nodes incl. status glyphs)`);
  } else {
    if (!existsSync(OUT) || readFileSync(OUT, "utf8") !== want) {
      console.error("icons: system/icons.ts is stale. Run `bun run icons:build`.");
      process.exit(1);
    }
    console.log(`icons: ${nUi} UI icons canonical in lucide@${lucideNames().version}, all used; ${set.morphs.length} morph pairs declared; ${nNodes} nodes (UI ∪ status glyphs); icons.ts current.`);
  }
}
