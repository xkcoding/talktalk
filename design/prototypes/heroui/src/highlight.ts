/* Shiki, fine-grained: one language set, one theme, JavaScript regex engine (no WASM).
 * The theme uses CSS variables as colours (Shiki "arbitrary color values"), so every palette
 * and scheme recolours code without re-highlighting. Variables are defined per theme in themes.css. */
import { createHighlighterCore, type HighlighterCore, type ThemeRegistration } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";

const v = (name: string) => `var(--code-${name})`;

const talktalk: ThemeRegistration = {
  name: "talktalk",
  type: "light",
  colors: { "editor.foreground": v("foreground"), "editor.background": "transparent" },
  tokenColors: [
    { scope: ["comment", "punctuation.definition.comment", "string.quoted.docstring"], settings: { foreground: v("comment") } },
    { scope: ["punctuation", "meta.brace", "keyword.operator", "meta.type.annotation punctuation"], settings: { foreground: v("punct") } },
    {
      scope: ["keyword", "storage", "storage.type", "storage.modifier", "keyword.control", "keyword.operator.new", "keyword.operator.expression", "variable.language"],
      settings: { foreground: v("keyword") },
    },
    { scope: ["keyword.operator.spread", "keyword.operator.rest"], settings: { foreground: v("punct") } },
    { scope: ["string", "string.quoted", "string.template", "punctuation.definition.string"], settings: { foreground: v("string") } },
    { scope: ["constant.numeric", "constant.language", "support.constant", "variable.other.constant", "variable.other.enummember"], settings: { foreground: v("constant") } },
    { scope: ["entity.name.function", "support.function", "meta.function-call entity.name.function", "meta.function-call support.function"], settings: { foreground: v("fn") } },
    { scope: ["entity.name.type", "entity.name.class", "support.type", "support.class", "entity.other.inherited-class", "meta.type.annotation entity.name.type"], settings: { foreground: v("type") } },
    { scope: ["variable", "variable.parameter", "variable.other.object", "variable.other.property", "meta.object-literal.key"], settings: { foreground: v("foreground") } },
    { scope: ["markup.inserted", "punctuation.definition.inserted"], settings: { foreground: v("inserted") } },
    { scope: ["markup.deleted", "punctuation.definition.deleted"], settings: { foreground: v("deleted") } },
  ],
};

let ready: HighlighterCore | null = null;
export const highlighter: Promise<HighlighterCore> = createHighlighterCore({
  themes: [talktalk],
  langs: [import("shiki/langs/typescript.mjs"), import("shiki/langs/shellscript.mjs"), import("shiki/langs/diff.mjs")],
  engine: createJavaScriptRegexEngine(),
}).then((h) => (ready = h));

export function highlight(code: string, lang: string): string | null {
  if (!ready) return null;
  return ready.codeToHtml(code, { lang, theme: "talktalk" });
}
