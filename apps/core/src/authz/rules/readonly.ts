// Option grammars of the vetted programs, and the prefix allowlist (overview §12 Q12; cross-review #3, #4,
// rounds 2–4; owner decision 2026-12-11). Reviewed by the owner with the rule table (rules/RULES.md,
// task 3.2). These are the only programs an exact template argv or an owner grant can ever allow
// without a content digest: each never runs repository code, loads no repository config or plugin,
// and writes nothing under the options below. Every other program asks the owner every time.
//
// The grammars say exactly which arguments are files, so classification sees `grep -nf.env` as
// naming `.env`, and which options name a file the program reads (`grep -f`, `file -f`, `file -m`).
// An invocation is "read-only" when every option is in its program's grammar, none names a file, and
// a program that descends into directories has no directory operand.
//
// Prefix allowlist: only programs that never read file contents and never run a helper under any
// option in their grammar — `ls` (directory entries and metadata only) and `pwd` (the working
// directory). Every other program, including every `git` command (hooks, submodules, configured
// drivers), needs an exact argv or the owner.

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
  /** Options (short letters or long names) whose value names a file the program reads. */
  readonly fileOptions: readonly string[];
  /** Reads the contents of files below a directory operand: a directory operand is not read-only. */
  readonly descends: boolean;
  /** May be a template prefix entry: reads no file contents and runs no helper under any option above. */
  readonly prefixAllowed: boolean;
  /** At most this many operands (`uniq in out` writes its second operand). */
  readonly maxOperands?: number;
  /** Exactly this many file operands (`diff a b`). */
  readonly exactOperands?: number;
  /**
   * What the operands are (round 5 F4): `files` whose contents the program reads (each must be a
   * regular file, at least one, never `-`: no stdin), `metadata` targets it only inspects (any type),
   * or `text` it only prints or transforms as strings.
   */
  readonly input: "files" | "metadata" | "text";
  /** The first operand is a pattern, not a file, unless `-e` / `--regexp` gave one (grep). */
  readonly patternFirst?: boolean;
}

const program = (prefix: readonly string[], spec: Partial<Omit<VettedProgram, "prefix">> = {}): VettedProgram => ({
  prefix,
  flags: "",
  valued: "",
  long: [],
  longValued: [],
  fileOptions: [],
  descends: false,
  prefixAllowed: false,
  input: "files",
  ...spec,
});

export const VETTED_PROGRAMS: readonly VettedProgram[] = [
  program(["ls"], { flags: "1aAbBcCdfFgGhHiklLmnopqrRsStTuUvx", prefixAllowed: true, input: "metadata" }),
  program(["pwd"], { flags: "LP", prefixAllowed: true, input: "text" }),
  program(["cat"], { flags: "bensStuv" }),
  program(["head"], { flags: "qv", valued: "nc" }),
  // Round 5 F3: no -f/-F (follow: reopens a replaced path, waits for files).
  program(["tail"], { flags: "qrv", valued: "nbc" }),
  program(["wc"], { flags: "clmwL" }),
  program(["stat"], { flags: "FLlnqrsx", valued: "ft", input: "metadata" }),
  // Round 5: no -s (reads special files) or -z (decompression may run helpers).
  program(["file"], { flags: "bcdhiIkLNnprv0", valued: "eFfmP", fileOptions: ["f", "m"] }),
  program(["grep"], {
    flags: "EFGHILPUVabchilnoqsvwxyz", // no -Z: --decompress on macOS grep (round 5)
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
    fileOptions: ["f", "--file"],
    descends: true,
    patternFirst: true,
  }),
  program(["diff"], {
    flags: "abBdEiNqstTuwy",
    valued: "UCI",
    long: ["--brief", "--unified"],
    descends: true,
    exactOperands: 2,
  }),
  program(["realpath"], { flags: "eLPmqsz", input: "metadata" }),
  program(["basename"], { flags: "az", valued: "s", input: "text" }),
  program(["dirname"], { flags: "z", input: "text" }),
  // sort is not vetted (round 5 F6): it spills temporary files to TMPDIR or /var/tmp even without -T.
  program(["uniq"], { flags: "cdiuDz", valued: "fsw", maxOperands: 1 }),
  program(["cut"], { flags: "nsz", valued: "bcfd" }),
  program(["echo"], { flags: "neE", input: "text" }),
  program(["printf"], { input: "text" }),
  program(["true"], { input: "text" }),
  // test(1) operators (-f, -nt, -eq, …) are read as flag clusters; they inspect metadata or strings only.
  program(["test"], { flags: "abcdefghklnopqrstuwxzGLOS", input: "metadata" }),
];

const startsWith = (argv: readonly string[], prefix: readonly string[]): boolean =>
  prefix.length <= argv.length && prefix.every((word, i) => argv[i] === word);

export interface Parsed {
  readonly spec: VettedProgram;
  readonly operands: readonly string[];
  /** Values given to options (a `-f FILE` names a file the program reads). */
  readonly values: readonly string[];
  /** An option whose value names a file was used (`grep -f list`, `file -m magic:.env`). */
  readonly namesFile: boolean;
  /** The operands whose contents the program reads (`input: "files"`; grep's pattern excluded). */
  readonly files: readonly string[];
}

/** Parse `argv` with its program's grammar; `undefined` if no program matches or an option is outside it. */
export function parseVetted(argv: readonly string[]): Parsed | undefined {
  const spec = VETTED_PROGRAMS.find((vetted) => startsWith(argv, vetted.prefix));
  if (spec === undefined) return undefined;
  const operands: string[] = [];
  const values: string[] = [];
  let namesFile = false;
  let patternGiven = false;
  const value = (option: string, text: string) => {
    values.push(text);
    if (spec.fileOptions.includes(option)) namesFile = true;
    if (option === "e" || option === "--regexp") patternGiven = true;
  };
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
        value(name, arg.slice(arg.indexOf("=") + 1));
      } else if (spec.longValued.includes(name)) value(name, rest[(i += 1)] ?? "");
      else if (!spec.long.includes(name)) return undefined;
      continue;
    }
    if (arg.startsWith("-") && arg.length > 1) {
      for (let j = 1; j < arg.length; j += 1) {
        const letter = arg.charAt(j);
        if (spec.valued.includes(letter)) {
          value(letter, j + 1 < arg.length ? arg.slice(j + 1) : (rest[(i += 1)] ?? ""));
          break;
        }
        if (!spec.flags.includes(letter)) return undefined;
      }
      continue;
    }
    operands.push(arg);
  }
  if (spec.maxOperands !== undefined && operands.length > spec.maxOperands) return undefined;
  const files =
    spec.input !== "files" ? [] : spec.patternFirst === true && !patternGiven ? operands.slice(1) : operands;
  return { spec, operands, values, namesFile, files };
}

/** A template prefix entry is acceptable iff it is a prefix-allowed program and parses with its grammar. */
export const vettedPrefix = (entry: readonly string[]): boolean => {
  const parsed = parseVetted(entry);
  return parsed !== undefined && parsed.spec.prefixAllowed && !parsed.namesFile;
};
