// The effective environment of the agent's commands (cross-review round 5 F5). Variables can change
// what a vetted program reads or runs (`GREP_OPTIONS=-f /dev/stdin`, `MAGIC=…`, `NODE_OPTIONS=--require`),
// so every variable outside this allowlist sends the action to the owner, with no exact-argv allow and
// no grant (rule scope.environment; the mandate's own credential variables are exempt there). Only
// names are recorded, never values. Reviewed by the owner in rules/RULES.md (task 3.2).
import { inside } from "../paths.ts";
import { canonical, type NormalizeContext } from "./fs.ts";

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

const LOCALE = /^([a-z]{2,3}_[A-Z]{2}\.UTF-8|C|C\.UTF-8|POSIX)$/;
/** Terminal types whose terminfo is the system's (round 6 N4). */
const TERMS = new Set(["xterm-256color", "xterm", "dumb", "screen-256color", "tmux-256color"]);

/**
 * Strict value forms (round 6 N4): an allowlisted variable whose value can name a file or change
 * parsing must look like this, else the action goes to the owner. TZ is a zone name only (a leading
 * `:` or `/` names a file `tzset` reads; no `.`, so no `..`); locales are `xx_XX.UTF-8`, `C`,
 * `C.UTF-8` or `POSIX`; TERM is one of a fixed set; every PATH entry is absolute with no `.` or `..`.
 */
const VALUE_FORMS: Readonly<Record<string, (value: string) => boolean>> = {
  TZ: (value) => /^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+)*$/.test(value),
  LANG: (value) => LOCALE.test(value),
  TERM: (value) => TERMS.has(value),
  PATH: (value) =>
    value
      .split(":")
      .every((entry) => entry.startsWith("/") && !entry.split("/").some((part) => part === "." || part === "..")),
};
const valueForm = (name: string): ((value: string) => boolean) | undefined =>
  name.startsWith("LC_") ? VALUE_FORMS["LANG"] : VALUE_FORMS[name];

/** A directory variable's real path, or `undefined` when it is not absolute. */
const realDir = (value: string, ctx: NormalizeContext): string | undefined =>
  value.startsWith("/") ? canonical(value, "/", ctx.fs) : undefined;

/**
 * Names in the environment outside the allowlist, plus allowlisted variables whose value is not in its
 * strict form; sorted. Round 6 N2: HOME (login profiles, terminfo, `~/.magic`) must resolve to the
 * lane's configured home, and TMPDIR must resolve outside the worktree — both by real path, so `.`
 * or `other/../worktree` spellings do not pass.
 */
export function unvettedEnv(ctx: NormalizeContext): string[] {
  const { env } = ctx;
  const names = Object.keys(env).filter((name) => {
    if (!ENV_ALLOWLIST.includes(name)) return true;
    const form = valueForm(name);
    return form !== undefined && !form(env[name] ?? "");
  });
  const home = env["HOME"];
  if (home !== undefined && realDir(home, ctx) !== canonical(ctx.home, "/", ctx.fs)) names.push("HOME");
  const tmp = env["TMPDIR"];
  if (tmp !== undefined) {
    const real = realDir(tmp, ctx);
    if (real === undefined || inside(real, canonical(ctx.worktree, "/", ctx.fs))) names.push("TMPDIR");
  }
  return [...new Set(names)].toSorted();
}
