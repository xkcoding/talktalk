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
 * Status discipline (states.md §8), scanning the HeroUI prototype sources (prototypes/heroui/src, its *.html, and
 * prototypes/shared):
 *   status-tone       status colour utilities (text-/bg-/border-… danger|warning|success[-soft][-foreground],
 *                     accent-soft[-foreground], status-*) and var(--status-*|--danger-*|--warning-*|--success-*|
 *                     --accent-soft*) only inside src/status/ (StatusIndicator, RiskChip, …). The theme source and its
 *                     output (palettes.ts, themes.css) define these tokens and are exempt.
 *   status-primitive  HeroUI <Spinner>, <Chip>, <Badge> outside src/status/ must not express a state; a legitimate
 *                     non-status use carries `status-primitive-ok: <reason>` on its line or the line above.
 *   status-literal    words from the status registry (state labels, slow labels, reasons, risk words; from
 *                     system/status.json) never appear as literals outside status.json / status.ts. Message
 *                     content that merely contains such a word carries `status-literal-ok: <reason>`.
 *
 * Icon discipline (ADR 0002 §2.4: morphicons + Lucide; source system/icons.json), same prototype scan:
 *   icon-source  no icon package imports (@gravity-ui/icons, lucide, lucide-react, @heroicons/*, react-icons, …) anywhere;
 *                outside src/icons/ and src/status/: no raw <svg>, no morphicons import, no value import of the icon table
 *                (system/icons.ts; `import type` is fine). Draw icons with <Icon name> from src/icons/.
 *   icon-morph   <Icon name={cond ? "a" : "b"}> switches between two icons at runtime; the pair must be declared in
 *                icons.json `morphs` (either direction), or the change would swap silently where a morph was meant.
 *
 * Scanned: screens/, directions/ (except token files and fonts/), system/components.*.
 * Token files (allowed to hold raw values) in system/ and directions/<id>/: tokens.css,
 * motion.json, tailwind-v4.css, motion.ts, and palette.css (palette variants' colour layer;
 * tokens:check limits it to colour tokens). Palette variants' components.css only imports
 * the base's and is scanned like any other. vendor/ is third-party and not scanned.
 * Markdown is documentation and not scanned.
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname, relative, extname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PRODUCT_ROOT = "../apps/shell/src";
const SCAN_DIRS = ["screens", "directions", PRODUCT_ROOT];
const TOKEN_FILES = new Set(["tokens.css", "motion.json", "tailwind-v4.css", "motion.ts", "palette.css"]);
const SCAN_FILES = ["system/components.css", "system/components.html"];
const EXTENSIONS = new Set([".html", ".css", ".js", ".mjs", ".ts", ".tsx"]);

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

function walk(dir: string, exts = EXTENSIONS): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "baseline" || name === "fonts" || name === "dist" || name === "test-results") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p, exts));
    else if (exts.has(extname(p)) && !TOKEN_FILES.has(name)) out.push(p);
  }
  return out;
}

export type Violation = { file: string; line: number; col: number; id: string; match: string; why: string; text: string };

function locator(file: string, raw: string, src: string) {
  const lineStarts = [0];
  for (let i = 0; i < src.length; i++) if (src[i] === "\n") lineStarts.push(i + 1);
  const lines = raw.split("\n");
  return (idx: number, id: string, match: string, why: string): Violation => {
    let line = lineStarts.findIndex((s) => s > idx);
    line = line === -1 ? lineStarts.length : line;
    return { file, line, col: idx - lineStarts[line - 1] + 1, id, match, why, text: lines[line - 1].trim() };
  };
}

/** Token discipline (raw colours, durations, easing, springs, private tokens). */
export function tokenViolations(file: string, raw: string): Violation[] {
  const src = stripComments(raw, extname(file));
  const at = locator(file, raw, src);
  const out: Violation[] = [];
  for (const rule of RULES) for (const m of src.matchAll(rule.re)) out.push(at(m.index ?? 0, rule.id, m[0], rule.why));
  for (const c of morphCalls(src)) out.push(at(c.index, "raw-spring", c.text, "morphTo() must pass iconSpring() as its spring (motion tokens)"));
  return out;
}

// ─── Status discipline (states.md §8) ─────────────────────────────────────
const STATUS_HUES = String.raw`(?:(?:danger|warning|success)(?:-soft)?(?:-foreground)?|accent-soft(?:-foreground)?|status-[a-z0-9-]+)`;
const STATUS_TONE_UTILITY = new RegExp(
  String.raw`(?<![\w-])(?:[a-z0-9-]+:)*!?(?:text|bg|border(?:-[trblxy])?|ring|ring-offset|outline|fill|stroke|decoration|divide|from|via|to|shadow|caret|placeholder)-${STATUS_HUES}(?:\/\d+)?(?![\w-])`,
  "g",
);
const STATUS_TONE_VAR = new RegExp(String.raw`var\(\s*--${STATUS_HUES}\s*[,)]`, "g");
const STATUS_PRIMITIVE = /<(Spinner|Chip|Badge)(?![\w.])/g;
/** The reason must start with a letter or digit and run at least 3 characters (not just the comment's closing). */
const ALLOW = (rule: string) => new RegExp(`${rule}-ok:\\s*[\\p{L}\\p{N}][^*\\n]{2,}`, "u");
/** The theme source and its generated output (palettes.ts → themes.css) define the status colours; not consumers. */
const STATUS_TONE_EXEMPT = new Set(["palettes.ts", "themes.css"]);
/** An allow marker (`<rule>-ok: <reason>`) on the line or the line above. */
const allowed = (lines: string[], line: number, rule: string) => [lines[line - 1], lines[line - 2] ?? ""].some((l) => ALLOW(rule).test(l));

const inStatusDir = (file: string) => /(^|\/)src\/status\//.test(file);

/** Words owned by the registry: state labels, slow labels, reason copy, risk words. */
export function registryWords(registry: { entities: Record<string, { states: Record<string, { label: string | null; after?: { label: string } }> }>; reasons: Record<string, string>; risks: Record<string, { label: string }> }): string[] {
  const words = new Set<string>();
  for (const [k, e] of Object.entries(registry.entities)) {
    if (k.startsWith("$")) continue;
    for (const [sk, st] of Object.entries(e.states)) {
      if (sk.startsWith("$")) continue;
      if (st.label) words.add(st.label);
      if (st.after?.label) words.add(st.after.label);
    }
  }
  for (const [k, v] of Object.entries(registry.reasons)) if (!k.startsWith("$")) words.add(v);
  for (const [k, v] of Object.entries(registry.risks)) if (!k.startsWith("$")) words.add(v.label);
  return [...words].filter((w) => [...w].length >= 2).sort((a, b) => b.length - a.length);
}

/** status-tone, status-primitive, status-literal for one prototype source file (path relative to design/). */
export function statusViolations(file: string, raw: string, words: string[]): Violation[] {
  const ext = extname(file);
  const src = stripComments(raw, ext);
  const at = locator(file, raw, src);
  const out: Violation[] = [];
  const name = file.split("/").pop()!;
  if (!inStatusDir(file) && !STATUS_TONE_EXEMPT.has(name)) {
    for (const re of [STATUS_TONE_UTILITY, STATUS_TONE_VAR])
      for (const m of src.matchAll(re)) out.push(at(m.index!, "status-tone", m[0], "status colours only inside src/status/ (StatusIndicator, RiskChip); render the state with StatusIndicator"));
  }
  const lines = raw.split("\n");
  if (!inStatusDir(file) && ext !== ".css") {
    for (const m of src.matchAll(STATUS_PRIMITIVE)) {
      const v = at(m.index!, "status-primitive", m[0], "a HeroUI Spinner/Chip/Badge outside src/status/ must not express a state; use StatusIndicator, or mark a non-status use with `status-primitive-ok: <reason>`");
      if (!allowed(lines, v.line, "status-primitive")) out.push(v);
    }
  }
  if (ext !== ".css") {
    const seen = new Set<number>();
    for (const w of words) {
      for (let i = src.indexOf(w); i !== -1; i = src.indexOf(w, i + w.length)) {
        if (seen.has(i)) continue; // a longer word already reported here
        for (let j = i; j < i + w.length; j++) seen.add(j);
        const v = at(i, "status-literal", w, "registry word written as a literal; read it from system/status.ts (StatusIndicator, labelOf, RISKS)");
        if (!allowed(lines, v.line, "status-literal")) out.push(v);
      }
    }
  }
  return out;
}

const PROTOTYPE = "prototypes/heroui";
const STATUS_SCAN = [`${PROTOTYPE}/src`, "prototypes/shared", PRODUCT_ROOT];
const STATUS_EXT = new Set([".ts", ".tsx", ".css", ".html"]);

export function statusFiles(): string[] {
  const html = readdirSync(join(ROOT, PROTOTYPE)).filter((f) => f.endsWith(".html")).map((f) => join(ROOT, PROTOTYPE, f));
  return [...STATUS_SCAN.filter((d) => existsSync(join(ROOT, d))).flatMap((d) => walk(join(ROOT, d), STATUS_EXT)), ...html];
}

export function statusTree(): { files: number; violations: Violation[] } {
  const words = registryWords(JSON.parse(readFileSync(join(ROOT, "system", "status.json"), "utf8")));
  const files = statusFiles();
  return { files: files.length, violations: files.flatMap((f) => statusViolations(relative(ROOT, f), readFileSync(f, "utf8"), words)) };
}

// ─── Icon discipline (ADR 0002 §2.4; system/icons.json) ───────────────────
const IMPORT_OF = (spec: string) => new RegExp(String.raw`(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)["'](${spec})["']`, "g");
const ICON_PACKAGE = IMPORT_OF(
  String.raw`@gravity-ui/icons|lucide-react|lucide(?:/[^"']*)?|@heroicons/[^"']+|react-icons(?:/[^"']*)?|@tabler/icons[^"']*|@radix-ui/react-icons|@phosphor-icons/[^"']+|@iconify/[^"']+|@heroui/icons`,
);
const MORPHICONS_IMPORT = IMPORT_OF(String.raw`morphicons(?:/[^"']*)?`);
const ICON_TABLE_IMPORT = /\bimport\s+(?!type\b)[^;]*?\bfrom\s*["'][^"']*system\/icons(?:\.ts)?["']/g;
const RAW_SVG = /<svg\b/g;
const ICON_TERNARY = /<Icon\b[^>]*?\bname=\{[^{}]*?\?\s*["']([a-z0-9-]+)["']\s*:\s*["']([a-z0-9-]+)["']\s*\}/g;
const inIconDir = (file: string) => /(^|\/)src\/(icons|status)\//.test(file);

export type MorphPair = { a: string; b: string };

/** icon-source and icon-morph for one prototype source file (path relative to design/). */
export function iconViolations(file: string, raw: string, morphs: MorphPair[]): Violation[] {
  const ext = extname(file);
  if (ext === ".css") return [];
  const src = stripComments(raw, ext);
  const at = locator(file, raw, src);
  const out: Violation[] = [];
  const USE_ICON = "draw icons with <Icon name> from src/icons/ (system/icons.json is the only icon source)";
  for (const m of src.matchAll(ICON_PACKAGE)) out.push(at(m.index!, "icon-source", m[1], `icon package import; ${USE_ICON}`));
  if (!inIconDir(file)) {
    for (const m of src.matchAll(RAW_SVG)) out.push(at(m.index!, "icon-source", m[0], `raw <svg> outside src/icons/ and src/status/; ${USE_ICON}`));
    for (const m of src.matchAll(MORPHICONS_IMPORT)) out.push(at(m.index!, "icon-source", m[1], "morphicons is used only by src/icons/ and src/status/ (MorphGlyph)"));
    for (const m of src.matchAll(ICON_TABLE_IMPORT)) out.push(at(m.index!, "icon-source", "system/icons", `icon data imported outside src/icons/ and src/status/; ${USE_ICON} (import type is fine)`));
  }
  const declared = (a: string, b: string) => morphs.some((p) => (p.a === a && p.b === b) || (p.a === b && p.b === a));
  for (const m of src.matchAll(ICON_TERNARY)) {
    if (m[1] !== m[2] && !declared(m[1], m[2]))
      out.push(at(m.index!, "icon-morph", `${m[1]} / ${m[2]}`, "this Icon switches between two icons that are not a declared morph pair; declare it in system/icons.json `morphs` or use separate elements"));
  }
  return out;
}

export function iconTree(): { files: number; violations: Violation[] } {
  const morphs = (JSON.parse(readFileSync(join(ROOT, "system", "icons.json"), "utf8")) as { morphs: MorphPair[] }).morphs;
  const files = statusFiles();
  return { files: files.length, violations: files.flatMap((f) => iconViolations(relative(ROOT, f), readFileSync(f, "utf8"), morphs)) };
}

if (import.meta.main) {
  const rootArg = process.argv.find((a) => a.startsWith("--root="))?.slice("--root=".length);
  if (rootArg) {
    const targetDir = join(ROOT, rootArg);
    const words = registryWords(JSON.parse(readFileSync(join(ROOT, "system", "status.json"), "utf8")));
    const morphs = (JSON.parse(readFileSync(join(ROOT, "system", "icons.json"), "utf8")) as { morphs: MorphPair[] }).morphs;
    const files = walk(targetDir, EXTENSIONS);
    if (files.length === 0) {
      console.error(`lint: no files to scan under ${rootArg}`);
      process.exit(1);
    }
    const violations = files.flatMap((f) => {
      const rel = relative(ROOT, f);
      const raw = readFileSync(f, "utf8");
      return [...tokenViolations(rel, raw), ...statusViolations(rel, raw, words), ...iconViolations(rel, raw, morphs)];
    });
    for (const v of violations) console.error(`${v.file}:${v.line}:${v.col}  ${v.id}  "${v.match}" — ${v.why}\n    ${v.text}`);
    if (violations.length) {
      console.error(`\nlint: ${violations.length} violation(s) in ${files.length} file(s).`);
      process.exit(1);
    }
    console.log(`lint: ${files.length} file(s) clean under ${rootArg}.`);
    process.exit(0);
  }
  const files = [...SCAN_DIRS.filter((d) => existsSync(join(ROOT, d))).flatMap((d) => walk(join(ROOT, d))), ...SCAN_FILES.map((f) => join(ROOT, f))];
  if (files.length === 0) {
    console.error("lint: no files to scan");
    process.exit(1);
  }
  const violations = files.flatMap((f) => tokenViolations(relative(ROOT, f), readFileSync(f, "utf8")));
  const status = statusTree();
  violations.push(...status.violations);
  const icons = iconTree();
  violations.push(...icons.violations);
  for (const v of violations) console.error(`${v.file}:${v.line}:${v.col}  ${v.id}  "${v.match}" — ${v.why}\n    ${v.text}`);
  if (violations.length) {
    console.error(`\nlint: ${violations.length} violation(s) in ${files.length + status.files} file(s).`);
    process.exit(1);
  }
  console.log(`lint: ${files.length} file(s) clean (no raw colours, durations, easing, morph springs or private tokens outside token files).`);
  console.log(`lint: ${status.files} prototype/product file(s) clean (status-tone, status-primitive, status-literal, icon-source, icon-morph).`);
}
