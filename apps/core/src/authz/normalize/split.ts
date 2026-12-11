// Splits a script body (package.json script, Makefile / justfile recipe line) into simple commands at
// unquoted `&&`, `||`, `;`, `|`, `&` and newlines, then tokenizes each one. Anything the tokenizer
// cannot read exactly (variables, redirections, substitutions, globs) makes the whole body unreadable,
// so its digest is null and the action goes to the owner (cross-review #6, #7).
import { tokenize } from "./tokenize.ts";

export function splitCommands(body: string): readonly (readonly string[])[] | undefined {
  const segments: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < body.length; i += 1) {
    const char = body.charAt(i);
    if (quote !== null) {
      if (char === "\\" && quote === '"') {
        current += char + body.charAt(i + 1);
        i += 1;
        continue;
      }
      if (char === quote) quote = null;
      current += char;
      continue;
    }
    if (char === "\\") {
      current += char + body.charAt(i + 1);
      i += 1;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      current += char;
      continue;
    }
    if (char === ";" || char === "|" || char === "&" || char === "\n") {
      segments.push(current);
      current = "";
      if ((char === "|" || char === "&") && body.charAt(i + 1) === char) i += 1;
      continue;
    }
    current += char;
  }
  if (quote !== null) return undefined;
  segments.push(current);
  const commands: (readonly string[])[] = [];
  for (const segment of segments) {
    if (segment.trim().length === 0) continue;
    const tokens = tokenize(segment);
    if (!tokens.ok) return undefined;
    commands.push(tokens.argv);
  }
  return commands;
}
