// Vetted read-only invocations (overview §12 Q12; cross-review #3, #4). The prefix allowlist is
// fail-closed: a template prefix entry is accepted only if it extends one of these prefixes, and an
// action is allowed by prefix only while it stays a vetted read-only invocation (none of the options
// that would make it write a file or run code). Every other command needs an exact argv. Reviewed by
// the owner with the rule table (rules/RULES.md, task 3.2).

export interface VettedPrefix {
  readonly prefix: readonly string[];
  /** Options that make this program write or run code (exact, `--opt=…`, or a short option with its value attached). */
  readonly forbid: readonly string[];
}

const GIT_OUTPUT = ["--output", "--ext-diff", "--textconv"];

export const VETTED_PREFIXES: readonly VettedPrefix[] = [
  { prefix: ["ls"], forbid: [] },
  { prefix: ["cat"], forbid: [] },
  { prefix: ["head"], forbid: [] },
  { prefix: ["tail"], forbid: [] },
  { prefix: ["wc"], forbid: [] },
  { prefix: ["pwd"], forbid: [] },
  { prefix: ["stat"], forbid: [] },
  { prefix: ["file"], forbid: ["-C", "--compile"] },
  { prefix: ["grep"], forbid: [] },
  { prefix: ["diff"], forbid: [] },
  { prefix: ["realpath"], forbid: [] },
  { prefix: ["basename"], forbid: [] },
  { prefix: ["dirname"], forbid: [] },
  { prefix: ["git", "status"], forbid: [] },
  { prefix: ["git", "diff"], forbid: GIT_OUTPUT },
  { prefix: ["git", "log"], forbid: GIT_OUTPUT },
  { prefix: ["git", "show"], forbid: GIT_OUTPUT },
  { prefix: ["git", "rev-parse"], forbid: [] },
  { prefix: ["git", "ls-files"], forbid: [] },
  { prefix: ["git", "blame"], forbid: [] },
];

const startsWith = (argv: readonly string[], prefix: readonly string[]): boolean =>
  prefix.length <= argv.length && prefix.every((word, i) => argv[i] === word);

function forbidden(arg: string, options: readonly string[]): boolean {
  return options.some(
    (option) =>
      arg === option ||
      arg.startsWith(`${option}=`) ||
      (!option.startsWith("--") && arg.startsWith(option) && !arg.startsWith("--")),
  );
}

/** The vetted entry `argv` falls under, if it uses none of that entry's forbidden options. */
export function readOnlyInvocation(argv: readonly string[]): VettedPrefix | undefined {
  const entry = VETTED_PREFIXES.find((vetted) => startsWith(argv, vetted.prefix));
  if (entry === undefined) return undefined;
  return argv.slice(entry.prefix.length).some((arg) => forbidden(arg, entry.forbid)) ? undefined : entry;
}
