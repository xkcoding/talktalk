# 躬行 — typography

Chinese-first type for a Simplified Chinese UI (vision D-016) rendered by WKWebView on macOS. Supersedes `DESIGN.md` §3.
Reference implementation: `prototypes/heroui/src/index.css` (tokens in `@theme`, HeroUI overrides in `@layer components`).

"Measured" notes come from this Mac's WebKit 27.2 (Playwright WebKit build 2388, `Version/27.2 Safari/605.1.15`).

## 1. Fonts

```css
:root {
  --font-sans: -apple-system, BlinkMacSystemFont, system-ui, "PingFang SC", "Hiragino Sans GB", sans-serif;
  --font-mono: ui-monospace, "SF Mono", Menlo, monospace;
  --font-poem: "Songti SC", "STSong", serif;   /* empty-state classical line only */
}
```

- `lang="zh-CN"` stays on `<html>`: it selects the Simplified Chinese glyph forms and punctuation positions in PingFang.
- `-apple-system` MUST stay first. Chinese then falls through to the system PingFang UI face, with SF line metrics and a real
  heavy weight. Naming `"PingFang SC"` first switches to the named face's metrics.
  *Measured:* 15 px, `line-height: normal`: `-apple-system` first → 18 px line box; `"PingFang SC"` first → 21 px.
- System fonts only, no downloads (ADR 0001). `"PingFang SC"` / `"Hiragino Sans GB"` stay as named fallbacks for non-system-ui contexts.

## 2. Tracking

- Letter-spacing 0 wherever text may contain Chinese; never negative. Han characters sit on a full-em grid; tracking breaks the
  grid and negative values collide glyphs (clreq §6.1.1 sets solid, no tracking, as the default for body text).
- SF applies size-specific tracking itself (Apple HIG tracking table); a manual value on top double-tracks the Latin runs.
- HeroUI applies `tracking-tight` (-0.025em) in 12 heading/prose rules (`typography-prose h1–h6`, `typography--h1–h6`).
  Fix at the token: `:root { --tracking-tight: 0em; }`.
- Exception: the empty-state poem line (Song face, 18/1.6, `--muted`) keeps `.06em` with a matching `margin-right: -.06em`. It is hint-level text (voice.md §2), not a heading; its attribution is `caption` in `--muted`.
  Its attribution has no tracking.

## 3. Scale

Weights only 400 (read), 500 (emphasise, selected), 600 (headings, titles). Tailwind v4 tokens: `text-<name>`.

| Token | px (size/line) | Weight | Use |
|---|---|---|---|
| `caption` | 12/18 | 400 | Meta, times, section headers, tooltips, chips, table headers. `tabular-nums` for numbers. 12 is the floor for Chinese. |
| `badge` | 11/14 | 500 | Badge digits, keycaps. Latin, digits and key glyphs only, never Chinese. |
| `ui` | 13/20 | 400; 500 when selected | Labels, controls, buttons, lists, card text, table cells, trace rows. |
| `msg` | 15/26 | 400 | Message text: owner bubble **and** Bot prose (one size). The composer uses it too, so typed text does not change size when sent. |
| `msg-h1` / `msg-h2` / `msg-h3` | 18/28 · 16/26 · 15/26 | 600 | Headings inside a message (h4–h6 = h3). |
| `title` | 17/24 | 600 | Pane or sheet title. |
| `large-title` | 22/30 | 600 | Page title (board header). |
| `code` | 13/20 | 400 | Code blocks, terminal output, diffs, the approval command. |
| inline code | .875em, inherited line-height | 400 | Padding `.1em .35em`, `margin-inline: .2em`. |

Why these numbers:
- 15/26 for messages: Chinese needs more leading than Latin (clreq §6.3.1; Heti's body leading is in the same range); 26/15 ≈ 1.73.
  13 px Chinese in a long reply is too dense, 16 px is larger than the surrounding macOS chrome.
- 13/20 for UI matches the macOS body/control size (HIG) and Ant Design / TDesign / Semi's 14 px CJK body minus one step
  for a desktop-density app; 12 is the smallest size all three treat as legible for Chinese.
- 11 px only where no Chinese appears: Han glyphs below 12 px lose strokes.
- Message tokens carry unitless line-heights (`calc(26 / 15)` etc.), so inline code inherits the ratio, not 26 px.
  *Measured:* with a px line-height, a line holding `.875em` mono code grew from 26 px to 26.7 px; unitless keeps it at 26.

HeroUI defaults replaced (`@layer components` after HeroUI, so utilities still win): button, label, list/menu item, card title and
description, accordion, input, table → `ui`; chip, header, tooltip, description, table column, small avatar monogram → `caption`;
small badge, `Kbd` → `badge`; textarea and prose → `msg`.

## 4. Message text

- Measure: message text `max-width: 40em` (≈ 600 px at 15 px, 40 Han per line at most; clreq §6.3.3 on line length). Code blocks and tables may use the full column.
- Rhythm: paragraph gap `.75em`, list items `.25em`, headings `1.2em` above / `.4em` below, no first-line indent
  (screen text separates paragraphs by space, clreq §6.3.3).
- On `.typography-prose` and `.bubble`:

  ```css
  text-autospace: normal;          /* ideograph ↔ Latin/digit gap when the author left none (MDN; Safari 18.4) */
  text-wrap: pretty;               /* fewer one-character last lines */
  font-synthesis-style: none;      /* no fake oblique for Han */
  hanging-punctuation: allow-end;  /* trailing 。，may hang instead of forcing a wrap */
  overflow-wrap: anywhere;         /* long paths and URLs never overflow the bubble */
  ```

  and `:is(pre, code, kbd, samp, textarea, input) { text-autospace: no-autospace; }` so code and typed input keep exact spacing.
- Headings `text-wrap: balance`.
- `em` and `blockquote` are not italic: Han has no italic and synthesised oblique is unreadable. `em` → weight 500; `strong` → 600.
- `.num, time, [data-numeric] { font-variant-numeric: tabular-nums; }`: times and durations do not jitter as they update.
  Sizes such as the attachment's `2.1 KB` use sans + `tabular-nums`, not mono (mono's wide space opened a gap before the unit).

## 5. Not used

- `text-spacing-trim`: unsupported. *Measured:* `CSS.supports("text-spacing-trim: trim-start")` is `false` in WebKit 27.2.
- Global `font-feature-settings: "halt"` / `"palt"`: proportional punctuation everywhere breaks the em grid of body text.
- `text-box-trim` on Chinese: supported (*measured* `true`), but it trims to Latin cap/alphabetic edges and
  shifts Han off centre. Centre CJK in chips and buttons with equal line-height and flex centring instead.

*Measured supported in WebKit 27.2:* `text-autospace: normal`, `hanging-punctuation: allow-end`, `text-wrap: pretty`,
`font-synthesis-style: none`.

## 6. Copy rules (also in `voice.md` §1)

- Half-width space between Chinese and Latin letters or digits in authored strings (`3 个提交`). Autospace covers message prose only.
- Number + unit spaced (`10 GB`); no space before `%` or `°`.
- No space next to full-width punctuation.
- Full-width Chinese punctuation; official casing (GitHub, macOS, OpenSpec).
- No leading `：` / `（` in labels: lay out key and value instead.
- Quotes `“”` (nested `‘’`), GB/T 15834.

## Sources

- W3C, *Requirements for Chinese Text Layout* (clreq): §6.1.1 (character spacing), §6.3.1 (line spacing), §6.3.3 (line length and paragraphs).
- Apple Human Interface Guidelines, Typography: macOS type sizes and the SF tracking table.
- Heti (赫蹏) Chinese typesetting CSS: body leading, line length, autospace and punctuation handling.
- Ant Design, TDesign and Semi Design type scales (12 / 14 px Chinese floor and body).
- MDN, `text-autospace`.
- WebKit, Safari 18.4 and Safari 26 release notes (`text-autospace`, `text-wrap: pretty`, `text-box-trim`).
- GB/T 15834-2011, 标点符号用法.
