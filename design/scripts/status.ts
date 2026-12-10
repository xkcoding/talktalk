#!/usr/bin/env bun
/**
 * status.ts — the status registry (states.md §8).
 *
 *   bun scripts/status.ts build   write system/status.ts from system/status.json
 *   bun scripts/status.ts check   validate status.json; exit 1 on any error or if status.ts is stale
 *
 * Canonical: system/status.json. Generated: system/status.ts — `type StatusKey`,
 * `STATUS satisfies Record<StatusKey, Spec>`, `KINDS`, `REASONS`, `RISKS`, `COUNTERS`,
 * and `GLYPHS` (the Lucide IconNodes the registry uses, copied from the pinned `lucide`
 * package, ISC), so StatusIndicator needs nothing else to draw or morph a glyph.
 *
 * check:
 *   - schema (kinds, entities, states, reasons, counters, risks; unknown fields rejected)
 *   - every glyph is a CANONICAL Lucide name in the pinned lucide (aliases rejected, with the canonical name)
 *   - transitions (`to`) point at states of the same entity
 *   - no two states of one entity are identical in glyph + kind + label
 *   - labels ≤ 6 characters (reasons excepted)
 *   - reason codes are `<entity>.<state>.<slug>` and listed by their state
 *   - system/status.ts is current
 *   - once the protocol package exists (after step 05), the key set must equal its enum (not yet: reported)
 */
import { readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(ROOT, "system", "status.json");
const OUT = join(ROOT, "system", "status.ts");
const LUCIDE = join(ROOT, "node_modules", "lucide");

const KIND_IDS = ["needs_owner", "unknown", "error", "warning", "active", "queued", "success", "ended", "idle"] as const;
const WHERE = ["R", "H", "W", "I", "B"] as const;
const SPECIAL_GLYPHS = new Set(["@typing"]);
const MAX_LABEL = 6;
const RISK_TONES = new Set(["default", "warning", "danger"]);

type Json = Record<string, unknown>;
type IconNode = [string, Record<string, string>][];

export type Registry = {
  placements: Record<string, string>;
  motions: Record<string, { motion: string; reduced: string }>;
  kinds: Record<string, { role: string; token: string; glyph: string | null; motion: string; priority: number }>;
  entities: Record<string, { label: string; owner: "core" | "shell"; states: Record<string, State> }>;
  reasons: Record<string, string>;
  counters: Record<string, { template: string; cap?: number }>;
  risks: Record<string, { label: string; glyph: string; tone: string; tier: number }>;
};
type State = {
  label: string | null;
  glyph?: string | null;
  kind: string;
  where: string[];
  notify: boolean;
  notifyWhen?: string;
  to: string[];
  reasons?: string[];
  defaultReason?: string;
  after?: { ms: number; label: string };
  showAfterMs?: number;
};

const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const chars = (s: string) => [...s].length;
const strip = (o: Json) => Object.fromEntries(Object.entries(o).filter(([k]) => !k.startsWith("$")));

// ─── Lucide: canonical names and aliases ──────────────────────────────────
const pascalToKebab = (s: string) =>
  s.replace(/([a-z0-9])([A-Z])/g, "$1-$2").replace(/([a-zA-Z])(\d)/g, "$1-$2").toLowerCase();

export function lucideNames(dir = LUCIDE): { canonical: Set<string>; aliases: Map<string, string>; version: string } {
  const icons = join(dir, "dist", "esm", "icons");
  const canonical = new Set(readdirSync(icons).filter((f) => f.endsWith(".mjs")).map((f) => f.slice(0, -4)));
  const aliases = new Map<string, string>();
  const index = readFileSync(join(dir, "dist", "esm", "iconsAndAliases.mjs"), "utf8");
  for (const m of index.matchAll(/export \{([^}]+)\} from '\.\/icons\/([^']+)\.mjs'/g)) {
    const target = m[2];
    for (const part of m[1].matchAll(/default as (\w+)/g)) {
      const name = pascalToKebab(part[1].replace(/Icon$/, ""));
      if (name !== target && !canonical.has(name)) aliases.set(name, target);
    }
  }
  const version = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).version;
  return { canonical, aliases, version };
}

async function iconNode(name: string): Promise<IconNode> {
  const mod = await import(join(LUCIDE, "dist", "esm", "icons", `${name}.mjs`));
  return mod.default as IconNode;
}

// ─── Validation ───────────────────────────────────────────────────────────
export function validate(raw: unknown, lucide = lucideNames()): string[] {
  const errors: string[] = [];
  const err = (path: string, msg: string) => errors.push(`${path}: ${msg}`);
  const allowed = (path: string, o: Json, keys: string[]) => {
    for (const k of Object.keys(o)) if (!k.startsWith("$") && !keys.includes(k)) err(path, `unknown field "${k}"`);
  };
  const glyph = (path: string, g: unknown, nullable: boolean) => {
    if (g === null) {
      if (!nullable) err(path, "glyph must not be null");
      return;
    }
    if (typeof g !== "string" || !g) return err(path, "glyph must be a Lucide name");
    if (SPECIAL_GLYPHS.has(g)) return;
    if (lucide.canonical.has(g)) return;
    const canon = lucide.aliases.get(g);
    err(path, canon ? `glyph "${g}" is an alias in lucide@${lucide.version}; use the canonical name "${canon}"` : `glyph "${g}" does not exist in lucide@${lucide.version}`);
  };

  if (!isObj(raw)) return ["status.json: not an object"];
  allowed("status.json", raw, ["placements", "motions", "kinds", "entities", "reasons", "counters", "risks"]);
  const r = raw as unknown as Registry;

  // placements
  if (!isObj(r.placements) || Object.keys(strip(r.placements)).join() !== WHERE.join()) err("placements", `must be exactly ${WHERE.join(", ")}`);

  // motions
  if (!isObj(r.motions)) err("motions", "missing");
  else
    for (const [id, m] of Object.entries(strip(r.motions as Json))) {
      if (!isObj(m) || typeof m.motion !== "string" || typeof m.reduced !== "string") err(`motions.${id}`, "needs `motion` and `reduced` strings");
      else allowed(`motions.${id}`, m, ["motion", "reduced"]);
    }

  // kinds
  if (!isObj(r.kinds)) err("kinds", "missing");
  else {
    const ids = Object.keys(strip(r.kinds as Json));
    if (ids.join() !== KIND_IDS.join()) err("kinds", `must be exactly, in priority order: ${KIND_IDS.join(", ")}`);
    const prios = new Set<number>();
    for (const id of ids) {
      const k = (r.kinds as Json)[id];
      const p = `kinds.${id}`;
      if (!isObj(k)) {
        err(p, "not an object");
        continue;
      }
      allowed(p, k, ["role", "token", "glyph", "motion", "priority"]);
      if (typeof k.role !== "string" || !k.role) err(p, "role missing");
      if (typeof k.token !== "string" || !/^--[a-z0-9-]+$/.test(k.token)) err(p, "token must be a CSS custom property name");
      glyph(`${p}.glyph`, k.glyph, id === "idle");
      if (id === "idle" && k.glyph !== null) err(`${p}.glyph`, "idle has no glyph");
      if (typeof k.motion !== "string" || !isObj(r.motions) || !(k.motion in r.motions)) err(`${p}.motion`, `unknown motion "${String(k.motion)}"`);
      if (!Number.isInteger(k.priority)) err(`${p}.priority`, "must be an integer");
      else if (prios.has(k.priority as number)) err(`${p}.priority`, `duplicate priority ${k.priority}`);
      else prios.add(k.priority as number);
      if (k.priority !== ids.indexOf(id) + 1) err(`${p}.priority`, `expected ${ids.indexOf(id) + 1} (kinds are listed in priority order)`);
    }
  }

  // reasons
  const reasons = isObj(r.reasons) ? (strip(r.reasons as Json) as Record<string, unknown>) : {};
  if (!isObj(r.reasons)) err("reasons", "missing");
  for (const [code, copy] of Object.entries(reasons)) {
    if (typeof copy !== "string" || !copy) err(`reasons.${code}`, "copy must be a non-empty string");
    const [entity, state, slug, ...rest] = code.split(".");
    if (!slug || rest.length) err(`reasons.${code}`, "code must be <entity>.<state>.<slug>");
    else if (!isObj(r.entities) || !isObj((r.entities as Json)[entity]) || !isObj(((r.entities as Json)[entity] as Json).states) || !(state in ((r.entities as Json)[entity] as { states: Json }).states))
      err(`reasons.${code}`, `no state ${entity}.${state}`);
    else if (!((r.entities[entity].states[state].reasons ?? []) as string[]).includes(slug)) err(`reasons.${code}`, `not listed in ${entity}.${state}.reasons`);
  }

  // entities
  if (!isObj(r.entities)) err("entities", "missing");
  else
    for (const [eid, e] of Object.entries(strip(r.entities as Json))) {
      const ep = `entities.${eid}`;
      if (!/^[a-z][a-z_]*$/.test(eid)) err(ep, "entity id must be snake_case");
      if (!isObj(e)) {
        err(ep, "not an object");
        continue;
      }
      allowed(ep, e, ["label", "owner", "states"]);
      if (typeof e.label !== "string" || !e.label) err(ep, "label missing");
      if (e.owner !== "core" && e.owner !== "shell") err(ep, 'owner must be "core" or "shell"');
      if (!isObj(e.states) || !Object.keys(strip(e.states)).length) {
        err(ep, "states missing");
        continue;
      }
      const states = strip(e.states) as Record<string, State>;
      const seen = new Map<string, string>();
      for (const [sid, s] of Object.entries(states)) {
        const p = `${eid}.${sid}`;
        if (!/^[a-z][a-z_]*$/.test(sid)) err(p, "state id must be snake_case");
        if (!isObj(s)) {
          err(p, "not an object");
          continue;
        }
        allowed(p, s as unknown as Json, ["label", "glyph", "kind", "where", "notify", "notifyWhen", "to", "reasons", "defaultReason", "after", "showAfterMs"]);
        const kind = isObj(r.kinds) ? (r.kinds as Registry["kinds"])[s.kind] : undefined;
        if (!kind) err(`${p}.kind`, `unknown kind "${s.kind}"`);
        if (s.label === null) {
          if (s.kind !== "idle") err(`${p}.label`, "only idle states may have no label (no indicator)");
          if (Array.isArray(s.where) && s.where.length) err(`${p}.where`, "a state without a label has no placements");
        } else if (typeof s.label !== "string" || !s.label) err(`${p}.label`, "must be a non-empty string or null");
        else if (chars(s.label) > MAX_LABEL) err(`${p}.label`, `"${s.label}" is ${chars(s.label)} characters (max ${MAX_LABEL}; put the rest in a reason)`);
        if ("glyph" in s) glyph(`${p}.glyph`, s.glyph, true);
        if (!Array.isArray(s.where) || s.where.some((w) => !(WHERE as readonly string[]).includes(w))) err(`${p}.where`, `must be a list of ${WHERE.join(" ")}`);
        else if (new Set(s.where).size !== s.where.length) err(`${p}.where`, "duplicate placement");
        if (typeof s.notify !== "boolean") err(`${p}.notify`, "must be a boolean");
        if (s.notifyWhen !== undefined && (typeof s.notifyWhen !== "string" || !s.notify)) err(`${p}.notifyWhen`, "only with notify: true, as a string");
        if (!Array.isArray(s.to)) err(`${p}.to`, "must be a list of states");
        else
          for (const t of s.to) {
            if (!(t in states)) err(`${p}.to`, `transition to unknown state "${eid}.${t}"`);
            if (t === sid) err(`${p}.to`, "transition to itself");
          }
        if (s.reasons !== undefined) {
          if (!Array.isArray(s.reasons) || !s.reasons.length) err(`${p}.reasons`, "must be a non-empty list");
          else for (const slug of s.reasons) if (!(`${eid}.${sid}.${slug}` in reasons)) err(`${p}.reasons`, `no copy for reason "${eid}.${sid}.${slug}"`);
        }
        if (s.defaultReason !== undefined && !(s.reasons ?? []).includes(s.defaultReason)) err(`${p}.defaultReason`, "must be one of the state's reasons");
        if (s.after !== undefined) {
          if (!isObj(s.after) || !Number.isInteger(s.after.ms) || s.after.ms <= 0 || typeof s.after.label !== "string") err(`${p}.after`, "needs { ms: integer > 0, label }");
          else if (chars(s.after.label) > MAX_LABEL) err(`${p}.after.label`, `"${s.after.label}" is ${chars(s.after.label)} characters (max ${MAX_LABEL})`);
          else if (kind && s.kind !== "active") err(`${p}.after`, "only active states change label over time");
        }
        if (s.showAfterMs !== undefined && (!Number.isInteger(s.showAfterMs) || s.showAfterMs <= 0)) err(`${p}.showAfterMs`, "must be an integer > 0");
        if (kind) {
          const g = "glyph" in s ? s.glyph : kind.glyph;
          const sig = `${g ?? "—"} + ${s.kind} + ${s.label ?? "—"}`;
          if (seen.has(sig)) err(p, `identical to ${eid}.${seen.get(sig)} (glyph + kind + label: ${sig})`);
          else seen.set(sig, sid);
          if (g === null && s.label !== null && s.kind !== "idle") err(`${p}.glyph`, "only idle states may have no glyph");
        }
      }
    }

  // counters
  if (!isObj(r.counters)) err("counters", "missing");
  else
    for (const [id, c] of Object.entries(strip(r.counters as Json))) {
      if (!isObj(c) || typeof c.template !== "string" || !c.template.includes("{n}")) err(`counters.${id}`, "needs a template containing {n}");
      else {
        allowed(`counters.${id}`, c, ["template", "cap"]);
        if (c.cap !== undefined && (!Number.isInteger(c.cap) || (c.cap as number) < 1)) err(`counters.${id}.cap`, "must be an integer ≥ 1");
      }
    }

  // risks
  if (!isObj(r.risks)) err("risks", "missing");
  else
    for (const [id, k] of Object.entries(strip(r.risks as Json))) {
      const p = `risks.${id}`;
      if (!isObj(k)) {
        err(p, "not an object");
        continue;
      }
      allowed(p, k, ["label", "glyph", "tone", "tier"]);
      if (typeof k.label !== "string" || !k.label) err(p, "label missing");
      else if (chars(k.label) > MAX_LABEL) err(`${p}.label`, `"${k.label}" is longer than ${MAX_LABEL} characters`);
      glyph(`${p}.glyph`, k.glyph, false);
      if (!RISK_TONES.has(k.tone as string)) err(`${p}.tone`, `must be one of ${[...RISK_TONES].join(", ")}`);
      if (![1, 2, 3].includes(k.tier as number)) err(`${p}.tier`, "must be 1, 2 or 3");
    }

  return errors;
}

// ─── Generation ───────────────────────────────────────────────────────────
const camelKey = (s: string) => s.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
const cssKind = (k: string) => `--status-${k.replace(/_/g, "-")}-fg`;
const J = (v: unknown) => JSON.stringify(v);

export function glyphsUsed(r: Registry): string[] {
  const names = new Set<string>();
  for (const k of Object.values(strip(r.kinds as unknown as Json)) as Registry["kinds"][string][]) if (k.glyph) names.add(k.glyph);
  for (const e of Object.values(strip(r.entities as unknown as Json)) as Registry["entities"][string][])
    for (const s of Object.values(strip(e.states as unknown as Json)) as State[]) if (s.glyph) names.add(s.glyph);
  for (const k of Object.values(strip(r.risks as unknown as Json)) as Registry["risks"][string][]) names.add(k.glyph);
  return [...names].filter((n) => !SPECIAL_GLYPHS.has(n)).sort();
}

export async function generate(r: Registry): Promise<string> {
  const lucide = lucideNames();
  const kinds = strip(r.kinds as unknown as Json) as Registry["kinds"];
  const entities = strip(r.entities as unknown as Json) as Registry["entities"];
  const risks = strip(r.risks as unknown as Json) as Registry["risks"];
  const counters = strip(r.counters as unknown as Json) as Registry["counters"];
  const motions = strip(r.motions as unknown as Json) as Registry["motions"];
  const glyphs = glyphsUsed(r);
  const keys: string[] = [];
  const statusLines: string[] = [];
  for (const [eid, e] of Object.entries(entities)) {
    for (const [sid, s0] of Object.entries(strip(e.states as unknown as Json)) as [string, State][]) {
      const key = `${eid}.${sid}`;
      keys.push(key);
      const glyph = s0.glyph !== undefined ? s0.glyph : kinds[s0.kind].glyph;
      const spec: Record<string, unknown> = {
        entity: eid,
        state: sid,
        label: s0.label,
        glyph,
        kind: s0.kind,
        where: s0.where,
        notify: s0.notify,
        ...(s0.notifyWhen ? { notifyWhen: s0.notifyWhen } : {}),
        to: s0.to.map((t) => `${eid}.${t}`),
        reasons: (s0.reasons ?? []).map((slug) => `${key}.${slug}`),
        ...(s0.defaultReason ? { defaultReason: `${key}.${s0.defaultReason}` } : {}),
        ...(s0.after ? { after: s0.after } : {}),
        ...(s0.showAfterMs ? { showAfterMs: s0.showAfterMs } : {}),
      };
      statusLines.push(`  ${J(key)}: ${J(spec)},`);
    }
  }
  const nodes = await Promise.all(glyphs.map(async (g) => `  ${J(g)}: ${J(await iconNode(g))},`));
  const union = (xs: string[]) => (xs.length ? xs.map((x) => J(x)).join(" | ") : "never");

  return [
    `// Generated from status.json by \`bun run status:build\`. Do not edit.`,
    `// GLYPHS: Lucide IconNodes from lucide@${lucide.version} (ISC, see vendor/lucide-LICENSE), 24-unit grid.`,
    ``,
    `export type IconNode = ReadonlyArray<readonly [string, Readonly<Record<string, string>>]>;`,
    `export type KindId = ${union(Object.keys(kinds))};`,
    `export type Where = ${union([...WHERE])};`,
    `export type MotionId = ${union(Object.keys(motions))};`,
    `export type GlyphName = ${union(glyphs)};`,
    `export type Glyph = GlyphName | ${union([...SPECIAL_GLYPHS])};`,
    `export type EntityId = ${union(Object.keys(entities))};`,
    `export type StatusKey =`,
    ...keys.map((k, i) => `  | ${J(k)}${i === keys.length - 1 ? ";" : ""}`),
    `export type ReasonCode = ${union(Object.keys(strip(r.reasons as unknown as Json)))};`,
    `/** Reason codes valid for one status key. */`,
    "export type ReasonOf<K extends StatusKey> = Extract<ReasonCode, `${K}.${string}`>;",
    `export type RiskId = ${union(Object.keys(risks))};`,
    `export type CounterId = ${union(Object.keys(counters))};`,
    ``,
    `export type Kind = { role: string; token: string; cssVar: string; glyph: GlyphName | null; motion: MotionId; priority: number };`,
    `export type Spec = {`,
    `  entity: EntityId;`,
    `  state: string;`,
    `  /** null: the state shows no indicator. */`,
    `  label: string | null;`,
    `  glyph: Glyph | null;`,
    `  kind: KindId;`,
    `  where: readonly Where[];`,
    `  notify: boolean;`,
    `  notifyWhen?: string;`,
    `  to: readonly StatusKey[];`,
    `  reasons: readonly ReasonCode[];`,
    `  defaultReason?: ReasonCode;`,
    `  /** Active states whose label changes after a wait (approval.sending → 等待对方确认). */`,
    `  after?: { readonly ms: number; readonly label: string };`,
    `  /** Not rendered before this long since \`since\` (states.md §4: nothing under 1 s). */`,
    `  showAfterMs?: number;`,
    `};`,
    ``,
    `/** Status kinds in priority order (1 = shown first when aggregating). cssVar is the theme alias (palettes.ts → themes.css). */`,
    `export const KINDS = {`,
    ...Object.entries(kinds).map(([id, k]) => `  ${camelKey(id) === id ? id : J(id)}: ${J({ role: k.role, token: k.token, cssVar: cssKind(id), glyph: k.glyph, motion: k.motion, priority: k.priority })},`),
    `} as const satisfies Record<KindId, Kind>;`,
    ``,
    `export const MOTIONS = ${J(motions)} as const satisfies Record<MotionId, { motion: string; reduced: string }>;`,
    ``,
    `export const ENTITIES = {`,
    ...Object.entries(entities).map(([eid, e]) => `  ${eid}: ${J({ label: e.label, owner: e.owner, states: Object.keys(strip(e.states as unknown as Json)).map((s) => `${eid}.${s}`) })},`),
    `} as const satisfies Record<EntityId, { label: string; owner: "core" | "shell"; states: readonly StatusKey[] }>;`,
    ``,
    `export const STATUS = {`,
    ...statusLines,
    `} as const satisfies Record<StatusKey, Spec>;`,
    ``,
    `export const REASONS = ${J(strip(r.reasons as unknown as Json))} as const satisfies Record<ReasonCode, string>;`,
    ``,
    `export const COUNTERS = ${J(counters)} as const satisfies Record<CounterId, { template: string; cap?: number }>;`,
    ``,
    `export const RISKS = ${J(risks)} as const satisfies Record<RiskId, { label: string; glyph: GlyphName; tone: "default" | "warning" | "danger"; tier: 1 | 2 | 3 }>;`,
    ``,
    `export const GLYPHS = {`,
    ...nodes,
    `} as const satisfies Record<GlyphName, IconNode>;`,
    ``,
  ].join("\n");
}

// ─── CLI ──────────────────────────────────────────────────────────────────
if (import.meta.main) {
  const mode = process.argv[2];
  const raw = JSON.parse(readFileSync(SRC, "utf8"));
  const errors = validate(raw);
  if (errors.length) {
    for (const e of errors) console.error(`status.json  ${e}`);
    console.error(`\nstatus: ${errors.length} error(s).`);
    process.exit(1);
  }
  const want = await generate(raw as Registry);
  const r = raw as Registry;
  const nStates = Object.values(strip(r.entities as unknown as Json)).reduce((n, e) => n + Object.keys(strip((e as Registry["entities"][string]).states as unknown as Json)).length, 0);
  if (mode === "build") {
    const before = existsSync(OUT) ? readFileSync(OUT, "utf8") : "";
    if (before !== want) writeFileSync(OUT, want);
    console.log(`${before === want ? "unchanged" : "wrote    "}  system/status.ts (${nStates} states, ${glyphsUsed(r).length} glyphs)`);
  } else if (mode === "check") {
    if (!existsSync(OUT) || readFileSync(OUT, "utf8") !== want) {
      console.error("status: system/status.ts is stale. Run `bun run status:build`.");
      process.exit(1);
    }
    console.log(`status: ${nStates} states in ${Object.keys(strip(r.entities as unknown as Json)).length} entities valid; ${glyphsUsed(r).length} glyphs canonical in lucide@${lucideNames().version}; status.ts current.`);
    console.log("status: protocol enum not present yet (after step 05); key-set equality not checked.");
  } else {
    console.error("usage: bun scripts/status.ts <build|check>");
    process.exit(1);
  }
}
