// A POSIX-subset tokenizer (design.md D3): whitespace, single quotes, double quotes and backslash
// escapes only. Nothing is expanded or interpreted. Pipelines, lists, redirections, globs, variables,
// tilde, comments and env-assignment prefixes are `compound` (the caller falls back to `sh -c`, which
// classifies as an interpreter); command substitution and unterminated quotes are errors (spec
// "Unparsable command": a classification error that goes to the owner).

export type Tokens =
  | { readonly ok: true; readonly argv: readonly string[] }
  | { readonly ok: false; readonly reason: "compound" | "command_substitution" | "unterminated_quote" | "empty" };

const OPERATORS = new Set(["|", "&", ";", "<", ">", "(", ")", "\n", "\r", "*", "?", "[", "{", "}"]);
const DOUBLE_ESCAPES = new Set(["$", "`", '"', "\\", "\n"]);

export function tokenize(command: string): Tokens {
  const argv: string[] = [];
  let word = "";
  let inWord = false;
  let quote: "'" | '"' | null = null;
  const end = () => {
    if (inWord) argv.push(word);
    word = "";
    inWord = false;
  };
  for (let i = 0; i < command.length; i += 1) {
    const char = command.charAt(i);
    const next = command.charAt(i + 1);
    if (quote === "'") {
      if (char === "'") quote = null;
      else word += char;
      continue;
    }
    if (char === "`" || (char === "$" && next === "(")) return { ok: false, reason: "command_substitution" };
    if (quote === '"') {
      if (char === '"') quote = null;
      else if (char === "$") return { ok: false, reason: "compound" };
      else if (char === "\\" && DOUBLE_ESCAPES.has(next)) {
        word += next;
        i += 1;
      } else word += char;
      continue;
    }
    if (char === " " || char === "\t") {
      end();
      continue;
    }
    if (char === "\\") {
      if (i + 1 >= command.length) return { ok: false, reason: "unterminated_quote" };
      if (next === "\n") return { ok: false, reason: "compound" };
      word += next;
      inWord = true;
      i += 1;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      inWord = true;
      continue;
    }
    if (OPERATORS.has(char) || char === "$") return { ok: false, reason: "compound" };
    if (!inWord && (char === "~" || char === "#")) return { ok: false, reason: "compound" };
    if (char === "=" && argv.length === 0) return { ok: false, reason: "compound" };
    word += char;
    inWord = true;
  }
  if (quote !== null) return { ok: false, reason: "unterminated_quote" };
  end();
  return argv.length === 0 ? { ok: false, reason: "empty" } : { ok: true, argv };
}
