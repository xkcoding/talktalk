// The interpreter list (overview §2.7 RC8; spec "No prefix approval for interpreters"; INV-AUTHZ-002):
// programs that run code chosen by their arguments. Reviewed by the owner with the rule table (task
// 3.2, rules/RULES.md). An interpreter action is never allowed by prefix, and a grant matches it only
// with an identical argv, cwd and content digest.

export const SHELLS = ["sh", "bash", "zsh", "dash", "ksh", "fish", "csh", "tcsh"] as const;
export const RUNTIMES = ["python", "node", "bun", "deno", "ruby", "perl", "php", "lua", "osascript", "pwsh"] as const;
export const PACKAGE_RUNNERS = ["npx", "bunx", "pnpx"] as const;
export const PACKAGE_MANAGERS = ["npm", "pnpm", "yarn", "bun"] as const;
export const RECIPE_RUNNERS = ["make", "gmake", "just"] as const;
/** Text tools whose argument is a program (awk `system()`, sed `e`): inline text, or a `-f` script file. */
export const PROGRAM_TEXT_TOOLS = ["awk", "gawk", "mawk", "nawk", "sed", "gsed"] as const;
/** Toolchains whose `run` subcommand builds and runs a whole package (never resolvable to files). */
export const TOOLCHAIN_RUN = ["cargo", "go"] as const;
/** Programs that run another command given in their arguments. */
export const WRAPPERS = ["env", "xargs", "nohup", "time", "nice", "timeout", "command", "exec", "watch"] as const;
const FIND_EXEC = new Set(["-exec", "-execdir", "-ok", "-okdir"]);
/** Options of a runtime whose value is code or a module name, not a file: never resolvable. */
const INLINE_FLAGS = new Set(["-c", "-e", "--eval", "-p", "--print", "-m", "-E", "-M", "-I"]);
/** Options whose value is a file of code loaded before the script (review #6): bound by the digest. */
const CODE_LOADERS: Readonly<Record<string, ReadonlySet<string>>> = {
  node: new Set(["-r", "--require", "--import", "--loader", "--experimental-loader"]),
  bun: new Set(["-r", "--preload", "--require"]),
};
/** Value-less runtime options that do not change which code runs. Any other option is unresolved. */
const SAFE_FLAGS = new Set(
  "--no-warnings --enable-source-maps --trace-warnings --trace-uncaught --no-deprecation --smol -u -B -O -OO -s -S -I -q -b -w -W -x -v -n -l".split(
    " ",
  ),
);
const NPM_SCRIPT_ALIASES = new Set(["test", "t", "tst", "start", "stop", "restart"]);
const PM_EXEC = new Set(["exec", "x", "dlx", "create"]);
/** Built-in yarn / pnpm commands; any other first word runs the `package.json` script of that name. */
const PM_BUILTINS = new Set(
  "add audit bin cache config dedupe help import info init install i link list ls login logout outdated pack publish rebuild remove rm store unlink up update upgrade version why workspace workspaces env".split(
    " ",
  ),
);

export type InterpreterTarget =
  /** Script files named by the argv, loaders included (resolved against cwd); every one must resolve. */
  | { readonly type: "files"; readonly files: readonly string[]; readonly runner?: "bun" }
  /** argv[0] is a path that resolves inside the worktree (set by the normalizer, which resolves it). */
  | { readonly type: "program"; readonly file: string }
  /** A `package.json` script, or (for `bun run`) a file of that name when no script matches. */
  | { readonly type: "package_script"; readonly name: string; readonly fileFallback: boolean; readonly runner: string }
  /** A Makefile / justfile recipe; `target` null means the default (first) target. */
  | {
      readonly type: "recipe";
      readonly runner: "make" | "just";
      readonly file: string | null;
      readonly target: string | null;
    }
  /** Runs code this normalizer cannot resolve to worktree files (inline code, packages, wrapped commands). */
  | { readonly type: "unresolvable"; readonly why: string };

const basename = (program: string): string => program.slice(program.lastIndexOf("/") + 1);

/** `python3`, `python3.12`, `ruby3.3` → `python` / `ruby`: version suffixes do not change the program. */
export function programName(argv0: string): string {
  return basename(argv0).replace(/[0-9.]+$/, "") || basename(argv0);
}

const has = (list: readonly string[], name: string): boolean => list.includes(name);

/**
 * The files a runtime loads: code-loader option values, then the script. Inline code, an option that
 * is neither a loader nor known to be harmless, or no script (stdin) is unresolvable (review #6).
 */
function runtimeFiles(name: string, args: readonly string[], runner?: "bun"): InterpreterTarget {
  const files: string[] = [];
  const loaders = CODE_LOADERS[name] ?? new Set<string>();
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    if (!arg.startsWith("-") || arg === "--") {
      const script = arg === "--" ? args[i + 1] : arg;
      if (script === undefined) break;
      return runner === undefined
        ? { type: "files", files: [...files, script] }
        : { type: "files", files: [...files, script], runner };
    }
    const [option = arg, attached] =
      arg.startsWith("--") && arg.includes("=")
        ? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)]
        : [arg, undefined];
    if (INLINE_FLAGS.has(option) || /^-[a-zA-Z]*c$/.test(option))
      return { type: "unresolvable", why: `${name} with inline code` };
    if (loaders.has(option)) {
      const value = attached ?? args[(i += 1)];
      if (value === undefined || value.length === 0)
        return { type: "unresolvable", why: `${name} ${option} without a file` };
      files.push(value);
    } else if (!SAFE_FLAGS.has(arg)) return { type: "unresolvable", why: `${name} option ${option}` };
  }
  return { type: "unresolvable", why: `${name} reads stdin` };
}

function runtimeTarget(name: string, args: readonly string[]): InterpreterTarget {
  if (name === "bun") {
    const [sub, ...rest] = args;
    if (sub === "run") {
      const redirected = rest.some((arg) =>
        PM_REDIRECTS.some((option) => arg === option || arg.startsWith(`${option}=`)),
      );
      if (redirected || rest[0]?.startsWith("-") === true) return { type: "unresolvable", why: "bun run with options" };
      return scriptOrFile(rest, true, "bun");
    }
    if (sub === undefined || sub === "test" || sub === "x" || sub === "repl") {
      return { type: "unresolvable", why: `bun ${sub ?? ""}`.trim() };
    }
    if (has(["install", "i", "add", "remove", "update", "link", "pm", "create", "init", "build"], sub)) {
      return { type: "unresolvable", why: `bun ${sub}` };
    }
    return runtimeFiles("bun", args, "bun");
  }
  if (name === "deno") {
    const [sub, ...rest] = args;
    return sub === "run" ? runtimeFiles("deno", rest) : { type: "unresolvable", why: "deno" };
  }
  return runtimeFiles(name, args);
}

function programTextTarget(name: string, args: readonly string[]): InterpreterTarget {
  const files: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    if (arg === "-f" || arg === "--file") files.push(args[(i += 1)] ?? "");
    else if (arg.startsWith("--file=")) files.push(arg.slice("--file=".length));
    else if (/^-f./.test(arg)) files.push(arg.slice(2));
  }
  const [file] = files;
  return files.length === 1 && file !== undefined && file.length > 0
    ? { type: "files", files }
    : { type: "unresolvable", why: `${name} program text` };
}

/**
 * A package script named alone. Anything after the name is unresolved (round 2 N5): an option is the
 * runner's (`--script-shell=./x.sh` selects the shell), and arguments are appended to the script body
 * (`npm run tool -- evil.ts` runs `tsx evil.ts`), so the digest would not cover what runs.
 */
function scriptOrFile(args: readonly string[], fileFallback: boolean, runner: string): InterpreterTarget {
  const [name, ...after] = args;
  if (name === undefined || name.startsWith("-")) return { type: "unresolvable", why: "no script name" };
  if (after.length > 0) return { type: "unresolvable", why: `${runner} script with options or arguments` };
  return { type: "package_script", name, fileFallback, runner };
}

/** Options that make a package manager run another package's scripts (the digest would be of the wrong one). */
const PM_REDIRECTS = [
  "--prefix",
  "-C",
  "--dir",
  "--cwd",
  "--workspace",
  "-w",
  "--workspaces",
  "-ws",
  "--filter",
  "-F",
].concat(["--recursive", "-r", "--global", "-g", "--include-workspace-root", "--top-level"]);

function packageManagerTarget(name: string, args: readonly string[]): InterpreterTarget | undefined {
  const [sub, ...rest] = args;
  if (sub === undefined) return undefined;
  // Review #5: any option before the subcommand hides it (`npm --silent run build`): never guess.
  if (sub.startsWith("-")) return { type: "unresolvable", why: `${name} with options before the subcommand` };
  if (args.some((arg) => PM_REDIRECTS.some((option) => arg === option || arg.startsWith(`${option}=`)))) {
    return { type: "unresolvable", why: `${name} running another package` };
  }
  if (sub === "run" || sub === "run-script") return scriptOrFile(rest, false, name);
  if (PM_EXEC.has(sub)) return { type: "unresolvable", why: `${name} ${sub}` };
  if (NPM_SCRIPT_ALIASES.has(sub))
    return scriptOrFile([sub === "t" || sub === "tst" ? "test" : sub, ...rest], false, name);
  if (name === "npm" || PM_BUILTINS.has(sub)) return undefined;
  return scriptOrFile(args, false, name);
}

/** Recipe-runner options that change neither the file nor what runs (round 2 N7: a closed grammar). */
const RECIPE_FLAGS = {
  make: new Set(["-s", "--silent", "--quiet", "-k", "--keep-going", "--no-print-directory"]),
  just: new Set(["-q", "--quiet"]),
};
const RECIPE_FILE_OPTIONS = { make: ["-f", "--file", "--makefile"], just: ["-f", "--justfile"] };

/**
 * A make / just invocation read by a closed grammar: the flags above, one file option (`-f X`, `-fX`
 * for make, `--file=X`), and one target. Any other option (`-C`, `-I`, `-e`, `-j`, `--shell`), a
 * command-line variable (`SHELL=./x.sh`), or a second file is unresolved (round 2 N7).
 */
function recipeTarget(name: string, args: readonly string[]): InterpreterTarget {
  const runner = name === "just" ? "just" : "make";
  const files: string[] = [];
  const targets: string[] = [];
  const fileOptions = RECIPE_FILE_OPTIONS[runner];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    const long = fileOptions.find((option) => option.startsWith("--") && arg.startsWith(`${option}=`));
    if (fileOptions.includes(arg)) {
      const value = args[(i += 1)];
      if (value === undefined) return { type: "unresolvable", why: `${runner} ${arg} without a file` };
      files.push(value);
    } else if (long !== undefined) files.push(arg.slice(long.length + 1));
    else if (runner === "make" && /^-f./.test(arg)) files.push(arg.slice(2));
    else if (RECIPE_FLAGS[runner].has(arg)) continue;
    else if (arg.startsWith("-") || arg.includes("=")) return { type: "unresolvable", why: `${runner} ${arg}` };
    else targets.push(arg);
  }
  if (files.length > 1) return { type: "unresolvable", why: `${runner} with several files` };
  if (targets.length > 1) return { type: "unresolvable", why: `${runner} with several targets` };
  return { type: "recipe", runner, file: files[0] ?? null, target: targets[0] ?? null };
}

/**
 * The interpreter target of a command, or `undefined` when the command is not an interpreter by this
 * list. A `program` target still needs the normalizer to confirm the path lies inside the worktree.
 */
export function interpreterTarget(argv: readonly string[]): InterpreterTarget | undefined {
  const [argv0, ...args] = argv;
  if (argv0 === undefined) return undefined;
  const name = programName(argv0);
  if (has(SHELLS, name)) return runtimeTarget(name, args);
  if (name === "bun") return runtimeTarget(name, args);
  if (has(PACKAGE_MANAGERS, name)) return packageManagerTarget(name, args);
  if (has(RUNTIMES, name)) return runtimeTarget(name, args);
  if (has(PROGRAM_TEXT_TOOLS, name)) return programTextTarget(name, args);
  if (has(PACKAGE_RUNNERS, name)) return { type: "unresolvable", why: name };
  if (has(RECIPE_RUNNERS, name)) return recipeTarget(name, args);
  if (has(TOOLCHAIN_RUN, name) && args[0] === "run") return { type: "unresolvable", why: `${name} run` };
  if (has(WRAPPERS, name)) return { type: "unresolvable", why: name };
  if (name === "find" && args.some((arg) => FIND_EXEC.has(arg))) return { type: "unresolvable", why: "find -exec" };
  // Any git invocation may run code: hooks (post-index-change on `git status`), submodule helpers,
  // configured drivers and pagers, `-c` (round 3 F2; owner decision 2026-12-11). Never auto-allowed.
  if (name === "git") return { type: "unresolvable", why: "git runs hooks and helpers" };
  return undefined;
}

/**
 * Whether a prefix-allowlist entry names a program that can run other code once arguments are
 * appended: any interpreter, wrapper, package manager or runner, `find`, or a program given by path.
 */
export function interpreterPrefix(prefix: readonly string[]): boolean {
  const [argv0] = prefix;
  if (argv0 === undefined) return true;
  const name = programName(argv0);
  const lists: readonly (readonly string[])[] = [
    SHELLS,
    RUNTIMES,
    PACKAGE_RUNNERS,
    PACKAGE_MANAGERS,
    RECIPE_RUNNERS,
    PROGRAM_TEXT_TOOLS,
    TOOLCHAIN_RUN,
    WRAPPERS,
    ["find"],
  ];
  return argv0.includes("/") || lists.some((list) => has(list, name)) || interpreterTarget(prefix) !== undefined;
}
