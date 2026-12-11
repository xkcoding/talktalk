// Renders the rule table and the interpreter list as markdown for the owner's review (task 3.2).
import type { Action } from "../action.ts";
import {
  PACKAGE_MANAGERS,
  PACKAGE_RUNNERS,
  PROGRAM_TEXT_TOOLS,
  RECIPE_RUNNERS,
  RUNTIMES,
  SHELLS,
  TOOLCHAIN_RUN,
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
    "Never allowed by prefix; a grant matches only identical argv, cwd and content digest (INV-AUTHZ-002).",
    "",
    `- Shells (with \`-c\`: inline code, no digest; with a script: digest of the script): ${SHELLS.join(", ")}`,
    `- Runtimes (\`-c/-e/-m/--eval\`: no digest; with a file: digest of the file): ${RUNTIMES.join(", ")}`,
    `- Package runners (no digest): ${PACKAGE_RUNNERS.join(", ")}`,
    `- Package managers \`run\`/\`run-script\`, \`test\`/\`start\`, yarn/pnpm script shorthand with the script named alone (digest of the script body, its lifecycle scripts, named files and \`bunfig.toml\` preloads; any option or argument after the name, a \`.npmrc\` or a yarnrc: no digest); \`exec\`/\`x\`/\`dlx\`/\`create\` (no digest): ${PACKAGE_MANAGERS.join(", ")}`,
    `- Recipe runners with a closed option grammar (one file, one target, \`-s\`/\`-k\`/\`-q\`-style flags) and a closed file subset (\`normalize/recipes.ts\`): digest of the whole file, the recipe and its prerequisites; anything else: no digest: ${RECIPE_RUNNERS.join(", ")}`,
    `- Program-text tools (inline program: no digest; \`-f FILE\`: digest of the file): ${PROGRAM_TEXT_TOOLS.join(", ")}`,
    `- \`run\` subcommand (no digest): ${TOOLCHAIN_RUN.join(", ")}`,
    `- Wrappers (no digest; the hard list also classifies the command after env, nice, timeout, nohup, command, exec, time): ${WRAPPERS.join(", ")}`,
    "- `find` with `-exec`, `-execdir`, `-ok`, `-okdir` (no digest)",
    "- Any program given by a path that resolves inside the worktree (digest of the program file)",
    "- Every `git` invocation (no digest; round 3 F2, owner decision 2026-12-11): hooks such as `post-index-change` on `git status`, submodule helpers, configured drivers and pagers can run code under any subcommand",
    "",
    "## Prefix allowlist and option grammars (`rules/readonly.ts`)",
    "",
    "Owner decision 2026-12-11 (cross-review rounds 2 and 3; a deviation from design.md D7, which only",
    "rejected interpreters): a template prefix entry may only name a program that never reads file",
    "contents and never runs a helper under any option in its grammar — `ls` and `pwd`. Every other",
    "command, every `git` command included, needs an exact argv or the owner.",
    "",
    "The grammars below say which arguments are files (for classification) and which options name a file",
    "the program reads. An exact template argv allows a command only if it is not an interpreter and either",
    "has no option at all, or every option is in its program's grammar, none names a file, and a program",
    "that descends has no directory operand.",
    "",
    "| Program | Prefix entry | Short flags | Short options with a value | Long options | Options naming a file | Directory operands |",
    "|---|---|---|---|---|---|---|",
    ...VETTED_PROGRAMS.map((entry) =>
      [
        `\`${entry.prefix.join(" ")}\``,
        entry.prefixAllowed ? "allowed" : "not allowed",
        entry.flags === "" ? "—" : `\`${entry.flags}\``,
        entry.valued === "" ? "—" : `\`${entry.valued}\``,
        [...entry.long, ...entry.longValued].map((option) => `\`${option}\``).join(", ") || "—",
        entry.fileOptions.map((option) => `\`${option}\``).join(", ") || "—",
        entry.descends ? "not read-only (descends)" : "allowed (does not read below)",
      ].join(" | "),
    ).map((row) => `| ${row} |`),
    "",
  ];
  return [...header, ...rows.map((row) => `| ${row} |`), ...interpreters].join("\n");
}
