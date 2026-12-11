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
/** Options of a runtime whose value is code or a module, not a file. */
const INLINE_FLAGS = new Set(["-c", "-e", "--eval", "-p", "--print", "-m", "-r", "--require", "-E"]);
const NPM_SCRIPT_ALIASES = new Set(["test", "t", "tst", "start", "stop", "restart"]);
const PM_EXEC = new Set(["exec", "x", "dlx", "create"]);
/** Built-in yarn / pnpm commands; any other first word runs the `package.json` script of that name. */
const PM_BUILTINS = new Set(
  "add audit bin cache config dedupe help import info init install i link list ls login logout outdated pack publish rebuild remove rm store unlink up update upgrade version why workspace workspaces env".split(
    " ",
  ),
);

export type InterpreterTarget =
  /** A script file named by the argv (resolved against cwd). */
  | { readonly type: "file"; readonly file: string }
  /** argv[0] is a path that resolves inside the worktree (set by the normalizer, which resolves it). */
  | { readonly type: "program"; readonly file: string }
  /** A `package.json` script, or (for `bun run`) a file of that name when no script matches. */
  | { readonly type: "package_script"; readonly name: string; readonly fileFallback: boolean }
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
const operands = (args: readonly string[]): string[] => args.filter((arg) => !arg.startsWith("-"));

function runtimeTarget(name: string, args: readonly string[]): InterpreterTarget {
  if (name === "bun") {
    const [sub, ...rest] = args;
    if (sub === "run") {
      const redirected = rest.some((arg) =>
        PM_REDIRECTS.some((option) => arg === option || arg.startsWith(`${option}=`)),
      );
      return redirected ? { type: "unresolvable", why: "bun run in another package" } : scriptOrFile(rest, true);
    }
    if (sub === undefined || sub === "test" || sub === "x" || sub === "repl" || sub.startsWith("-")) {
      return { type: "unresolvable", why: `bun ${sub ?? ""}`.trim() };
    }
    if (has(["install", "i", "add", "remove", "update", "link", "pm", "create", "init", "build"], sub)) {
      return { type: "unresolvable", why: `bun ${sub}` };
    }
    return { type: "file", file: sub };
  }
  if (name === "deno") {
    const [sub, ...rest] = args;
    const file = sub === "run" ? operands(rest)[0] : undefined;
    return file === undefined ? { type: "unresolvable", why: "deno" } : { type: "file", file };
  }
  if (args.some((arg) => INLINE_FLAGS.has(arg) || /^-[a-zA-Z]*c$/.test(arg))) {
    return { type: "unresolvable", why: `${name} with inline code` };
  }
  const file = operands(args)[0];
  return file === undefined ? { type: "unresolvable", why: `${name} reads stdin` } : { type: "file", file };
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
    ? { type: "file", file }
    : { type: "unresolvable", why: `${name} program text` };
}

function scriptOrFile(args: readonly string[], fileFallback: boolean): InterpreterTarget {
  const name = operands(args)[0];
  return name === undefined
    ? { type: "unresolvable", why: "no script name" }
    : { type: "package_script", name, fileFallback };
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
  if (sub === "run" || sub === "run-script") return scriptOrFile(rest, false);
  if (PM_EXEC.has(sub)) return { type: "unresolvable", why: `${name} ${sub}` };
  if (NPM_SCRIPT_ALIASES.has(sub)) {
    return { type: "package_script", name: sub === "t" || sub === "tst" ? "test" : sub, fileFallback: false };
  }
  if (name === "npm" || PM_BUILTINS.has(sub)) return undefined;
  return { type: "package_script", name: sub, fileFallback: false };
}

function recipeTarget(name: string, args: readonly string[]): InterpreterTarget {
  const runner = name === "just" ? "just" : "make";
  let file: string | null = null;
  const targets: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    if (arg === "-f" || arg === "--file" || arg === "--justfile") {
      file = args[i + 1] ?? null;
      i += 1;
    } else if (arg.startsWith("-") || arg.includes("=")) {
      if (arg === "-C" || arg === "--directory") return { type: "unresolvable", why: `${runner} -C` };
    } else targets.push(arg);
  }
  if (targets.length > 1) return { type: "unresolvable", why: `${runner} with several targets` };
  return { type: "recipe", runner, file, target: targets[0] ?? null };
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
  // `git -c core.pager=…` / `--config-env` can make git run arbitrary programs.
  if (name === "git" && args.some((arg) => arg === "-c" || arg.startsWith("--config-env"))) {
    return { type: "unresolvable", why: "git -c" };
  }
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
