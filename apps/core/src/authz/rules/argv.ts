// Argv helpers the rule matchers share (pure; no IO).
import type { Action } from "../action.ts";
import { programName } from "./interpreters.ts";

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

/** Positional arguments (not options). */
export const positionals = (args: readonly string[]): string[] => args.filter((arg) => !arg.startsWith("-"));
