/* Palette candidates for the HeroUI prototype (owner choice pending, ADR 0002 §2.6).
 *
 * Each palette is a real HeroUI theme: `scripts/themes.ts` turns this file into `src/themes.css`,
 * one `[data-theme="<id>"]` (light) and one `[data-theme="<id>-dark"]` block per palette, overriding
 * HeroUI's base tokens. HeroUI's own calculated tokens (hover, soft, separators) still come from its
 * `.light` / `.dark` blocks, so `<html>` carries both the class and the data-theme.
 * `default` is HeroUI's own theme (`data-theme="light" | "dark"`) with AA patches only.
 *
 * Structure, radii, type and shadows stay HeroUI's. Only colour changes. Flat surfaces, no glass.
 *
 * Roles beyond HeroUI's tokens:
 *   accentText  → --accent-soft-foreground (tinted text on neutral, soft accent chips)
 *   *Text       → --{success,warning,danger}-soft-foreground: the AA text colour of each status
 *                 (HeroUI's --success / --danger are fills and are too light for text)
 *   bubble      → --bubble / --bubble-foreground: the owner's message
 *   code        → --code-*: Shiki token colours (see highlight.ts)
 *   avatar      → --avatar: fill of the default Avatar fallback (index.css; HeroUI's --default if unset)
 *   avatarRing  → --avatar-ring: outer hairline on every Avatar, so the owner's bubble-coloured one shows too
 *   fieldBorder → --field-border (+ a 1px field border width): a visible outline for form fields
 *   keycap      → --keycap-on-accent: box-shadow of the shortcut keycap on the primary button
 *   --status-<kind>-fg → alias of the kind's colour role (system/status.json `kinds`, states.md §6.1), declared
 *                 in every theme block so it resolves inside each theme scope; StatusIndicator paints only with these
 * Risk tiers (system/DESIGN.md): outside scope = default (neutral), external = warning,
 * irreversible / credential = danger. Primary and focus must never read as either tier.
 */

import { KINDS } from "../../../system/status.ts";

export type Code = { keyword: string; fn: string; type: string; string: string; constant: string; comment: string; punct: string };

export type Base = {
  background: string;
  foreground: string;
  surface: string;
  surface2: string;
  surface3: string;
  default: string;
  muted: string;
  border: string;
  separator: string;
  field: string;
  accent: string;
  accentFg: string;
  focus: string;
  link: string;
  success: string;
  successFg: string;
  warning: string;
  warningFg: string;
  danger: string;
  dangerFg: string;
};

export type App = {
  accentText: string;
  successText: string;
  warningText: string;
  dangerText: string;
  bubble: string;
  bubbleFg: string;
  code: Code;
  avatar?: string;
  avatarRing?: string;
  fieldBorder?: string;
  keycap?: string;
};

export type Scheme = Partial<Base> & App;

export type Palette = {
  id: string;
  name: string;
  character: string;
  light: Scheme;
  dark: Scheme;
};

/* ── Neutral families ───────────────────────────────────────────── */

type Neutrals = Pick<Base, "background" | "foreground" | "surface" | "surface2" | "surface3" | "default" | "muted" | "border" | "separator" | "field">;

const n = (background: string, foreground: string, surface: string, surface2: string, surface3: string, def: string, muted: string, border: string, separator: string): Neutrals => ({
  background,
  foreground,
  surface,
  surface2,
  surface3,
  default: def,
  muted,
  border,
  separator,
  field: surface,
});

const graphite = {
  light: n("#f3f3f4", "#1b1b1e", "#ffffff", "#efeff1", "#e8e8eb", "#ebebed", "#5d5d65", "#dedee2", "#e7e7ea"),
  dark: n("#111113", "#f2f2f3", "#1c1c1f", "#242428", "#2b2b2f", "#2a2a2e", "#a3a3ab", "#323237", "#26262a"),
};
const coolPaper = {
  light: n("#f2f3f6", "#15161c", "#ffffff", "#eef0f4", "#e7e9ee", "#e9ebf0", "#565b6a", "#dcdfe6", "#e5e7ec"),
  dark: n("#101117", "#eef0f6", "#1b1d25", "#23252e", "#2a2c36", "#292b35", "#a3a7b8", "#31343f", "#252731"),
};
const stone = {
  light: n("#f4f2ee", "#1d1b17", "#fffefb", "#f0ede7", "#e9e5de", "#ebe7e0", "#5d584e", "#e0dbd2", "#e8e4dc"),
  dark: n("#131210", "#f2f0ea", "#1e1c19", "#262420", "#2d2a26", "#2c2925", "#aba597", "#35322c", "#292622"),
};
const creamNavy = {
  light: n("#f7f3ea", "#1a2033", "#fffdf7", "#f2ede2", "#ebe5d8", "#ede7da", "#525a6d", "#e2dccd", "#ebe5d8"),
  dark: n("#0f1523", "#eef1f8", "#1a2235", "#212a40", "#273148", "#263046", "#a6aec4", "#2e3852", "#232c42"),
};
const grey = {
  light: n("#f4f4f4", "#161616", "#ffffff", "#f0f0f0", "#e9e9e9", "#ebebeb", "#5c5c5c", "#dedede", "#e6e6e6"),
  dark: n("#111111", "#f0f0f0", "#1c1c1c", "#242424", "#2b2b2b", "#2a2a2a", "#a6a6a6", "#323232", "#262626"),
};
const slate = {
  light: n("#f1f3f6", "#141a21", "#ffffff", "#edf0f4", "#e6eaef", "#e8ecf0", "#536070", "#dbe0e7", "#e4e8ed"),
  dark: n("#0f1318", "#edf1f5", "#1a1f26", "#222830", "#293038", "#283038", "#a3afbd", "#303842", "#242a33"),
};
const warmInk = {
  light: n("#f6f4ef", "#1a1814", "#fffdf9", "#f1eee8", "#eae6de", "#ece8e1", "#5d584f", "#e1dcd3", "#e9e5dd"),
  dark: n("#171513", "#efebe4", "#211f1c", "#292623", "#302d29", "#2f2c28", "#aaa498", "#38342f", "#2c2925"),
};
const sageNeutral = {
  light: n("#f4f3ef", "#1b1d19", "#fffffc", "#efeee9", "#e8e7e1", "#eae9e3", "#5a5c54", "#dfded7", "#e7e6df"),
  dark: n("#121311", "#eeefe9", "#1c1e1b", "#242622", "#2b2d29", "#2a2c28", "#a6a99f", "#33352f", "#272925"),
};
const duskNeutral = {
  light: n("#eef0f2", "#1c232b", "#fafbfc", "#e9ecef", "#e2e6ea", "#e4e8ec", "#535e6a", "#d8dde3", "#e1e5e9"),
  dark: n("#141a22", "#e6ebf1", "#1c2430", "#232c39", "#2a3442", "#293341", "#9eabbb", "#313c4b", "#26303d"),
};

/* ── Status sets ────────────────────────────────────────────────── */

type Status = Pick<Base, "success" | "successFg" | "warning" | "warningFg" | "danger" | "dangerFg"> & Pick<App, "successText" | "warningText" | "dangerText">;

const st = (success: string, successFg: string, successText: string, warning: string, warningFg: string, warningText: string, danger: string, dangerFg: string, dangerText: string): Status => ({
  success,
  successFg,
  successText,
  warning,
  warningFg,
  warningText,
  danger,
  dangerFg,
  dangerText,
});

/** Green / orange / red: for palettes whose primary is cool or neutral. */
const classic = {
  light: st("#1f8a4c", "#ffffff", "#17693a", "#e08a1e", "#2b1700", "#8f4a06", "#d03838", "#ffffff", "#b3192d"),
  dark: st("#46c27e", "#04210f", "#6ad99c", "#f0a64a", "#2b1700", "#ffb46b", "#f07272", "#2a0507", "#ff8b94"),
};

const code = (keyword: string, fn: string, type: string, string: string, constant: string, comment: string, punct: string): Code => ({ keyword, fn, type, string, constant, comment, punct });

/* ── Warm family (warm-ink neutrals, orange-red primaries) ───────── */

/** Shared by every warm-* theme: visible avatar circles in light, a visible field outline in dark,
 *  and a hairline keycap on the primary button so the shortcut hint does not fade into the fill. */
const keycap = "inset 0 0 0 1px color-mix(in oklab, var(--accent-foreground) 38%, transparent)";
const warmFix = {
  light: { avatar: "#d9d1c3", avatarRing: "#d3cbbd", keycap },
  dark: { fieldBorder: "#706a60", keycap },
};

/** Risk tiers and status for the orange-red primaries. External = olive-mustard, irreversible /
 *  credential = wine-magenta, success = leaf green. None of them sits on the orange-red hue band. */
const warmTiers = {
  light: st("#2f8a50", "#ffffff", "#226a3c", "#c4af31", "#2a2200", "#655d00", "#9b2065", "#ffffff", "#912061"),
  dark: st("#5cc07e", "#06200f", "#7fd59a", "#ddc458", "#2a2200", "#ddcc6b", "#d160a9", "#24030f", "#ef90cb"),
};

/** Warm orange-red theme: warm-ink neutrals and bubble, a neutral ink focus ring, code tinted by the primary. */
const warmRed = (
  l: { accent: string; accentFg: string; accentText: string },
  d: { accent: string; accentFg: string; accentText: string },
): Pick<Palette, "light" | "dark"> => ({
  light: {
    ...warmInk.light,
    ...l,
    focus: "#2a251e",
    link: l.accentText,
    ...warmTiers.light,
    bubble: "#ebe5da",
    bubbleFg: "#2a251e",
    code: code("#4a3f35", l.accentText, "#376479", "#406a46", "#7e5c2a", "#5d584f", "#5d584f"),
    ...warmFix.light,
  },
  dark: {
    ...warmInk.dark,
    ...d,
    focus: "#e3ddd2",
    link: d.accentText,
    ...warmTiers.dark,
    bubble: "#34302a",
    bubbleFg: "#efebe4",
    code: code("#d8cbb8", d.accentText, "#94c7db", "#a8cfa8", "#e0bf89", "#aaa498", "#bdb7ab"),
    ...warmFix.dark,
  },
});

/* ── Palettes ───────────────────────────────────────────────────── */

export const PALETTES: Palette[] = [
  {
    id: "default",
    name: "HeroUI default",
    character: "HeroUI's own zinc neutrals and bright blue; AA-patched where it fell short.",
    // Base tokens stay HeroUI's except the AA patches below (listed in the README).
    light: {
      accent: "oklch(0.5600 0.195 253.83)", // HeroUI 0.6204 → white label was 3.58:1
      muted: "oklch(0.5100 0.0138 285.94)", // HeroUI 0.5517 → 4.05:1 on Kbd / default fill
      danger: "oklch(0.5500 0.2328 25.74)", // HeroUI 0.6532 → white badge label was 3.47:1
      accentText: "oklch(0.5000 0.195 253.83)",
      successText: "#17693a",
      warningText: "#8a4b00",
      dangerText: "#b4122b",
      bubble: "oklch(0.9524 0.0013 286.37)",
      bubbleFg: "oklch(0.2103 0.0059 285.89)",
      code: code("#7c3aad", "#1d5fc0", "#9a4f12", "#17713f", "#0b6a85", "oklch(0.5100 0.0138 285.94)", "oklch(0.4600 0.0138 285.94)"),
    },
    dark: {
      accent: "oklch(0.5600 0.195 253.83)", // same patch as light (HeroUI declares --accent once, on :root)
      danger: "oklch(0.5600 0.1967 24.63)", // HeroUI 0.594 → white badge label was 4.34:1
      accentText: "oklch(0.7600 0.13 253.83)",
      successText: "#6ad99c",
      warningText: "#ffb84d",
      dangerText: "#ff8a8a",
      bubble: "oklch(0.257 0.0037 286.14)",
      bubbleFg: "oklch(0.9911 0 0)",
      code: code("#c9a2ff", "#79b0ff", "#f0a660", "#6fd59a", "#6cc8e0", "oklch(70.5% 0.015 286.067)", "oklch(78% 0.012 286)"),
    },
  },
  {
    id: "graphite-coral",
    name: "Graphite · coral",
    character: "Neutral graphite, one warm coral button, the owner in solid graphite.",
    light: {
      ...graphite.light,
      accent: "#ff7a5c",
      accentFg: "#2a0b03",
      accentText: "#a33d14",
      focus: "#a33d14",
      link: "#a33d14",
      ...st("#22975a", "#ffffff", "#1b6a3a", "#c9a010", "#2a2200", "#6e5a00", "#cc1f6c", "#ffffff", "#ab1457"),
      bubble: "#303035",
      bubbleFg: "#f4f4f5",
      code: code("#5b4b8a", "#a33d14", "#6e5a00", "#2f6b3a", "#8a4500", "#5d5d65", "#5d5d65"),
    },
    dark: {
      ...graphite.dark,
      accent: "#ff8a6d",
      accentFg: "#2a0b03",
      accentText: "#ffa184",
      focus: "#ffa184",
      link: "#ffa184",
      ...st("#3fbf7a", "#04210f", "#6ad99c", "#e0b440", "#2a2200", "#f0c052", "#f06aa8", "#2a0615", "#ff86c4"),
      bubble: "#3d3d44",
      bubbleFg: "#f2f2f3",
      code: code("#b8a8e8", "#ffa184", "#f0c052", "#8fd6a0", "#ffb07a", "#a3a3ab", "#b8b8bf"),
    },
  },
  {
    id: "ink-indigo",
    name: "Ink · indigo",
    character: "Cool near-neutral paper, one deep electric indigo, the owner in quiet steel.",
    light: {
      ...coolPaper.light,
      accent: "#3a33ec",
      accentFg: "#fbfbff",
      accentText: "#3a32d6",
      focus: "#3a33ec",
      link: "#3a32d6",
      ...classic.light,
      warning: "#f08a24",
      warningText: "#9a4c08",
      bubble: "#e0e5ee",
      bubbleFg: "#1f2a44",
      code: code("#7a2f8f", "#3a32d6", "#9a4c08", "#1f6b45", "#0b6680", "#565b6a", "#565b6a"),
    },
    dark: {
      ...coolPaper.dark,
      accent: "#4d47f0",
      accentFg: "#fbfbff",
      accentText: "#a3acff",
      focus: "#a3acff",
      link: "#a3acff",
      ...classic.dark,
      bubble: "#2a3142",
      bubbleFg: "#dfe5f5",
      code: code("#e0a0f0", "#a3acff", "#ffb46b", "#7fd8a6", "#7cc8e6", "#a3a7b8", "#b8bccb"),
    },
  },
  {
    id: "stone-emerald",
    name: "Stone · emerald",
    character: "Warm stone paper, one rich emerald, the owner in sand. A well-made notebook.",
    light: {
      ...stone.light,
      accent: "#0a6449",
      accentFg: "#fbfffd",
      accentText: "#0a6650",
      focus: "#0a6449",
      link: "#0a6650",
      ...st("#4f9a1e", "#ffffff", "#3d6a0c", "#e8801f", "#2b1500", "#9c4a0a", "#d03a45", "#ffffff", "#a8173f"),
      bubble: "#e8dfcf",
      bubbleFg: "#3d321f",
      code: code("#6e4a2a", "#0a6650", "#9c4a0a", "#4a6a12", "#6a4a9a", "#5d584e", "#5d584e"),
    },
    dark: {
      ...stone.dark,
      accent: "#34d3a8",
      accentFg: "#032419",
      accentText: "#5fe0bd",
      focus: "#5fe0bd",
      link: "#5fe0bd",
      ...st("#8fd04f", "#122300", "#a3dd69", "#f0a050", "#2b1500", "#ffb06b", "#f07a85", "#2a0509", "#ff8a9e"),
      bubble: "#3b352b",
      bubbleFg: "#efe6d5",
      code: code("#d8b48f", "#5fe0bd", "#ffb06b", "#b5dd7a", "#c0a8f0", "#aba597", "#c0bbae"),
    },
  },
  {
    id: "navy-amber",
    name: "Navy · amber",
    character: "Cream by day, deep navy by night, one honey-amber button. A desk lamp.",
    light: {
      ...creamNavy.light,
      accent: "#f5b331",
      accentFg: "#2b1a00",
      accentText: "#7a5b00",
      focus: "#7a5b00",
      link: "#7a5b00",
      ...st("#1f9a5a", "#ffffff", "#13693c", "#e2562a", "#ffffff", "#a63b10", "#c81a6c", "#ffffff", "#a8145a"),
      bubble: "#25304e",
      bubbleFg: "#f6f2e8",
      code: code("#34458a", "#7a5b00", "#a63b10", "#2f6b45", "#6a3f9a", "#525a6d", "#525a6d"),
    },
    dark: {
      ...creamNavy.dark,
      accent: "#ffc24d",
      accentFg: "#2b1a00",
      accentText: "#ffc861",
      focus: "#ffc861",
      link: "#ffc861",
      ...st("#4fcf8a", "#04210f", "#64db9b", "#ff7a52", "#2a0a00", "#ff8a6a", "#f067a8", "#2a0615", "#ff92cf"),
      bubble: "#2f3d63",
      bubbleFg: "#eaeffb",
      code: code("#a8b8ff", "#ffc861", "#ff8a6a", "#8fd8a8", "#c8a8ff", "#a6aec4", "#bcc3d6"),
    },
  },
  {
    id: "mono-red",
    name: "Mono · red",
    character: "Colourless greys and one signal-red button, like a hardware record lamp.",
    light: {
      ...grey.light,
      accent: "#ab1610",
      accentFg: "#fffafa",
      accentText: "#a8150f",
      focus: "#ab1610",
      link: "#a8150f",
      ...st("#1f9a55", "#ffffff", "#1b6a3b", "#d99a16", "#2a1c00", "#7d5400", "#c2177a", "#ffffff", "#a3126b"),
      bubble: "#e1e1e1",
      bubbleFg: "#1d1d1d",
      code: code("#3a3a3a", "#a8150f", "#7d5400", "#2f6b3a", "#4f4f9a", "#5c5c5c", "#5c5c5c"),
    },
    dark: {
      ...grey.dark,
      accent: "#b81a13",
      accentFg: "#fffafa",
      accentText: "#ff8a78",
      focus: "#ff8a78",
      link: "#ff8a78",
      ...st("#4cc883", "#04210f", "#63d897", "#f2bf55", "#2a1c00", "#f2bf55", "#f070b8", "#2a0619", "#ff8fcb"),
      bubble: "#333333",
      bubbleFg: "#f0f0f0",
      code: code("#d6d6d6", "#ff8a78", "#f2bf55", "#8fd6a0", "#b0b0ff", "#a6a6a6", "#bdbdbd"),
    },
  },
  {
    id: "slate-lime",
    name: "Slate · lime",
    character: "Cool slate with a volt-lime button and deep olive text; success moves to teal.",
    light: {
      ...slate.light,
      accent: "#bdee3f",
      accentFg: "#1a2400",
      accentText: "#4a6a00",
      focus: "#4a6a00",
      link: "#4a6a00",
      ...st("#12a08a", "#ffffff", "#0b6b5c", "#f08a24", "#2b1700", "#9a4c06", "#d93545", "#ffffff", "#ad1a3c"),
      bubble: "#dbe3ed",
      bubbleFg: "#203047",
      code: code("#3f5a8a", "#4a6a00", "#9a4c06", "#0b6b5c", "#7a4a9a", "#536070", "#536070"),
    },
    dark: {
      ...slate.dark,
      accent: "#c4f24a",
      accentFg: "#1a2400",
      accentText: "#c4f24a",
      focus: "#c4f24a",
      link: "#c4f24a",
      ...st("#3fd0b5", "#00211b", "#4fdcc2", "#f5a050", "#2b1700", "#ffb066", "#f07080", "#2a0509", "#ff8a9a"),
      bubble: "#2c3747",
      bubbleFg: "#dfe7f2",
      code: code("#9fb8e8", "#c4f24a", "#ffb066", "#6fe0c8", "#d0a8f0", "#a3afbd", "#bac4d0"),
    },
  },
  {
    id: "mono",
    name: "Mono",
    character: "Neutral first: the primary is the ink itself; colour appears only for status and risk.",
    light: {
      ...grey.light,
      accent: "#1c1c1c",
      accentFg: "#fafafa",
      accentText: "#1c1c1c",
      focus: "#1c1c1c",
      link: "#161616",
      ...classic.light,
      bubble: "#e6e6e6",
      bubbleFg: "#161616",
      code: code("#161616", "#333333", "#626262", "#3e5c52", "#444444", "#6a6a6a", "#5c5c5c"),
    },
    dark: {
      ...grey.dark,
      accent: "#ededed",
      accentFg: "#141414",
      accentText: "#ededed",
      focus: "#ededed",
      link: "#f0f0f0",
      ...classic.dark,
      bubble: "#2e2e2e",
      bubbleFg: "#f0f0f0",
      code: code("#f0f0f0", "#dcdcdc", "#a8a8a8", "#a6c8bc", "#c8c8c8", "#9a9a9a", "#b0b0b0"),
    },
  },
  {
    id: "warm-ink",
    name: "Warm ink",
    character: "Warm off-white and charcoal, an ink-black button, a muted clay only for links and focus.",
    light: {
      ...warmInk.light,
      accent: "#1f1c18",
      accentFg: "#fbf8f2",
      accentText: "#1f1c18",
      focus: "#9a5536",
      link: "#9a5536",
      ...st("#2f8a50", "#ffffff", "#226a3c", "#c9a21a", "#2a2200", "#6b5a00", "#b8204e", "#ffffff", "#a51d47"),
      bubble: "#ebe5da",
      bubbleFg: "#2a251e",
      code: code("#4a3f35", "#9a5536", "#6b5a00", "#406a46", "#7a4a6a", "#5d584f", "#5d584f"),
      ...warmFix.light,
    },
    dark: {
      ...warmInk.dark,
      accent: "#ece7de",
      accentFg: "#1a1814",
      accentText: "#ece7de",
      focus: "#d9a07f",
      link: "#d9a07f",
      ...st("#5cc07e", "#06200f", "#7fd59a", "#dcc05a", "#2a2200", "#e0c768", "#f07898", "#2a0510", "#ff8faa"),
      bubble: "#34302a",
      bubbleFg: "#efebe4",
      code: code("#d8cbb8", "#d9a07f", "#e0c768", "#a8cfa8", "#d8a8c8", "#aaa498", "#bdb7ab"),
      ...warmFix.dark,
    },
  },
  {
    id: "warm-terracotta",
    name: "Warm · terracotta",
    character: "Warm ink neutrals, an earthy low-saturation terracotta button; olive external, wine irreversible.",
    ...warmRed({ accent: "#a46041", accentFg: "#ffffff", accentText: "#944c32" }, { accent: "#d18b67", accentFg: "#24100a", accentText: "#e7a783" }),
  },
  {
    id: "warm-coral",
    name: "Warm · coral",
    character: "Warm ink neutrals, a lighter soft coral button with a dark label; the friendliest of the four.",
    ...warmRed({ accent: "#e7816b", accentFg: "#2b0e07", accentText: "#a0412e" }, { accent: "#f3947c", accentFg: "#2b0e07", accentText: "#fba48b" }),
  },
  {
    id: "warm-persimmon",
    name: "Warm · persimmon",
    character: "Warm ink neutrals, a persimmon orange-red button: the most vivid of the four, still soft.",
    ...warmRed({ accent: "#bc532c", accentFg: "#ffffff", accentText: "#aa3f11" }, { accent: "#eb8359", accentFg: "#2a0d04", accentText: "#fc9b6f" }),
  },
  {
    id: "warm-clay",
    name: "Warm · clay",
    character: "Warm ink neutrals, a muted clay red close to brick: the most restrained of the four.",
    ...warmRed({ accent: "#91574d", accentFg: "#ffffff", accentText: "#8a4d43" }, { accent: "#b77a6c", accentFg: "#220c08", accentText: "#dca091" }),
  },
  {
    id: "soft-blue",
    name: "Soft blue",
    character: "Calm desaturated blue on cool neutrals; gentler than HeroUI's default blue.",
    light: {
      ...slate.light,
      accent: "#4a6fa5",
      accentFg: "#ffffff",
      accentText: "#3d5e8e",
      focus: "#4a6fa5",
      link: "#3d5e8e",
      ...classic.light,
      bubble: "#e1e8f1",
      bubbleFg: "#1e2b3d",
      code: code("#6a4f9a", "#3d5e8e", "#8f5214", "#2f6b55", "#8a3f6a", "#536070", "#536070"),
    },
    dark: {
      ...slate.dark,
      accent: "#8fb0dc",
      accentFg: "#0e1a2b",
      accentText: "#9dbbe3",
      focus: "#9dbbe3",
      link: "#9dbbe3",
      ...classic.dark,
      bubble: "#28334a",
      bubbleFg: "#e1e9f5",
      code: code("#c0a8f0", "#9dbbe3", "#f0b878", "#8fd8bc", "#f0a0c8", "#a3afbd", "#bac4d0"),
    },
  },
  {
    id: "sage",
    name: "Sage",
    character: "Muted sage green-grey on slightly warm neutrals; quiet and organic.",
    light: {
      ...sageNeutral.light,
      accent: "#52725c",
      accentFg: "#ffffff",
      accentText: "#476650",
      focus: "#52725c",
      link: "#476650",
      ...st("#4f9a1e", "#ffffff", "#3d6a0c", "#d98a1e", "#2b1700", "#8c4a06", "#cc3a3a", "#ffffff", "#b01e2e"),
      bubble: "#e6e8de",
      bubbleFg: "#232a21",
      code: code("#5a5a8a", "#476650", "#8a5214", "#2a6464", "#8a4a5a", "#5a5c54", "#5a5c54"),
    },
    dark: {
      ...sageNeutral.dark,
      accent: "#9cb8a2",
      accentFg: "#142019",
      accentText: "#a8c4ad",
      focus: "#a8c4ad",
      link: "#a8c4ad",
      ...st("#8fd04f", "#122300", "#a3dd69", "#eda450", "#2b1700", "#ffb46b", "#f07272", "#2a0507", "#ff8b94"),
      bubble: "#2c332c",
      bubbleFg: "#e9ede6",
      code: code("#b8b8e8", "#a8c4ad", "#f0b060", "#8fd0d0", "#e8a8b8", "#a6a99f", "#bcbfb5"),
    },
  },
  {
    id: "muted-violet",
    name: "Muted violet",
    character: "Dusty violet on plain neutral greys; no tinted backgrounds.",
    light: {
      ...graphite.light,
      accent: "#6c5f96",
      accentFg: "#ffffff",
      accentText: "#5f5389",
      focus: "#6c5f96",
      link: "#5f5389",
      ...classic.light,
      bubble: "#e9e7ef",
      bubbleFg: "#24203a",
      code: code("#8a3f6a", "#5f5389", "#8a5214", "#2f6b55", "#2f5f8a", "#5d5d65", "#5d5d65"),
    },
    dark: {
      ...graphite.dark,
      accent: "#b3a6d6",
      accentFg: "#1c1530",
      accentText: "#bcb0de",
      focus: "#bcb0de",
      link: "#bcb0de",
      ...classic.dark,
      bubble: "#2f2b3d",
      bubbleFg: "#ece9f5",
      code: code("#f0a8d0", "#bcb0de", "#e8b878", "#8fd8bc", "#9fc0f0", "#a3a3ab", "#b8b8bf"),
    },
  },
  {
    id: "dusk",
    name: "Dusk",
    character: "Deep blue-grey night first, soft grey day; a low-saturation teal-blue primary.",
    light: {
      ...duskNeutral.light,
      accent: "#3d7080",
      accentFg: "#ffffff",
      accentText: "#33616f",
      focus: "#3d7080",
      link: "#33616f",
      ...classic.light,
      bubble: "#dde3e9",
      bubbleFg: "#1c2733",
      code: code("#5a4f8a", "#33616f", "#8a5214", "#3a6a3a", "#8a4a6a", "#535e6a", "#535e6a"),
    },
    dark: {
      ...duskNeutral.dark,
      accent: "#7fb0bd",
      accentFg: "#0d1f25",
      accentText: "#8fbcc8",
      focus: "#8fbcc8",
      link: "#8fbcc8",
      ...classic.dark,
      bubble: "#2b3747",
      bubbleFg: "#e3eaf2",
      code: code("#b8b0e8", "#8fbcc8", "#e8c088", "#a8d0a0", "#e0a8c8", "#9eabbb", "#b4bfcc"),
    },
  },
];

export const PALETTE_IDS = PALETTES.map((p) => p.id);

/** `data-theme` value for a palette and scheme (HeroUI's own names for the default theme). */
export const themeName = (id: string, scheme: "light" | "dark") => (id === "default" ? scheme : scheme === "dark" ? `${id}-dark` : id);

/* ── CSS generation (used by scripts/themes.ts) ─────────────────── */

const BASE_VARS: [keyof Base, string[]][] = [
  ["background", ["--background"]],
  ["foreground", ["--foreground", "--default-foreground", "--field-foreground", "--segment-foreground"]],
  ["surface", ["--surface", "--overlay"]],
  ["surface2", ["--surface-secondary"]],
  ["surface3", ["--surface-tertiary"]],
  ["default", ["--default"]],
  ["muted", ["--muted"]],
  ["border", ["--border"]],
  ["separator", ["--separator"]],
  ["field", ["--field-background"]],
  ["accent", ["--accent"]],
  ["accentFg", ["--accent-foreground"]],
  ["focus", ["--focus"]],
  ["link", ["--link"]],
  ["success", ["--success"]],
  ["successFg", ["--success-foreground"]],
  ["warning", ["--warning"]],
  ["warningFg", ["--warning-foreground"]],
  ["danger", ["--danger"]],
  ["dangerFg", ["--danger-foreground"]],
];

function block(selector: string, scheme: "light" | "dark", s: Scheme, isDefault: boolean): string {
  const lines: string[] = [`  color-scheme: ${scheme};`];
  for (const [key, vars] of BASE_VARS) {
    const v = s[key];
    if (v) for (const name of vars) lines.push(`  ${name}: ${v};`);
  }
  if (!isDefault) lines.push(`  --segment: ${scheme === "light" ? s.surface : s.surface3};`);
  lines.push(
    `  --accent-soft-foreground: ${s.accentText};`,
    `  --success-soft-foreground: ${s.successText};`,
    `  --warning-soft-foreground: ${s.warningText};`,
    `  --danger-soft-foreground: ${s.dangerText};`,
    `  --bubble: ${s.bubble};`,
    `  --bubble-foreground: ${s.bubbleFg};`,
    ...(s.avatar ? [`  --avatar: ${s.avatar};`] : []),
    ...(s.avatarRing ? [`  --avatar-ring: 0 0 0 1px ${s.avatarRing};`] : []),
    ...(s.fieldBorder ? [`  --field-border: ${s.fieldBorder};`, `  --field-border-width: 1px;`, `  --border-width-field: 1px;`] : []),
    ...(s.keycap ? [`  --keycap-on-accent: ${s.keycap};`] : []),
    ...Object.entries(s.code).map(([k, v]) => `  --code-${k}: ${v};`),
    `  --code-foreground: var(--foreground);`,
    `  --code-inserted: var(--success-soft-foreground);`,
    `  --code-deleted: var(--danger-soft-foreground);`,
    ...Object.values(KINDS).map((k) => `  ${k.cssVar}: var(${k.token});`),
  );
  return `[data-theme="${selector}"] {\n${lines.join("\n")}\n}`;
}

/** The owner-chosen product theme (2026-12-09). Other palettes are kept for comparison only. */
export const PRODUCT_PALETTE = "warm-coral";

export function themesCss(only?: string[]): string {
  const head = `/* GENERATED by scripts/themes.ts from src/palettes.ts. Do not edit; run \`bun run themes\`. */\n`;
  const body = PALETTES.filter((p) => !only || only.includes(p.id)).flatMap((p) => [
    `/* ${p.name}: ${p.character} */`,
    block(themeName(p.id, "light"), "light", p.light, p.id === "default"),
    block(themeName(p.id, "dark"), "dark", p.dark, p.id === "default"),
  ]).join("\n\n");
  return head + "\n" + body + "\n";
}
