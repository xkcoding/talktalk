// The effective environment of the agent's commands (cross-review round 5 F5). Variables can change
// what a vetted program reads or runs (`GREP_OPTIONS=-f /dev/stdin`, `MAGIC=…`, `NODE_OPTIONS=--require`),
// so every variable outside this allowlist sends the action to the owner, with no exact-argv allow and
// no grant (rule scope.environment; the mandate's own credential variables are exempt there). Only
// names are recorded, never values. Reviewed by the owner in rules/RULES.md (task 3.2).
import { inside } from "../paths.ts";

/**
 * Variables the lane host sets (overview §2.12 lane environment) or that change only presentation:
 * identity and paths, locale and time zone (formatting and collation only), terminal type, the lane
 * proxy, the lane's git configuration, and talktalk's own ids. Not listed, so owner: `GREP_OPTIONS`,
 * `MAGIC`, `POSIXLY_CORRECT` (changes option parsing), `LS_COLORS` (terminal escape sequences),
 * `LOCPATH`/`NLSPATH` (load files), `*_OPTIONS`, `LD_*`/`DYLD_*`, `BASH_ENV`, `ENV`, and anything else.
 */
export const ENV_ALLOWLIST: readonly string[] = [
  "HOME",
  "USER",
  "LOGNAME",
  "PATH",
  "TMPDIR",
  "SHELL",
  "PWD",
  "OLDPWD",
  "SHLVL",
  "_",
  "TERM",
  "COLORTERM",
  "NO_COLOR",
  "TZ",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "LC_COLLATE",
  "LC_MESSAGES",
  "LC_NUMERIC",
  "LC_TIME",
  "LC_MONETARY",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
  "no_proxy",
  "GIT_CONFIG_GLOBAL",
  "GIT_CONFIG_NOSYSTEM",
  "TT_SOCKET",
  "TT_TASK_ID",
  "TT_ATTEMPT_ID",
  "TT_GENERATION",
];

/** Allowlisted variables whose value is a directory programs read files from: never the worktree. */
const DIRECTORY_VARIABLES = ["HOME", "TMPDIR"];

/** Names in `env` outside the allowlist, plus HOME / TMPDIR when they point into the worktree; sorted. */
export function unvettedEnv(env: Readonly<Record<string, string>>, worktree: string): string[] {
  const names = Object.keys(env).filter((name) => !ENV_ALLOWLIST.includes(name));
  for (const name of DIRECTORY_VARIABLES) {
    const value = env[name];
    if (value !== undefined && value.startsWith("/") && inside(value, worktree)) names.push(name);
  }
  return [...new Set(names)].toSorted();
}
