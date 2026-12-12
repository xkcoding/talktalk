// Renders the rule table and the interpreter list as markdown for the owner's review (task 3.2).
import type { Action } from "../action.ts";
import { ENV_ALLOWLIST } from "../normalize/env.ts";
import { VETTED_BIN } from "../normalize/vetted.ts";
import {
  BUILD_TOOLS,
  DIGEST_RUNNERS,
  PACKAGE_MANAGERS,
  PACKAGE_RUNNERS,
  PROGRAM_TEXT_TOOLS,
  RECIPE_RUNNERS,
  RUNTIMES,
  SHELLS,
  WRAPPERS,
} from "./interpreters.ts";
import { VETTED_PROGRAMS } from "./readonly.ts";
import type { Rule } from "./rule.ts";
import { RULE_SET_VERSION } from "./table.ts";

const cell = (text: string): string => text.replaceAll("|", "\\|").replaceAll("\n", " ");

function show(action: Action): string {
  if (action.kind === "exec")
    return `\`${action.argv.join(" ")}\`${action.cwd === "/wt" ? "" : ` (cwd ${action.cwd})`}`;
  if (action.network !== undefined) {
    const { host, port, method } = action.network;
    return `${action.kind} ${method ?? ""} ${host}:${port}`.replace("  ", " ");
  }
  return action.paths.length === 0 ? `kind ${action.kind}` : `${action.kind} ${action.paths.join(", ")}`;
}

const list = (actions: readonly Action[]): string => actions.map(show).join("; ");

/** How a vetted program's operands are checked (round 5 F4). */
const OPERANDS = {
  files: "regular files only (lstat; no symlink, FIFO, device, `-`); at least one",
  metadata: "any type (metadata only)",
  text: "strings",
} as const;

export function renderRules(rules: readonly Rule[]): string {
  const header = [
    "# Authorization rule table",
    "",
    `Generated from \`apps/core/src/authz/rules/\` (rule set \`${RULE_SET_VERSION}\`). Do not edit by hand:`,
    "`bun test apps/core/src/authz/rules` fails when this file and the table differ; regenerate with",
    "`TT_WRITE_RULES=1 bun test apps/core/src/authz/rules`, then format it with `bunx oxfmt`.",
    "",
    "Pipeline order (design.md D1): any S5 reason (external, irreversible, credential, trust_config) or",
    "an owner rule → owner; a deny rule or the mandate's exec deny list → deny; a grant or an exact",
    "scope match with no scope reason → allow; anything else → owner. Fixtures are classified against",
    "worktree `/wt`, write paths `/wt/**` and network hosts `registry.npmjs.org` (GET, HEAD).",
    "",
    "| Rule id | Effect | Reasons | Matches | Positive fixtures | Negative fixtures | Source |",
    "|---|---|---|---|---|---|---|",
  ];
  const rows = rules.map((rule) =>
    [
      rule.id,
      rule.effect,
      rule.reasons.join(", ") || "—",
      rule.matches,
      list(rule.fixtures.positive),
      list(rule.fixtures.negative),
      rule.source,
    ]
      .map(cell)
      .join(" | "),
  );
  const interpreters = [
    "",
    "## Interpreter list (`rules/interpreters.ts`)",
    "",
    "Never allowed by prefix or by an exact template argv; a grant matches only identical argv, cwd and",
    "content digest (INV-AUTHZ-002).",
    "",
    `Content digest (owner decision 2026-12-11, round 3 F4/F5): only \`<runner> <file>\` with runner one of ${DIGEST_RUNNERS.join(", ")} (by name or from a system directory), no option and no further argument; the digest covers the worktree file and requires \`bunfig.toml\` (bun) or \`sitecustomize.py\`/\`usercustomize.py\` beside the script (python3) to be absent. Every other interpreter form below has no digest: the owner is asked every time and no grant can be created.`,
    "",
    `- Shells: ${SHELLS.join(", ")}`,
    `- Runtimes: ${RUNTIMES.join(", ")}`,
    `- Package runners: ${PACKAGE_RUNNERS.join(", ")}`,
    `- Package managers (every invocation: scripts, and installs that run lifecycle scripts): ${PACKAGE_MANAGERS.join(", ")}`,
    `- Recipe runners: ${RECIPE_RUNNERS.join(", ")}`,
    `- Program-text tools: ${PROGRAM_TEXT_TOOLS.join(", ")}`,
    `- Build tools (every invocation: build scripts, proc macros, generators and plugins run repository code): ${BUILD_TOOLS.join(", ")}`,
    `- Wrappers (the hard list also classifies the command after env, nice, timeout, nohup, command, exec, time): ${WRAPPERS.join(", ")}`,
    "- `find` with `-exec`, `-execdir`, `-ok`, `-okdir`",
    "- Any program given by a path that resolves inside the worktree",
    "- Every `git` invocation (no digest; round 3 F2, owner decision 2026-12-11): hooks such as `post-index-change` on `git status`, submodule helpers, configured drivers and pagers can run code under any subcommand",
    "",
    "## Vetted programs: prefix allowlist, exact argv and grants (`rules/readonly.ts`)",
    "",
    "Owner decision 2026-12-11 (cross-review rounds 2–4; a deviation from design.md D7, which only",
    "rejected interpreters). The table below is the vetted list: programs that never run repository",
    "code, load no repository config or plugin, and write nothing under the options in their grammar.",
    "",
    "- Prefix entry: only `ls` and `pwd` (they read no file contents at all).",
    "- Exact template argv, and an owner grant without a content digest: only a vetted program whose",
    "  options all parse with its grammar, none naming a file (an input-list file such as `file -f`,",
    "  `grep -f` selects more files by its content), within its operand limit, and, for a program that",
    "  descends, with no directory operand.",
    "- Every other program (eslint, pytest, cp, mkdir, curl, git, build tools, …) asks the owner every",
    "  time: never allowed by prefix or exact argv, and no Allow for task.",
    "",
    "Options outside a program's grammar (for example `tail -f`, `grep --exclude-from`, `diff --from-file`)",
    "make the invocation unvetted, so it asks the owner. `sort` (spills temporary files) and `tr` (reads",
    "only stdin) are not vetted.",
    "",
    `A vetted program must resolve, through the command's effective PATH, to an executable whose real path has the requested name and lies directly in ${VETTED_BIN.map((dir) => `\`${dir}\``).join(" or ")} (round 5 F7, round 6 N1: a link named \`ls\` to \`/bin/sh\` is not \`ls\`); a program found or linked in the worktree or the lane's TMPDIR, or resolving anywhere else, asks the owner. A \`<runner> <file>\` runner must resolve through PATH outside the worktree and TMPDIR, and its real path is part of the digest.`,
    "",
    "## Environment allowlist (`normalize/env.ts`)",
    "",
    "Round 5 F5: a command whose environment holds any other variable (other than the mandate's own",
    "credential variables), asks the owner every time: never allowed by exact argv, prefix or grant. Only",
    "variable names are recorded. Round 6 N2: HOME must resolve (real path) to the lane's configured home",
    "and TMPDIR must resolve outside the worktree. A shell is unwrapped only for a plain `-c`; a login",
    "(`-l`, `-lc`, `--login`), interactive or rcfile shell runs startup files and stays an interpreter.",
    "Round 6 N4: values must have a strict form — TZ a zone name (no leading `:` or `/`, no `.`), LANG and",
    "LC_* `xx_XX.UTF-8`, `C`, `C.UTF-8` or `POSIX`, TERM one of xterm-256color, xterm, dumb,",
    "screen-256color, tmux-256color, and every PATH entry absolute without `.` or `..` — else the owner.",
    "",
    ENV_ALLOWLIST.map((name) => `\`${name}\``).join(", "),
    "",
    "A command that may read file contents below a directory — a recursive flag (`-r`, `-R`, `--recursive`,",
    "`-d recurse`), any directory operand, or a program that recurses by default (`rg`, `ag`, `ack`, `ug`) —",
    "is never allowed by exact argv and never grantable: the owner is asked every time. Programs that read",
    "only names and metadata below a directory or never descend (`ls`, `find`, `du`, `tree`, `cat`, `wc`, …)",
    "are exempt (`normalize/normalize.ts`). No walk of the tree is attempted; this is the fail-closed choice.",
    "",
    "| Program | Prefix entry | Operands | Short flags | Short options with a value | Long options | Options naming a file | Directory operands |",
    "|---|---|---|---|---|---|---|---|",
    ...VETTED_PROGRAMS.map((entry) =>
      [
        `\`${entry.prefix.join(" ")}\``,
        entry.prefixAllowed ? "allowed" : "not allowed",
        OPERANDS[entry.input],
        entry.flags === "" ? "—" : `\`${entry.flags}\``,
        entry.valued === "" ? "—" : `\`${entry.valued}\``,
        [...entry.long, ...entry.longValued].map((option) => `\`${option}\``).join(", ") || "—",
        entry.fileOptions.map((option) => `\`${option}\``).join(", ") || "—",
        (entry.descends ? "not read-only (descends)" : "allowed (does not read below)") +
          (entry.maxOperands === undefined ? "" : `; at most ${entry.maxOperands} operand`),
      ].join(" | "),
    ).map((row) => `| ${row} |`),
    "",
  ];
  return [...header, ...rows.map((row) => `| ${row} |`), ...interpreters].join("\n");
}
