// Vetted read-only invocations (overview §12 Q12; cross-review #3, #4, round 2 #3/#9/N3). The prefix
// allowlist is fail-closed and deliberately small: only programs whose every invocation inside this
// grammar reads (at most) the files named on the command line and runs no helper. Each program has an
// explicit option grammar; an option outside it, or (for a program that descends into directories) a
// directory operand, makes the invocation not read-only, so it needs an exact argv or the owner.
// git diff/log/show/blame are not here: configured drivers (diff.external, textconv, pager) run code.
// Reviewed by the owner with the rule table (rules/RULES.md, task 3.2).

export interface VettedProgram {
  readonly prefix: readonly string[];
  /** Short options without a value (clusters allowed: `-la`). */
  readonly flags: string;
  /** Short options that take a value, attached (`-n5`) or as the next argument. */
  readonly valued: string;
  /** Long options; each may also be written `--name=value`. */
  readonly long: readonly string[];
  /** Long options that take a value as the next argument when written without `=`. */
  readonly longValued: readonly string[];
  /** Reads the contents of files below a directory operand: a directory operand is not read-only. */
  readonly descends: boolean;
}

const program = (prefix: readonly string[], spec: Partial<Omit<VettedProgram, "prefix">> = {}): VettedProgram => ({
  prefix,
  flags: "",
  valued: "",
  long: [],
  longValued: [],
  descends: false,
  ...spec,
});

export const VETTED_PROGRAMS: readonly VettedProgram[] = [
  program(["ls"], { flags: "1aAbBcCdfFgGhHiklLmnopqrRsStTuUvx" }),
  program(["cat"], { flags: "bensStuv" }),
  program(["head"], { flags: "qv", valued: "nc" }),
  program(["tail"], { flags: "fFqrv", valued: "nbc" }),
  program(["wc"], { flags: "clmwL" }),
  program(["pwd"], { flags: "LP" }),
  program(["stat"], { flags: "FLlnqrsx", valued: "ft" }),
  program(["file"], { flags: "bcdhiIkLNnprsvz0", valued: "eFfmP" }),
  program(["grep"], {
    flags: "EFGHILPUVZabchilnoqsvwxyz",
    valued: "ABCefm",
    long: [
      "--color",
      "--colour",
      "--line-number",
      "--ignore-case",
      "--count",
      "--files-with-matches",
      "--invert-match",
    ],
    longValued: ["--regexp", "--file", "--max-count", "--after-context", "--before-context", "--context"],
    descends: true,
  }),
  program(["diff"], { flags: "abBdEiNqstTuwy", valued: "UCI", long: ["--brief", "--unified"], descends: true }),
  program(["realpath"], { flags: "eLPmqsz" }),
  program(["basename"], { flags: "az", valued: "s" }),
  program(["dirname"], { flags: "z" }),
  program(["git", "status"], {
    flags: "sbuvz",
    long: ["--short", "--branch", "--porcelain", "--long", "--untracked-files", "--ignored", "--show-stash"],
  }),
  program(["git", "rev-parse"], {
    flags: "q",
    long: [
      "--show-toplevel",
      "--abbrev-ref",
      "--short",
      "--verify",
      "--git-dir",
      "--is-inside-work-tree",
      "--show-prefix",
    ],
  }),
  program(["git", "ls-files"], {
    flags: "cdmoksuvtz",
    long: ["--others", "--cached", "--modified", "--deleted", "--stage", "--exclude-standard", "--full-name"],
  }),
];

const startsWith = (argv: readonly string[], prefix: readonly string[]): boolean =>
  prefix.length <= argv.length && prefix.every((word, i) => argv[i] === word);

export interface Parsed {
  readonly spec: VettedProgram;
  readonly operands: readonly string[];
  /** Values given to options (a `-f FILE` names a file the program reads). */
  readonly values: readonly string[];
}

/** Parse `argv` with its vetted program's grammar; `undefined` if no program matches or an option is outside it. */
export function parseVetted(argv: readonly string[]): Parsed | undefined {
  const spec = VETTED_PROGRAMS.find((vetted) => startsWith(argv, vetted.prefix));
  if (spec === undefined) return undefined;
  const operands: string[] = [];
  const values: string[] = [];
  const rest = argv.slice(spec.prefix.length);
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i] ?? "";
    if (arg === "--") {
      operands.push(...rest.slice(i + 1));
      break;
    }
    if (arg.startsWith("--")) {
      const name = arg.includes("=") ? arg.slice(0, arg.indexOf("=")) : arg;
      if (arg.includes("=") && (spec.long.includes(name) || spec.longValued.includes(name))) {
        values.push(arg.slice(arg.indexOf("=") + 1));
      } else if (spec.longValued.includes(name)) values.push(rest[(i += 1)] ?? "");
      else if (!spec.long.includes(name)) return undefined;
      continue;
    }
    if (arg.startsWith("-") && arg.length > 1) {
      for (let j = 1; j < arg.length; j += 1) {
        const letter = arg.charAt(j);
        if (spec.valued.includes(letter)) {
          values.push(j + 1 < arg.length ? arg.slice(j + 1) : (rest[(i += 1)] ?? ""));
          break;
        }
        if (!spec.flags.includes(letter)) return undefined;
      }
      continue;
    }
    operands.push(arg);
  }
  return { spec, operands, values };
}

/** A template prefix entry is acceptable iff it parses as a vetted invocation itself. */
export const vettedPrefix = (entry: readonly string[]): boolean => parseVetted(entry) !== undefined;
