// Pure policies shared by the agent hook adapters (Claude Code, Codex, Antigravity, omp).
import path from "node:path";

/** Splits a shell command line into words, honouring simple quotes. */
export function shellWords(command: string): string[] {
  const words: string[] = [];
  for (const match of command.matchAll(/"((?:\\.|[^"\\])*)"|'([^']*)'|(\S+)/g)) {
    words.push(match[1] ?? match[2] ?? match[3] ?? "");
  }
  return words;
}

// git commit short options that take an argument: the rest of the cluster (or the next word) is it.
const COMMIT_ARG_FLAGS = new Set(["m", "F", "c", "C", "t"]);

function commitSkipsHooks(args: readonly string[]): boolean {
  for (let index = 0; index < args.length; index++) {
    const arg = args[index] ?? "";
    if (arg === "--") return false;
    if (arg === "--no-verify") return true;
    if (!arg.startsWith("-") || arg.startsWith("--")) continue;
    for (const [position, flag] of arg.slice(1).split("").entries()) {
      if (flag === "n") return true;
      if (COMMIT_ARG_FLAGS.has(flag)) {
        if (position === arg.length - 2) index++; // the argument is the next word
        break;
      }
    }
  }
  return false;
}

const FIX =
  "Hooks are how this repo keeps quality (ADR 0003 §2.7). Do not bypass them: run `bun run check:fast`, fix what fails, then commit normally.";

/** Why a shell command must be blocked, or undefined when it may run. */
export function blockedShellReason(command: string): string | undefined {
  for (const segment of command.split(/&&|\|\||;|\||\n/)) {
    const words = shellWords(segment.trim());
    const firstCommandWord = words.findIndex((word) => !/^\w+=/.test(word));
    const envAssignments = words.slice(0, firstCommandWord === -1 ? words.length : firstCommandWord);
    const rest = words.slice(envAssignments.length);
    if (rest[0] !== "git") continue;
    if (envAssignments.some((word) => /^LEFTHOOK(_EXCLUDE)?=/.test(word))) {
      return `Disabling lefthook (${envAssignments.join(" ")}) is not allowed. ${FIX}`;
    }
    if (
      rest.some(
        (word, index) =>
          word.includes("core.hooksPath") &&
          (rest[index - 1] === "-c" || rest[1] === "config" || word.startsWith("core.hooksPath")),
      )
    ) {
      return `Changing core.hooksPath is not allowed. ${FIX}`;
    }
    // Skip global options (git -C dir -c k=v …) to find the subcommand.
    let index = 1;
    while (index < rest.length && (rest[index] ?? "").startsWith("-"))
      index += ["-C", "-c"].includes(rest[index] ?? "") ? 2 : 1;
    const subcommand = rest[index];
    const args = rest.slice(index + 1);
    if (subcommand === "commit" && commitSkipsHooks(args))
      return `\`git commit --no-verify\` / \`-n\` is not allowed. ${FIX}`;
    if (args.includes("--no-verify")) return `\`git ${subcommand} --no-verify\` is not allowed. ${FIX}`;
  }
  return undefined;
}

const GATED_PREFIXES = [
  "apps/",
  "packages/",
  "scripts/",
  ".github/",
  ".config/",
  ".claude/",
  ".codex/",
  ".agents/",
  ".omp/",
];

/**
 * Whether a changed path should make the stop hook run the gate: code and configuration only.
 * Documentation, design and spike-only turns are not blocked.
 */
export function isGatedPath(file: string): boolean {
  if (file.endsWith(".md")) return false;
  if (GATED_PREFIXES.some((prefix) => file.startsWith(prefix))) return true;
  return !file.includes("/"); // root configuration: package.json, bun.lock, Cargo.toml, …
}

/** Paths from `git status --porcelain=v1 -z` output. */
export function statusPaths(porcelainZ: string): string[] {
  const entries = porcelainZ.split("\0").filter((entry) => entry.length > 0);
  const paths: string[] = [];
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index] ?? "";
    paths.push(entry.slice(3));
    if (entry[0] === "R" || entry[0] === "C") index++; // the next entry is the rename source
  }
  return paths;
}

/** Files touched by a Codex `apply_patch` payload, resolved against `cwd`. */
export function patchFiles(patch: string, cwd: string): string[] {
  const files = new Set<string>();
  for (const match of patch.matchAll(/^\*\*\* (?:Add File|Update File|Move to): (.+)$/gm)) {
    files.add(path.resolve(cwd, (match[1] ?? "").trim()));
  }
  return [...files];
}
