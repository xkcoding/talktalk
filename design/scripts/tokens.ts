#!/usr/bin/env bun
/**
 * tokens.ts — derive generated token files from the canonical sources.
 *
 *   bun scripts/tokens.ts build   write generated outputs
 *   bun scripts/tokens.ts check   exit 1 if regeneration would change anything
 *
 * Token packages: system/ and every directions/<id>/ that has a tokens.css.
 * Per package:
 *   Canonical:  tokens.css (hand-written, except the marked motion blocks)
 *               and motion.json.
 *   Generated:  - motion blocks inside tokens.css
 *               - tailwind-v4.css (Tailwind v4 @theme over tokens.css)
 *               - motion.ts (typed motion export for app code)
 *
 * Contract: every direction declares exactly the public token names of
 * system/tokens.css, so a screen switches direction by swapping the token
 * file. Names starting with `--_` are package-private helpers (not part of
 * the contract; screens may not reference them — see lint.ts).
 *
 * Palette variants (directions/<base>-<palette>/): canonical source is
 * palette.css — a colour layer only, headed `@extends <base>`. Its tokens.css
 * is generated: the base's tokens.css with the palette's declarations
 * swapped in (public names must be colour tokens of the contract; `--_`
 * helpers are added, and base helpers nothing references any more are
 * dropped), fonts pointed at ../<base>/fonts/. motion.json is the base's.
 * Every direction id must also be listed in screens/directions.js.
 *
 * Icon morphs (morphicons, ADR 0001 M1 exception): motion.json `iconMorph`
 * compiles to --morph-stiffness / --morph-damping / --morph-settle. The
 * settle time is simulated with morphicons' own integrator and criterion
 * and must not exceed MORPH_MAX_MS.
 */
import { readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DIRECTIONS = join(ROOT, "directions");

/** Bound of the proposed ADR 0001 M1 exception for icon morphs. Not configurable per package. */
const MORPH_MAX_MS = 400;

type Pkg = { name: string; dir: string; palette: boolean };
const dirs = existsSync(DIRECTIONS) ? readdirSync(DIRECTIONS).sort() : [];
const isPalette = (d: string) => existsSync(join(DIRECTIONS, d, "palette.css"));
const PACKAGES: Pkg[] = [
  { name: "system", dir: join(ROOT, "system"), palette: false },
  // Full directions first, then palette variants (they are generated from a full direction).
  ...dirs.filter((d) => !isPalette(d) && existsSync(join(DIRECTIONS, d, "tokens.css"))).map((d) => ({ name: d, dir: join(DIRECTIONS, d), palette: false })),
  ...dirs.filter(isPalette).map((d) => ({ name: d, dir: join(DIRECTIONS, d), palette: true })),
];

/** Public tokens a palette may set: the colour layer of the contract. Type,
 *  space, radii, geometry of shadows and materials, filters and motion stay the base's. */
const PALETTE_TOKENS = [
  /^--label-/, /^--separator/, /^--fill-/, /^--bg/, /^--system-/, /^--surface(-warm)?$/,
  /^--(fg|fg-2|muted|meta|border|border-soft)$/, /^--accent(-on|-hover|-active|-text|-glow)?$/,
  /^--(success|warn|danger)(-text)?$/, /^--risk-/, /^--shadow-color$/, /^--material-(bar|hud)$/,
  /^--focus-ring$/, /^--titlebar-(bg|border)$/, /^--traffic-/, /^--highlight$/, /^--window-sheen$/,
  /^--inset-bg$/, /^--control-(bg|bg-hover|bg-active|fg)$/, /^--bubble-(bg|fg)$/, /^--avatar-(bg|fg)$/,
];

/** Open Design TOKEN_SCHEMA names (A1 + A2 + B-slot), contracts v0.27.4. */
const OD_REQUIRED = [
  "--bg", "--surface", "--surface-warm", "--fg", "--fg-2", "--muted", "--meta",
  "--border", "--border-soft", "--accent", "--accent-on", "--accent-hover", "--accent-active",
  "--success", "--warn", "--danger", "--font-display", "--font-body", "--font-mono",
  "--text-xs", "--text-sm", "--text-base", "--text-lg", "--text-xl", "--text-2xl", "--text-3xl", "--text-4xl",
  "--leading-body", "--leading-tight", "--tracking-display",
  "--space-1", "--space-2", "--space-3", "--space-4", "--space-5", "--space-6", "--space-8", "--space-12",
  "--section-y-desktop", "--section-y-tablet", "--section-y-phone",
  "--radius-sm", "--radius-md", "--radius-lg", "--radius-pill",
  "--elev-flat", "--elev-ring", "--elev-raised", "--focus-ring",
  "--motion-fast", "--motion-base", "--ease-standard",
  "--container-max", "--container-gutter-desktop", "--container-gutter-tablet", "--container-gutter-phone",
];

// ─── motion.json ──────────────────────────────────────────────────────────
type Spring = { duration: number; bounce: number; use: string };
type Curve = { value: string; use: string };
type Duration = { ms: number; use: string };
type IconMorph = { duration: number; bounce: number; use: string };
type MotionSpec = {
  iconMorph: IconMorph;
  springs: Record<string, Spring>;
  curves: Record<string, Curve>;
  durations: Record<string, Duration>;
  springSettle: { epsilon: number; samples: number };
  reducedMotion: { springCurve: string; springDuration: string; travel: number };
};

let current = "system";
const fail = (msg: string): never => {
  console.error(`tokens [${current}]: ${msg}`);
  process.exit(1);
};

function readMotion(file: string): MotionSpec {
  const spec = JSON.parse(readFileSync(file, "utf8")) as MotionSpec;
  const slug = /^[a-z][a-z0-9-]*$/;
  for (const [name, s] of Object.entries(spec.springs)) {
    if (!slug.test(name)) fail(`spring name "${name}" is not a slug`);
    if (!(s.duration > 0 && s.duration <= 1)) fail(`spring ${name}: duration must be in (0, 1] seconds`);
    if (!(s.bounce >= 0 && s.bounce <= 0.3)) fail(`spring ${name}: bounce must be in [0, 0.3]`);
  }
  for (const [name, c] of Object.entries(spec.curves)) {
    if (!slug.test(name)) fail(`curve name "${name}" is not a slug`);
    if (!/^cubic-bezier\(\s*-?[\d.]+\s*,\s*-?[\d.]+\s*,\s*-?[\d.]+\s*,\s*-?[\d.]+\s*\)$/.test(c.value)) {
      fail(`curve ${name}: value must be cubic-bezier(x1, y1, x2, y2)`);
    }
  }
  for (const [name, d] of Object.entries(spec.durations)) {
    if (!slug.test(name)) fail(`duration name "${name}" is not a slug`);
    if (!Number.isInteger(d.ms) || d.ms <= 0) fail(`duration ${name}: ms must be a positive integer`);
  }
  for (const req of ["fast", "base"]) if (!spec.durations[req]) fail(`durations.${req} is required (Open Design schema)`);
  if (!spec.curves.standard) fail("curves.standard is required (Open Design schema)");
  const rm = spec.reducedMotion;
  if (!spec.curves[rm.springCurve]) fail(`reducedMotion.springCurve "${rm.springCurve}" is not a curve`);
  if (!spec.durations[rm.springDuration]) fail(`reducedMotion.springDuration "${rm.springDuration}" is not a duration`);
  const im = spec.iconMorph;
  if (!im) fail("iconMorph is required (spring for morphicons icon morphs)");
  if (!(im.duration > 0 && im.duration <= 1)) fail("iconMorph.duration must be in (0, 1] seconds");
  if (!(im.bounce >= 0 && im.bounce <= 0.3)) fail("iconMorph.bounce must be in [0, 0.3]");
  const settle = morphSettle(im);
  if (settle > MORPH_MAX_MS) fail(`iconMorph settles in ${settle}ms; the ADR 0001 exception allows at most ${MORPH_MAX_MS}ms`);
  return spec;
}

// ─── Spring math (SwiftUI Spring(duration:bounce:), mass = 1) ─────────────
function springParams(s: Spring) {
  const omega = (2 * Math.PI) / s.duration; // undamped angular frequency
  const zeta = 1 - s.bounce; // damping ratio
  return { omega, zeta, stiffness: omega * omega, damping: 2 * zeta * omega };
}

function springAt(t: number, omega: number, zeta: number): number {
  if (zeta < 1) {
    const wd = omega * Math.sqrt(1 - zeta * zeta);
    return 1 - Math.exp(-zeta * omega * t) * (Math.cos(wd * t) + ((zeta * omega) / wd) * Math.sin(wd * t));
  }
  return 1 - Math.exp(-omega * t) * (1 + omega * t);
}

function springRun(s: Spring, epsilon: number, samples: number) {
  const { omega, zeta, stiffness, damping } = springParams(s);
  const dt = 0.0005;
  let lastOutside = 0;
  for (let t = 0; t <= 5; t += dt) {
    if (Math.abs(1 - springAt(t, omega, zeta)) >= epsilon) lastOutside = t;
  }
  const runMs = Math.ceil((lastOutside + dt) * 1000);
  const runS = runMs / 1000;
  const points: string[] = [];
  for (let i = 0; i <= samples; i++) {
    const v = i === samples ? 1 : springAt((runS * i) / samples, omega, zeta);
    points.push(String(Number(v.toFixed(4))));
  }
  return {
    stiffness: Number(stiffness.toFixed(3)),
    damping: Number(damping.toFixed(3)),
    dampingRatio: Number(zeta.toFixed(3)),
    runMs,
    css: `linear(${points.join(", ")})`,
  };
}

/** morphicons' spring (src/core/spring.ts): semi-implicit Euler, ≤ 1/240 s
 *  substeps per frame, settled when |1−x| < 0.001 ∧ |v| < 0.02. Simulated at
 *  60 fps from rest; returns the wall-clock settle time in ms, including the
 *  driver's first frame (dt = 0, src/dom loop). */
function morphParams(m: IconMorph) {
  const { stiffness, damping } = springParams({ duration: m.duration, bounce: m.bounce, use: "" });
  return { stiffness: Number(stiffness.toFixed(3)), damping: Number(damping.toFixed(3)) };
}

function morphSettle(m: IconMorph): number {
  const { stiffness: k, damping: c } = morphParams(m);
  const dt = 1 / 60;
  const steps = Math.max(1, Math.min(16, Math.ceil(dt / (1 / 240))));
  let x = 0;
  let v = 0;
  for (let frame = 1; frame <= 600; frame++) {
    for (let i = 0; i < steps; i++) {
      v += (k * (1 - x) - c * v) * (dt / steps);
      x += v * (dt / steps);
    }
    if (Math.abs(1 - x) < 0.001 && Math.abs(v) < 0.02) return Math.ceil((frame + 1) * dt * 1000);
  }
  return Infinity;
}

// ─── Generated CSS blocks ─────────────────────────────────────────────────
function motionBlock(spec: MotionSpec): string {
  const lines: string[] = [];
  lines.push("  /* Durations */");
  for (const [n, d] of Object.entries(spec.durations)) lines.push(`  --motion-${n}: ${d.ms}ms;`);
  lines.push("  /* Curves: opacity and colour */");
  for (const [n, c] of Object.entries(spec.curves)) lines.push(`  --ease-${n}: ${c.value};`);
  lines.push("  /* Springs: position and scale (linear() approximation + run time) */");
  for (const [n, s] of Object.entries(spec.springs)) {
    const r = springRun(s, spec.springSettle.epsilon, spec.springSettle.samples);
    lines.push(`  /* ${n}: duration ${s.duration}s, bounce ${s.bounce} → runs ${r.runMs}ms */`);
    lines.push(`  --spring-${n}: ${r.css};`);
    lines.push(`  --spring-${n}-duration: ${r.runMs}ms;`);
  }
  lines.push("  /* Travel multiplier for translate/scale distances (0 under reduced motion) */");
  lines.push("  --motion-travel: 1;");
  const im = spec.iconMorph;
  const mp = morphParams(im);
  lines.push(`  /* Icon morph (morphicons, ADR 0001 M1 exception ≤ ${MORPH_MAX_MS}ms): duration ${im.duration}s, bounce ${im.bounce} → settles ${morphSettle(im)}ms */`);
  lines.push(`  --morph-stiffness: ${mp.stiffness};`);
  lines.push(`  --morph-damping: ${mp.damping};`);
  lines.push(`  --morph-settle: ${morphSettle(im)}ms;`);
  return lines.join("\n");
}

function reducedBlock(spec: MotionSpec): string {
  const rm = spec.reducedMotion;
  const decls = [
    ...Object.keys(spec.springs).flatMap((n) => [
      `--spring-${n}: var(--ease-${rm.springCurve});`,
      `--spring-${n}-duration: var(--motion-${rm.springDuration});`,
    ]),
    `--motion-travel: ${rm.travel};`,
  ];
  const body = (indent: string) => decls.map((d) => `${indent}${d}`).join("\n");
  return [
    "@media (prefers-reduced-motion: reduce) {",
    '  :root:not([data-motion="full"]) {',
    body("    "),
    "  }",
    "}",
    ':root[data-motion="reduced"] {',
    body("  "),
    "}",
  ].join("\n");
}

function injectBlock(css: string, name: string, block: string): string {
  const re = new RegExp(`([ \\t]*/\\* @generated ${name}:start[^\\n]*\\*/\\n)([\\s\\S]*?)([ \\t]*/\\* @generated ${name}:end \\*/)`);
  if (!re.test(css)) fail(`tokens.css is missing the @generated ${name}:start/end markers`);
  return css.replace(re, (_m, start: string, _old: string, end: string) => `${start}${block}\n${end}`);
}

// ─── Tailwind v4 @theme derivation ────────────────────────────────────────
function rootNames(css: string): string[] {
  const start = css.indexOf(":root {");
  if (start < 0) fail("tokens.css has no :root block");
  let depth = 0;
  let end = start;
  for (let i = css.indexOf("{", start); i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}" && --depth === 0) { end = i; break; }
  }
  const body = css.slice(start, end).replace(/\/\*[\s\S]*?\*\//g, "");
  return [...body.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]);
}

const COLOR_PREFIXES = ["bg", "surface", "fg", "muted", "meta", "border", "accent", "success", "warn", "danger", "label-", "separator", "fill-", "system-", "risk-"];

function themeName(token: string): string | null {
  const n = token.slice(2);
  const is = (p: string) => n === p || n.startsWith(p.endsWith("-") ? p : `${p}-`);
  if (n === "motion-travel" || n.endsWith("-filter") || n.endsWith("-sheen")) return null; // no Tailwind namespace
  if (n === "icon-stroke" || n === "kbd-fade" || n === "morph-stiffness" || n === "morph-damping") return null;
  if (n === "morph-settle") return "--duration-morph";
  if (n === "shadow-color") return "--color-shadow";
  if (n === "accent-glow" || n === "control-shadow" || n === "inset-shadow") return `--shadow-${n}`;
  if (n === "titlebar-h") return "--spacing-titlebar";
  if (["titlebar-bg", "titlebar-border", "inset-bg", "highlight"].includes(n) || /^(traffic|control|bubble)-/.test(n) || n === "avatar-bg" || n === "avatar-fg") return `--color-${n}`;
  if (n.startsWith("material-")) return `--color-${n}`;
  if (COLOR_PREFIXES.some(is)) return `--color-${n}`;
  if (n.startsWith("font-")) return `--${n}`;
  if (n.startsWith("weight-")) return `--font-weight-${n.slice(7)}`;
  if (n.startsWith("text-") || n.startsWith("leading-") || n.startsWith("tracking-") || n.startsWith("radius-")) return `--${n}`;
  if (/^space-\d+$/.test(n)) return `--spacing-${n.slice(6)}`;
  if (n.startsWith("section-y-")) return `--spacing-section-${n.slice(10)}`;
  if (n.startsWith("container-gutter-")) return `--spacing-container-${n.slice(17)}`;
  if (n === "container-max") return "--container-max";
  if (n.startsWith("control-") || n.startsWith("icon-") || n.startsWith("avatar-")) return `--spacing-${n}`;
  if (n.startsWith("elev-")) return `--shadow-${n.slice(5)}`;
  if (n === "focus-ring") return "--shadow-focus-ring";
  if (n.startsWith("spring-") && n.endsWith("-duration")) return `--duration-${n.slice(0, -9)}`;
  if (n.startsWith("spring-")) return `--ease-${n}`;
  if (n.startsWith("ease-")) return `--${n}`;
  if (n.startsWith("motion-")) return `--duration-${n.slice(7)}`;
  return fail(`no Tailwind mapping for ${token}; add a rule to themeName() in scripts/tokens.ts`);
}

function tailwind(names: string[], pkg: string): string {
  const lines = [
    `/* ${pkg}: derived from tokens.css by \`bun run tokens:build\`. Never hand-edit; tokens.css is the source of truth. */`,
    '@import "tailwindcss";',
    '@import "./tokens.css";',
    "",
    "@theme {",
  ];
  const skipped: string[] = [];
  for (const name of names) {
    if (name.startsWith("--_")) continue; // package-private helper
    const t = themeName(name);
    if (t === null) skipped.push(name);
    else lines.push(`  ${t}: var(${name});`);
    if (name === "--font-body") lines.push("  --font-sans: var(--font-body);");
  }
  lines.push("}");
  if (skipped.length) lines.push("", `/* Not mapped (no Tailwind namespace): ${skipped.join(", ")} */`);
  return lines.join("\n") + "\n";
}

// ─── motion.ts ────────────────────────────────────────────────────────────
function motionTs(spec: MotionSpec): string {
  const springs = Object.fromEntries(
    Object.entries(spec.springs).map(([n, s]) => [n, { duration: s.duration, bounce: s.bounce, ...springRun(s, spec.springSettle.epsilon, spec.springSettle.samples) }]),
  );
  const curves = Object.fromEntries(Object.entries(spec.curves).map(([n, c]) => [n, c.value]));
  const durations = Object.fromEntries(Object.entries(spec.durations).map(([n, d]) => [n, d.ms]));
  const iconMorph = { duration: spec.iconMorph.duration, bounce: spec.iconMorph.bounce, ...morphParams(spec.iconMorph), settleMs: morphSettle(spec.iconMorph) };
  const j = (v: unknown) => JSON.stringify(v, null, 2);
  return [
    "// Generated from motion.json by `bun run tokens:build`. Do not edit.",
    "// springs: SwiftUI Spring(duration:bounce:) params; stiffness/damping for mass 1;",
    "// runMs + css are the CSS linear() approximation used by tokens.css.",
    `export const springs = ${j(springs)} as const;`,
    "",
    `export const curves = ${j(curves)} as const;`,
    "",
    "/** Milliseconds. */",
    `export const durations = ${j(durations)} as const;`,
    "",
    `export const reducedMotion = ${j(spec.reducedMotion)} as const;`,
    "",
    "/** morphicons spring for icon morphs ({ stiffness, damping }); settleMs ≤ 400 (ADR 0001 M1 exception). */",
    `export const iconMorph = ${j(iconMorph)} as const;`,
    "",
    "export type SpringName = keyof typeof springs;",
    "export type CurveName = keyof typeof curves;",
    "export type DurationName = keyof typeof durations;",
    "",
  ].join("\n");
}

// ─── main ─────────────────────────────────────────────────────────────────
/** Compose a palette variant's tokens.css from its base's (generated) tokens.css and palette.css. */
function composePalette(pkg: Pkg, generated: Map<string, string>): { css: string; base: string } {
  const src = readFileSync(join(pkg.dir, "palette.css"), "utf8");
  const ext = /@extends\s+([a-z][a-z0-9-]*)/.exec(src);
  if (!ext) fail("palette.css must name its base: `@extends <direction>` in its header comment");
  const base = ext![1];
  if (isPalette(base)) fail(`@extends ${base}: a palette must extend a full direction`);
  const baseCss = generated.get(base);
  if (baseCss === undefined) fail(`@extends ${base}: no such direction`);
  const header = /^\/\*[\s\S]*?\*\//.exec(src);
  if (!header) fail("palette.css must start with a header comment");
  const open = src.indexOf(":root {");
  const close = src.lastIndexOf("}");
  if (open < 0 || close < open) fail("palette.css must declare its colours in one :root { } block");
  if (src.slice(close + 1).trim() || src.slice(header![0].length, open).trim()) fail("palette.css holds only its header comment and one :root block");
  const decls = new Map<string, string>();
  for (const raw of src.slice(open + 7, close).split("\n")) {
    const line = raw.trim();
    if (!line || /^\/\*.*\*\/$/.test(line)) continue;
    const m = /^(--[a-z0-9_-]+)\s*:\s*(.+?);\s*(\/\*.*\*\/)?$/.exec(line);
    if (!m) fail(`palette.css: one declaration per line expected, got: ${line}`);
    const [, name, value, comment] = m!;
    if (decls.has(name)) fail(`palette.css declares ${name} twice`);
    if (!name.startsWith("--_") && !PALETTE_TOKENS.some((re) => re.test(name))) fail(`palette.css may set colour tokens only; ${name} belongs to the base`);
    decls.set(name, `  ${name}: ${value};${comment ? ` ${comment}` : ""}`);
  }
  // Swap declarations inside the base's :root block.
  const rootStart = baseCss!.indexOf(":root {");
  const rootEnd = baseCss!.indexOf("\n}", rootStart);
  const lines = baseCss!.slice(rootStart, rootEnd).split("\n");
  const seen = new Set<string>();
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*(--[a-z0-9_-]+)\s*:/.exec(lines[i]);
    if (m && decls.has(m[1])) { lines[i] = decls.get(m[1])!; seen.add(m[1]); }
  }
  const added = [...decls.keys()].filter((n) => !seen.has(n));
  const unknown = added.filter((n) => !n.startsWith("--_"));
  if (unknown.length) fail(`palette.css sets tokens ${base} does not declare: ${unknown.join(", ")}`);
  if (added.length) {
    const firstPrivate = lines.findIndex((l) => /^\s*--_/.test(l));
    lines.splice(firstPrivate < 0 ? 1 : firstPrivate, 0, ...added.map((n) => decls.get(n)!));
  }
  // Drop base helpers nothing references any more (e.g. the base's own accent hue).
  for (let changed = true; changed; ) {
    changed = false;
    const body = lines.join("\n");
    for (let i = lines.length - 1; i >= 0; i--) {
      const m = /^\s*(--_[a-z0-9-]+)\s*:/.exec(lines[i]);
      if (m && !body.includes(`var(${m[1]})`) && !body.includes(`var(${m[1]},`)) { lines.splice(i, 1); changed = true; }
    }
  }
  let out = baseCss!.slice(0, rootStart) + lines.join("\n") + baseCss!.slice(rootEnd);
  const baseHeader = /^\/\*[\s\S]*?\*\//.exec(out);
  out = out.slice(baseHeader ? baseHeader[0].length : 0).replace(/url\("fonts\//g, `url("../${base}/fonts/`);
  const notice = `/* @generated by \`bun run tokens:build\` from ../${base}/tokens.css (everything) + palette.css (colour layer). Do not edit: change palette.css, or ../${base}/tokens.css for type, space, shape, materials and motion. */\n`;
  return { css: notice + header![0].replace(/^(\/\*)\s*@extends\s+[a-z0-9-]+\s*\n/, "$1\n") + out, base };
}

function generatePkg(pkg: Pkg, contract: string[] | null, generated: Map<string, string>) {
  current = pkg.name;
  const tokensCss = join(pkg.dir, "tokens.css");
  let css: string;
  let motionDir = pkg.dir;
  if (pkg.palette) {
    const composed = composePalette(pkg, generated);
    css = composed.css;
    motionDir = join(DIRECTIONS, composed.base);
    if (existsSync(join(pkg.dir, "motion.json"))) fail("a palette variant uses its base's motion.json; remove motion.json here");
  } else {
    css = readFileSync(tokensCss, "utf8");
  }
  const motionJson = join(motionDir, "motion.json");
  if (!existsSync(motionJson)) fail("motion.json is missing");
  const spec = readMotion(motionJson);
  css = injectBlock(css, "motion", motionBlock(spec));
  css = injectBlock(css, "reduced-motion", reducedBlock(spec));
  const names = rootNames(css);
  const dupes = names.filter((n, i) => names.indexOf(n) !== i);
  if (dupes.length) fail(`duplicate tokens in :root: ${[...new Set(dupes)].join(", ")}`);
  const missing = OD_REQUIRED.filter((n) => !names.includes(n));
  if (missing.length) fail(`tokens.css is missing Open Design schema tokens: ${missing.join(", ")}`);
  const pub = names.filter((n) => !n.startsWith("--_"));
  if (contract) {
    const lacking = contract.filter((n) => !pub.includes(n));
    const extra = pub.filter((n) => !contract.includes(n));
    if (lacking.length) fail(`missing contract tokens (declared in system/tokens.css): ${lacking.join(", ")}`);
    if (extra.length) fail(`tokens not in the contract (add them to system/tokens.css, or prefix --_ for private helpers): ${extra.join(", ")}`);
  }
  const outputs = new Map<string, string>([
    [tokensCss, css],
    [join(pkg.dir, "tailwind-v4.css"), tailwind(names, pkg.name)],
    [join(pkg.dir, "motion.ts"), motionTs(spec)],
  ]);
  generated.set(pkg.name, css);
  return { outputs, names: pub };
}

/** screens/directions.js must list exactly the directions on disk (screens load them by id). */
function checkScreenDirections() {
  current = "screens/directions.js";
  const file = join(ROOT, "screens", "directions.js");
  if (!existsSync(file)) fail("missing; it lists the direction ids screens accept");
  const m = /TALKTALK_DIRECTIONS\s*=\s*Object\.freeze\(\[([^\]]*)\]\)/.exec(readFileSync(file, "utf8"));
  if (!m) fail("expected `globalThis.TALKTALK_DIRECTIONS = Object.freeze([...])`");
  const listed = [...m![1].matchAll(/'([a-z0-9-]+)'/g)].map((x) => x[1]);
  const onDisk = PACKAGES.filter((p) => p.name !== "system").map((p) => p.name);
  const missing = onDisk.filter((d) => !listed.includes(d));
  const extra = listed.filter((d) => !onDisk.includes(d));
  if (missing.length || extra.length) fail(`out of sync with directions/: missing ${missing.join(", ") || "none"}; unknown ${extra.join(", ") || "none"}`);
}

function generate() {
  const all = new Map<string, string>();
  const generated = new Map<string, string>();
  let contract: string[] | null = null;
  for (const pkg of PACKAGES) {
    const { outputs, names } = generatePkg(pkg, contract, generated);
    if (!contract) contract = names; // system/ defines the contract
    for (const [f, c] of outputs) all.set(f, c);
  }
  checkScreenDirections();
  current = "all";
  return all;
}

function firstDiff(a: string, b: string): string {
  const al = a.split("\n");
  const bl = b.split("\n");
  for (let i = 0; i < Math.max(al.length, bl.length); i++) {
    if (al[i] !== bl[i]) return `line ${i + 1}\n    on disk:  ${al[i] ?? "<eof>"}\n    expected: ${bl[i] ?? "<eof>"}`;
  }
  return "";
}

const mode = process.argv[2];
const outputs = generate();
const rel = (p: string) => p.slice(ROOT.length + 1);

if (mode === "build") {
  for (const [file, content] of outputs) {
    const before = existsSync(file) ? readFileSync(file, "utf8") : "";
    if (before !== content) writeFileSync(file, content);
    console.log(`${before === content ? "unchanged" : "wrote    "}  ${rel(file)}`);
  }
} else if (mode === "check") {
  let drift = 0;
  for (const [file, content] of outputs) {
    const onDisk = existsSync(file) ? readFileSync(file, "utf8") : "";
    if (onDisk !== content) {
      drift++;
      console.error(`DRIFT  ${rel(file)} — ${firstDiff(onDisk, content)}`);
    } else console.log(`ok     ${rel(file)}`);
  }
  if (drift) fail(`${drift} generated file(s) out of date. Run \`bun run tokens:build\` and commit the result.`);
  console.log(`tokens: generated files match canonical sources (${PACKAGES.map((p) => p.name).join(", ")}).`);
} else {
  fail("usage: bun scripts/tokens.ts <build|check>");
}
