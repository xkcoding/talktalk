// Only accept a small, unambiguous subset of /bin/sh. A dynamic expansion can
// be an argument, never the executable or a subcommand that grants permission.
export type CheckPolicy = {
  localPrograms?: readonly string[];
  externalPrograms?: readonly string[];
  checkFiles?: readonly string[];
};
type Word = string | null;
function parse(source: string) {
  const commands: Word[][] = [];
  let index = 0;
  function group(depth: number) {
    if (depth > 32) throw Error();
    let words: Word[] = [],
      word = "",
      started = false,
      dynamic = false,
      quote = "";
    function flush() {
      if (started) words.push(dynamic ? null : word);
      word = "";
      started = false;
      dynamic = false;
    }
    function finish() {
      flush();
      if (!words.length) throw Error();
      commands.push(words);
      words = [];
    }
    while (index < source.length) {
      const ch = source.charAt(index++);
      if (quote) {
        if (quote === ch) {
          quote = "";
          continue;
        }
        if (quote === "'") {
          word += ch;
          continue;
        }
      } else {
        if (ch === "'" || ch === '"') {
          quote = ch;
          started = true;
          continue;
        }
        if (ch === " " || ch === "\t") {
          flush();
          continue;
        }
        if (ch === ")" && depth) {
          finish();
          return;
        }
        if (ch === ";" || ch === "|" || ch === "&") {
          if (ch !== ";" && source[index] === ch) index++;
          else if (ch === "&") throw Error();
          finish();
          continue;
        }
        if (/[()<>#*?[\]{}~]/.test(ch)) throw Error();
      }
      started = true;
      if (ch === "$" && source[index] === "(") {
        index++;
        group(depth + 1);
        dynamic = true;
        continue;
      }
      if (ch === "\\" && !quote && index < source.length) {
        word += source.charAt(index++);
        continue;
      }
      if (ch === "$" || ch === "`" || ch === "\\") throw Error();
      word += ch;
    }
    if (depth || quote) throw Error();
    finish();
  }
  if (/[\r\n\0]/.test(source)) throw Error();
  group(0);
  return commands;
}
const external = new Set([
  "curl",
  "wget",
  "ssh",
  "scp",
  "rsync",
  "gh",
  "deploy",
  "publish",
  "send",
  "mail",
  "nc",
  "docker",
  "kubectl",
  "npx",
  "bunx",
]);
const runners = new Set([
  "tsc",
  "oxlint",
  "eslint",
  "vitest",
  "jest",
  "pytest",
  "ruff",
  "typos",
  "cd",
  "tee",
  "echo",
  "printf",
  "test",
  "grep",
  "cat",
]);
const scripts = /^(?:test|check|lint|typecheck)(?::(?:fast|unit|ci))?$/;
function classify([program, action, sub, ...args]: Word[], config: CheckPolicy) {
  if (!program) return "unclassified_program";
  if (external.has(program) || config.externalPrograms?.includes(program)) return "external_program";
  if (["deploy", "send", "publish", "push", "fetch", "install", "upload"].includes(action ?? ""))
    return "external_program";
  if (program === "git")
    return action === "diff" && ![sub, ...args].some((x) => x === null || /^--(?:ext-diff|textconv)/.test(x ?? ""))
      ? undefined
      : "unclassified_program";
  if (program === "openspec") return action === "validate" ? undefined : "unclassified_program";
  if (program === "bun" || program === "npm" || program === "pnpm" || program === "yarn") {
    if (action === "test" || (action === "run" && scripts.test(sub ?? ""))) return undefined;
    return "unclassified_program";
  }
  if (program === "make")
    return (action === "check" || action === "test") && sub === undefined ? undefined : "unclassified_program";
  if (program === "go" || program === "cargo")
    return action === "test" || action === "check" ? undefined : "unclassified_program";
  if (runners.has(program) || config.localPrograms?.includes(program)) return undefined;
  return "unclassified_program";
}
export function commandPolicy(command: string, config: CheckPolicy = {}) {
  let reason: "external_program" | "unclassified_program" | undefined;
  try {
    for (const words of parse(command)) {
      const result = classify(words, config);
      if (result) reason = result;
    }
  } catch {
    reason = "unclassified_program";
  }
  return reason
    ? { command, status: "external_not_run" as const, reason, review: "needs_owner_review" as const }
    : { command, status: "runnable" as const };
}
