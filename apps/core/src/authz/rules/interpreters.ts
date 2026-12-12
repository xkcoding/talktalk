// The interpreter list (overview §2.7 RC8; spec "No prefix approval for interpreters"; INV-AUTHZ-002):
// programs that run code chosen by their arguments or by files they read. Reviewed by the owner with
// the rule table (task 3.2, rules/RULES.md). An interpreter action is never allowed by prefix or by an
// exact template argv; a grant matches it only with an identical argv, cwd and content digest.
//
// Owner decision 2026-12-11 (cross-review round 3 F4, F5): a content digest exists only for the
// simplest form, `sh|bash|node|bun|python3 <file>` with no option and no further argument, the runner
// given by name or from a system directory. Every other interpreter form (scripts, recipes, preloads,
// options, package managers, build tools, worktree programs) has no digest, so it goes to the owner
// every time.

export const SHELLS = ["sh", "bash", "zsh", "dash", "ksh", "fish", "csh", "tcsh"] as const;
export const RUNTIMES = ["python", "node", "bun", "deno", "ruby", "perl", "php", "lua", "osascript", "pwsh"] as const;
export const PACKAGE_RUNNERS = ["npx", "bunx", "pnpx"] as const;
/** Every invocation: scripts, and installs that run lifecycle scripts. */
export const PACKAGE_MANAGERS = ["npm", "pnpm", "yarn"] as const;
export const RECIPE_RUNNERS = ["make", "gmake", "just"] as const;
/** Text tools whose argument is a program (awk `system()`, sed `e`). */
export const PROGRAM_TEXT_TOOLS = ["awk", "gawk", "mawk", "nawk", "sed", "gsed"] as const;
/**
 * Build tools: every invocation may run repository code (build scripts, proc macros, `go generate`,
 * plugins, project files that are programs). Follow-up to round 3 (owner decision 2026-12-11).
 */
export const BUILD_TOOLS = [
  "cargo",
  "go",
  "swift",
  "swiftc",
  "gradle",
  "mvn",
  "xcodebuild",
  "bazel",
  "cmake",
  "ninja",
  "meson",
  "sbt",
  "ant",
  "dotnet",
  "msbuild",
] as const;
/** Programs that run another command given in their arguments. */
export const WRAPPERS = ["env", "xargs", "nohup", "time", "nice", "timeout", "command", "exec", "watch"] as const;
/** The runners that may have a content digest, by exact program name. */
export const DIGEST_RUNNERS = ["sh", "bash", "node", "bun", "python3"] as const;
/** Directories whose programs are system programs (a runner elsewhere is not the system runner). */
export const SYSTEM_BIN = new Set(["/bin", "/usr/bin", "/usr/local/bin", "/opt/homebrew/bin", "/sbin", "/usr/sbin"]);
const FIND_EXEC = new Set(["-exec", "-execdir", "-ok", "-okdir"]);

export type InterpreterTarget =
  /** `<runner> <file>`: the file (resolved against cwd) is the whole of the code the action names. */
  | { readonly type: "file"; readonly runner: (typeof DIGEST_RUNNERS)[number]; readonly file: string }
  /** Runs code this normalizer does not bind: no digest. */
  | { readonly type: "unresolvable"; readonly why: string };

const basename = (program: string): string => program.slice(program.lastIndexOf("/") + 1);

/** `python3`, `python3.12`, `ruby3.3` → `python` / `ruby`: version suffixes do not change the program. */
export function programName(argv0: string): string {
  return basename(argv0).replace(/[0-9.]+$/, "") || basename(argv0);
}

const has = (list: readonly string[], name: string): boolean => list.includes(name);

/** A bare program name, or one in a system directory. */
const systemProgram = (argv0: string): boolean =>
  !argv0.includes("/") || SYSTEM_BIN.has(argv0.slice(0, argv0.lastIndexOf("/")));

function isInterpreter(name: string, args: readonly string[]): boolean {
  const lists: readonly (readonly string[])[] = [
    SHELLS,
    RUNTIMES,
    PACKAGE_RUNNERS,
    PACKAGE_MANAGERS,
    RECIPE_RUNNERS,
    PROGRAM_TEXT_TOOLS,
    WRAPPERS,
    BUILD_TOOLS,
  ];
  if (lists.some((list) => has(list, name))) return true;
  if (name === "find" && args.some((arg) => FIND_EXEC.has(arg))) return true;
  // Any git invocation may run code: hooks (post-index-change on `git status`), submodule helpers,
  // configured drivers and pagers, `-c` (round 3 F2; owner decision 2026-12-11). Never auto-allowed.
  return name === "git";
}

/**
 * The interpreter target of a command, or `undefined` when the command is not an interpreter by this
 * list. The `file` form needs exactly one argument that looks like a path (so `bun test` is not a file).
 */
export function interpreterTarget(argv: readonly string[]): InterpreterTarget | undefined {
  const [argv0, ...args] = argv;
  if (argv0 === undefined || !isInterpreter(programName(argv0), args)) return undefined;
  const runner = DIGEST_RUNNERS.find((name) => name === basename(argv0));
  const [file] = args;
  if (
    runner !== undefined &&
    systemProgram(argv0) &&
    args.length === 1 &&
    file !== undefined &&
    !file.startsWith("-") &&
    /[./]/.test(file)
  ) {
    return { type: "file", runner, file };
  }
  return { type: "unresolvable", why: `${basename(argv0)} with options, arguments or a form that is not bound` };
}

/**
 * Whether a prefix-allowlist entry names a program that can run other code once arguments are
 * appended: any interpreter, wrapper, package manager or runner, `find`, or a program given by path.
 */
export function interpreterPrefix(prefix: readonly string[]): boolean {
  const [argv0] = prefix;
  if (argv0 === undefined) return true;
  const name = programName(argv0);
  return argv0.includes("/") || name === "find" || isInterpreter(name, prefix.slice(1));
}
