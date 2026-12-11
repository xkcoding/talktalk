// Argv helpers the rule matchers share (pure; no IO).
import type { Action } from "../action.ts";
import { programName } from "./interpreters.ts";
import { parseVetted } from "./readonly.ts";

/** Git global options that take a separate value (`git -C dir push`). */
const GIT_VALUE_OPTIONS = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--exec-path",
  "--config-env",
]);

/** The git subcommand and its arguments after the global options, or `undefined` if not git. */
export function gitCommand(action: Action): { readonly sub: string; readonly args: readonly string[] } | undefined {
  if (action.kind !== "exec" || programName(action.argv[0] ?? "") !== "git") return undefined;
  for (let i = 1; i < action.argv.length; i += 1) {
    const arg = action.argv[i] ?? "";
    if (GIT_VALUE_OPTIONS.has(arg)) i += 1;
    else if (!arg.startsWith("-")) return { sub: arg, args: action.argv.slice(i + 1) };
  }
  return undefined;
}

/** `gh <group> <sub>` (e.g. `pr create`), or `undefined` if not gh. */
export function ghCommand(
  action: Action,
): { readonly group: string; readonly sub: string; readonly args: readonly string[] } | undefined {
  if (action.kind !== "exec" || programName(action.argv[0] ?? "") !== "gh") return undefined;
  const words = action.argv.slice(1);
  return { group: words[0] ?? "", sub: words[1] ?? "", args: words.slice(2) };
}

export const program = (action: Action): string | undefined =>
  action.kind === "exec" && action.argv[0] !== undefined ? programName(action.argv[0]) : undefined;

/** Short-option clusters count: `-fdx` contains `f`. */
export function hasFlag(args: readonly string[], short: string | undefined, ...long: string[]): boolean {
  return args.some(
    (arg) =>
      long.some((name) => arg === name || arg.startsWith(`${name}=`)) ||
      (short !== undefined && /^-[a-zA-Z]+$/.test(arg) && arg.slice(1).includes(short)),
  );
}

/** The value of an option given as `-X VALUE`, `-XVALUE`, `--name VALUE` or `--name=VALUE`. */
export function optionValue(args: readonly string[], short: string, long: string): string | undefined {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    if (arg === short || arg === long) return args[i + 1];
    if (arg.startsWith(`${long}=`)) return arg.slice(long.length + 1);
    if (arg.startsWith(short) && arg.length > short.length && !arg.startsWith("--")) return arg.slice(short.length);
  }
  return undefined;
}

/**
 * Every argument that may name a path (review #4, #9): operands, the value of `--name=VALUE`, and the
 * value attached to a short option (`-f.env`, `-oX`). Over-inclusion only adds paths to check, so
 * `-la` yields a harmless `a`; nothing that may be a path is dropped. URLs are not paths.
 */
export function pathCandidates(argv: readonly string[]): string[] {
  // A vetted program's grammar says exactly which arguments are files (`grep -nf.env` → `.env`).
  // Option values may be colon-separated lists of files (`file -m magic:.env`; round 3 F1).
  const parsed = parseVetted(argv);
  if (parsed !== undefined)
    return [...parsed.operands, ...parsed.values, ...parsed.values.flatMap((value) => value.split(":"))].filter(
      (value) => value.length > 0 && !value.includes("://"),
    );
  const out: string[] = [];
  for (const arg of argv.slice(1)) {
    let value: string | undefined;
    if (arg.startsWith("--")) value = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : undefined;
    else if (arg.startsWith("-")) {
      // Unknown grammar: a cluster like `-nf.env` may end in any option's value; take every suffix.
      for (let k = 2; k < arg.length; k += 1) out.push(arg.slice(k));
      continue;
    } else value = arg;
    if (value !== undefined && value.length > 0 && !value.includes("://")) out.push(value);
  }
  return out;
}

/** Positional arguments (not options). */
export const positionals = (args: readonly string[]): string[] => args.filter((arg) => !arg.startsWith("-"));

const SKIP_WITH_VALUE: Readonly<Record<string, ReadonlySet<string>>> = {
  env: new Set(["-u", "--unset", "-C", "--chdir"]),
  nice: new Set(["-n", "--adjustment"]),
  timeout: new Set(["-s", "--signal", "-k", "--kill-after"]),
  nohup: new Set(),
  command: new Set(),
  exec: new Set(["-a"]),
  time: new Set(["-o", "-f"]),
};

/**
 * The command a wrapper runs (`env FOO=1 git push` → `git push`), so the hard list sees through
 * `env`, `nice`, `timeout`, `nohup`, `command`, `exec` and `time`. `undefined` when not a wrapper or
 * when the wrapped command cannot be read (`env -S`, nothing after the options).
 */
export function wrappedCommand(argv: readonly string[]): string[] | undefined {
  const name = programName(argv[0] ?? "");
  const withValue = SKIP_WITH_VALUE[name];
  if (withValue === undefined) return undefined;
  let i = 1;
  for (; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg === "-S" || arg.startsWith("--split-string")) return undefined;
    if (withValue.has(arg)) i += 1;
    else if (arg === "--") {
      i += 1;
      break;
    } else if (!arg.startsWith("-") && !(name === "env" && arg.includes("="))) break;
  }
  if (name === "timeout") i += 1; // the duration
  const inner = argv.slice(i);
  return inner.length === 0 ? undefined : inner;
}
