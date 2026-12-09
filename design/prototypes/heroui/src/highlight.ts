/* Shiki, fine-grained: one language set, two themes, JavaScript regex engine (no WASM). */
import { createHighlighterCore, type HighlighterCore } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";

let ready: HighlighterCore | null = null;
export const highlighter: Promise<HighlighterCore> = createHighlighterCore({
  themes: [import("shiki/themes/github-light.mjs"), import("shiki/themes/github-dark.mjs")],
  langs: [import("shiki/langs/typescript.mjs"), import("shiki/langs/shellscript.mjs"), import("shiki/langs/diff.mjs")],
  engine: createJavaScriptRegexEngine(),
}).then((h) => (ready = h));

export function highlight(code: string, lang: string): string | null {
  if (!ready) return null;
  return ready.codeToHtml(code, { lang, themes: { light: "github-light", dark: "github-dark" }, defaultColor: false });
}
