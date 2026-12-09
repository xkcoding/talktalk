#!/usr/bin/env bun
/**
 * lint.ts — token discipline for screens and system components.
 *
 * Fails on, outside token files:
 *   raw-color      hex colours (#rgb, #rrggbb, …) and numeric colour functions (rgb(0 0 0), oklch(…))
 *   raw-duration   literal durations (150ms, .3s) and numeric WAAPI `duration:` values
 *   raw-easing     cubic-bezier()/steps()/linear() and easing keywords (ease, ease-in-out, …)
 *   raw-spring     morphicons spring literals (stiffness/damping numbers, "snappy"/"smooth"/"bouncy"
 *                  presets) and morphTo() calls that do not pass iconSpring() (motion tokens)
 *   private-token  var(--_…): package-private helpers stay inside their tokens.css
 *
 * Scanned: screens/, directions/ (except token files and fonts/), system/components.*.
 * Token files (allowed to hold raw values) in system/ and directions/<id>/: tokens.css,
 * motion.json, tailwind-v4.css, motion.ts, and palette.css (palette variants' colour layer;
 * tokens:check limits it to colour tokens). Palette variants' components.css only imports
 * the base's and is scanned like any other. vendor/ is third-party and not scanned.
 * Markdown is documentation and not scanned.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname, relative, extname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCAN_DIRS = ["screens", "directions"];
const TOKEN_FILES = new Set(["tokens.css", "motion.json", "tailwind-v4.css", "motion.ts", "palette.css"]);
const SCAN_FILES = ["system/components.css", "system/components.html"];
const EXTENSIONS = new Set([".html", ".css", ".js", ".mjs", ".ts"]);

type Rule = { id: string; re: RegExp; why: string };
const RULES: Rule[] = [
  { id: "raw-color", re: /(?<![&\w])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![\w-])/g, why: "use a colour token: var(--…)" },
  { id: "raw-color", re: /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(\s*[\d.]/g, why: "use a colour token: var(--…)" },
  { id: "raw-duration", re: /(?<![\w-])\d*\.?\d+(?:ms|s)\b/g, why: "use a duration token: var(--motion-…) or var(--spring-…-duration)" },
  { id: "raw-duration", re: /\bduration\s*:\s*\d/g, why: "read durations from tokens (getComputedStyle)" },
  { id: "raw-easing", re: /\b(?:cubic-bezier|steps|linear)\(/g, why: "use an easing token: var(--ease-…) or var(--spring-…)" },
  { id: "raw-easing", re: /(?<![\w-])(?:ease|ease-in|ease-out|ease-in-out|step-start|step-end)(?![\w-])/g, why: "use an easing token: var(--ease-…) or var(--spring-…)" },
  { id: "raw-easing", re: /\b(?:transition|animation|easing)\b[^;\n]*?(?<![\w-])linear(?![\w(-])/g, why: "use var(--ease-linear)" },
  { id: "raw-spring", re: /\b(?:stiffness|damping)\s*[:=]\s*-?\.?\d/g, why: "morph springs come from motion tokens: iconSpring() reads --morph-stiffness/--morph-damping" },
  { id: "raw-spring", re: /["'`](?:snappy|smooth|bouncy)["'`]/g, why: "no morphicons presets; use iconSpring() (motion tokens)" },
  { id: "private-token", re: /var\(\s*--_/g, why: "--_ tokens are private to their tokens.css; use a contract token" },
];

/** morphTo(icon, spring): the spring argument must be iconSpring(). */
function morphCalls(src: string): { index: number; text: string }[] {
  const out: { index: number; text: string }[] = [];
  for (const m of src.matchAll(/\.morphTo\s*\(/g)) {
    let depth = 0;
    let end = m.index! + m[0].length - 1;
    for (; end < src.length; end++) {
      if (src[end] === "(") depth++;
      else if (src[end] === ")" && --depth === 0) break;
    }
    const call = src.slice(m.index!, end + 1);
    if (!/,\s*iconSpring\(\s*\)\s*\)$/.test(call)) out.push({ index: m.index!, text: call.slice(0, 60) });
  }
  return out;
}

/** Blank out comments but keep offsets, so line/column numbers stay true. */
function stripComments(src: string, ext: string): string {
  const blank = (m: string) => m.replace(/[^\n]/g, " ");
  let out = src.replace(/\/\*[\s\S]*?\*\//g, blank);
  if (ext === ".html") out = out.replace(/<!--[\s\S]*?-->/g, blank);
  if (ext !== ".css") out = out.replace(/(^|[^:"'`\\])\/\/[^\n]*/g, (m, pre: string) => pre + blank(m.slice(pre.length)));
  return out;
}

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "baseline" || name === "fonts") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (EXTENSIONS.has(extname(p)) && !TOKEN_FILES.has(name)) out.push(p);
  }
  return out;
}

const files = [...SCAN_DIRS.flatMap((d) => walk(join(ROOT, d))), ...SCAN_FILES.map((f) => join(ROOT, f))];
if (files.length === 0) {
  console.error("lint: no files to scan");
  process.exit(1);
}

let violations = 0;
for (const file of files) {
  const raw = readFileSync(file, "utf8");
  const src = stripComments(raw, extname(file));
  const lineStarts = [0];
  for (let i = 0; i < src.length; i++) if (src[i] === "\n") lineStarts.push(i + 1);
  const report = (idx: number, id: string, match: string, why: string) => {
    let line = lineStarts.findIndex((s) => s > idx);
    line = line === -1 ? lineStarts.length : line;
    const col = idx - lineStarts[line - 1] + 1;
    const text = raw.split("\n")[line - 1].trim();
    console.error(`${relative(ROOT, file)}:${line}:${col}  ${id}  "${match}" — ${why}\n    ${text}`);
    violations++;
  };
  for (const rule of RULES) {
    for (const m of src.matchAll(rule.re)) report(m.index ?? 0, rule.id, m[0], rule.why);
  }
  for (const c of morphCalls(src)) report(c.index, "raw-spring", c.text, "morphTo() must pass iconSpring() as its spring (motion tokens)");
}

if (violations) {
  console.error(`\nlint: ${violations} violation(s) in ${files.length} file(s).`);
  process.exit(1);
}
console.log(`lint: ${files.length} file(s) clean (no raw colours, durations, easing, morph springs or private tokens outside token files).`);
