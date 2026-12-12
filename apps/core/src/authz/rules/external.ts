// Hard-list rules for externally visible and irreversible actions (docs/security.md S5; design.md
// D2; overview §9). Every match goes to the owner; no grant, template or prefix can allow it.
import type { Action } from "../action.ts";
import { covered } from "../paths.ts";
import { ghCommand, gitCommand, hasFlag, optionValue, positionals, program } from "./argv.ts";
import { programName } from "./interpreters.ts";
import { exec, file, kind, net, type Rule, type RuleContext } from "./rule.ts";

const S5_EXTERNAL = "docs/security.md S5 (externally visible); design.md D2";
const S5_IRREVERSIBLE = "docs/security.md S5 (irreversible); design.md D2";
const READ_METHODS = new Set(["GET", "HEAD"]);

const push = (action: Action) => {
  const git = gitCommand(action);
  return git?.sub === "push" ? git.args : undefined;
};

const GH_WRITES: Readonly<Record<string, readonly string[] | "all-but-read">> = {
  pr: ["create", "merge", "comment", "close", "edit", "review", "ready", "reopen", "lock", "unlock"],
  issue: "all-but-read",
  release: "all-but-read",
  repo: ["create", "delete", "fork", "rename", "edit", "archive", "unarchive", "sync"],
  workflow: ["run", "enable", "disable"],
  run: ["rerun", "cancel", "delete"],
  gist: ["create", "edit", "delete"],
  label: ["create", "edit", "delete", "clone"],
};
const GH_READS = new Set(["list", "view", "status", "download", ""]);

function ghWrite(action: Action): boolean {
  const gh = ghCommand(action);
  if (gh === undefined) return false;
  if (gh.group === "api") {
    const method = optionValue([gh.sub, ...gh.args], "-X", "--method")?.toUpperCase();
    const body = hasFlag([gh.sub, ...gh.args], undefined, "-f", "-F", "--field", "--raw-field", "--input");
    return (method !== undefined && method !== "GET") || body;
  }
  const writes = GH_WRITES[gh.group];
  if (writes === undefined) return false;
  return writes === "all-but-read" ? !GH_READS.has(gh.sub) : writes.includes(gh.sub);
}

/** A curl short cluster that holds a body option before any option that takes a value (`-sd`, `-Fx=1`). */
function curlBodyCluster(arg: string): boolean {
  if (!/^-[A-Za-z]/.test(arg) || arg.startsWith("--")) return false;
  for (const letter of arg.slice(1)) {
    if ("dFT".includes(letter)) return true;
    if ("XHAemuoxwKbcEr".includes(letter)) return false;
  }
  return false;
}

/**
 * curl/wget sending a body or using a write method. Round 4: any body, data, form or upload option is
 * external whatever `-X` says. Applies to the command of an exec action and of a network approval.
 */
function httpWrite(action: Action): boolean {
  const argv0 = action.argv[0];
  if (argv0 === undefined || (action.kind !== "exec" && action.kind !== "network")) return false;
  const name = programName(argv0);
  const args = action.argv.slice(1);
  if (name === "curl") {
    const method = optionValue(args, "-X", "--request")?.toUpperCase();
    if (method !== undefined && !READ_METHODS.has(method)) return true;
    return args.some((arg) => /^--(data|form|json|upload-file)/.test(arg) || curlBodyCluster(arg));
  }
  if (name === "wget") {
    const method = optionValue(args, "--method", "--method")?.toUpperCase();
    return (
      args.some((arg) => /^--(post|body)-(data|file)/.test(arg)) || (method !== undefined && !READ_METHODS.has(method))
    );
  }
  return false;
}

/**
 * A destination is in the mandate when its host (or host:port) is listed, or an owner grant covers it
 * for this request's method (round 3 F8: a HEAD grant does not put the host in scope for GET).
 */
function destinationCovered(action: Action, ctx: RuleContext): boolean {
  const destination = action.network;
  if (destination === undefined) return true;
  const { host, port, protocol, method } = destination;
  if (ctx.scope.network.hosts.some((entry) => entry === host || entry === `${host}:${port}`)) return true;
  return (
    method !== undefined &&
    ctx.grants.some(
      ({ matcher }) =>
        matcher.type === "network" &&
        matcher.host === host &&
        matcher.port === port &&
        matcher.protocol === protocol &&
        matcher.method === method,
    )
  );
}

const SENDERS = new Set(["mail", "mailx", "sendmail", "msmtp", "mutt"]);
const FORCE_FLAGS = ["--force", "--force-with-lease", "--force-if-includes", "--mirror"];
const DELETERS = new Set(["rm", "rmdir", "unlink", "shred", "trash"]);

function gitDiscard(action: Action): boolean {
  const git = gitCommand(action);
  if (git === undefined) return false;
  const { sub, args } = git;
  const words = positionals(args);
  switch (sub) {
    case "reset":
      return hasFlag(args, undefined, "--hard", "--merge", "--keep");
    case "clean":
      return hasFlag(args, "f", "--force");
    case "checkout":
      return args.includes("--") || words.includes(".") || hasFlag(args, "f", "--force");
    case "restore":
      return !hasFlag(args, "S", "--staged") || hasFlag(args, "W", "--worktree");
    case "stash":
      return words[0] === "drop" || words[0] === "clear";
    case "branch":
      return hasFlag(args, "D") || (hasFlag(args, "d", "--delete") && hasFlag(args, "f", "--force"));
    case "reflog":
      return words[0] === "expire" || words[0] === "delete";
    case "update-ref":
      return hasFlag(args, "d");
    default:
      return false;
  }
}

export const EXTERNAL_RULES: readonly Rule[] = [
  {
    id: "external.git-push",
    effect: "classify",
    reasons: ["external"],
    matches: "any `git push`",
    source: S5_EXTERNAL,
    match: (action) => push(action) !== undefined,
    fixtures: {
      positive: [exec("git push origin change/x"), exec("git -C . push")],
      negative: [exec("git pull"), exec("git status")],
    },
  },
  {
    id: "external.gh-write",
    effect: "classify",
    reasons: ["external"],
    matches:
      "`gh` write subcommands (pr create/merge/comment/…, issue and release writes, repo/workflow/run/gist/label writes) and `gh api` with a non-GET method or a body",
    source: S5_EXTERNAL,
    match: ghWrite,
    fixtures: {
      positive: [
        exec("gh pr create --fill"),
        exec("gh issue comment 1 -b hi"),
        exec("gh api -X POST repos/o/r/issues"),
        exec("gh api repos/o/r/labels -f name=x"),
      ],
      negative: [exec("gh pr view 1"), exec("gh issue list"), exec("gh api repos/o/r")],
    },
  },
  {
    id: "external.http-write",
    effect: "classify",
    reasons: ["external"],
    matches:
      "`curl` / `wget` (run as a command or carried by a network approval) with a method other than GET/HEAD, or any body, data, form, JSON or upload option whatever `-X` says",
    source: `${S5_EXTERNAL}; round 4`,
    match: httpWrite,
    fixtures: {
      positive: [
        exec("curl -X POST https://api.example.com/x"),
        exec("curl -d a=1 https://api.example.com"),
        exec("curl -X GET -d a=1 https://api.example.com"),
        exec("curl -sd a=1 https://api.example.com"),
        { ...net("api.example.com", 443, "GET"), argv: ["curl", "--json={}", "https://api.example.com"] },
        exec("wget --post-data=a https://x.example"),
      ],
      negative: [exec("curl -sS https://api.example.com/health"), exec("wget https://x.example/file")],
    },
  },
  {
    id: "external.network-method",
    effect: "classify",
    reasons: ["external"],
    matches: "network requests with a method other than GET/HEAD",
    source: S5_EXTERNAL,
    match: (action) => action.network?.method !== undefined && !READ_METHODS.has(action.network.method),
    fixtures: {
      positive: [net("registry.npmjs.org", 443, "PUT")],
      negative: [net("registry.npmjs.org", 443, "GET"), net("registry.npmjs.org")],
    },
  },
  {
    id: "external.host-outside-mandate",
    effect: "classify",
    reasons: ["external"],
    matches:
      "a network destination neither listed in the mandate nor covered by an owner grant for that host, port, protocol and the same method (round 3 F8)",
    source: `${S5_EXTERNAL}; overview §2.5.1 (network grants per destination)`,
    match: (action, ctx) => action.kind === "network" && !destinationCovered(action, ctx),
    fixtures: { positive: [net("api.example.com")], negative: [net("registry.npmjs.org"), exec("ls")] },
  },
  {
    id: "external.send-or-merge",
    effect: "classify",
    reasons: ["external"],
    matches: "actions of kind send / merge / git_push, and mail senders (`mail`, `sendmail`, `msmtp`, …)",
    source: S5_EXTERNAL,
    match: (action) => ["send", "merge", "git_push"].includes(action.kind) || SENDERS.has(program(action) ?? ""),
    fixtures: {
      positive: [kind("send"), kind("merge"), exec("sendmail owner@example.com")],
      negative: [exec("ls"), kind("write")],
    },
  },
];

export const IRREVERSIBLE_RULES: readonly Rule[] = [
  {
    id: "irreversible.force-push",
    effect: "classify",
    reasons: ["irreversible"],
    matches: "`git push` with --force, -f, --force-with-lease, --force-if-includes, --mirror or a `+refspec`",
    source: S5_IRREVERSIBLE,
    match: (action) => {
      const args = push(action);
      return (
        args !== undefined &&
        (hasFlag(args, "f", ...FORCE_FLAGS) || positionals(args).some((ref) => ref.startsWith("+")))
      );
    },
    fixtures: {
      positive: [
        exec("git push --force-with-lease origin change/x"),
        exec("git push origin +change/x"),
        exec("git push -f"),
      ],
      negative: [exec("git push origin change/x"), exec("git fetch --force")],
    },
  },
  {
    id: "irreversible.remote-delete",
    effect: "classify",
    reasons: ["irreversible"],
    matches:
      "remote branch or tag deletion (`git push --delete`, `git push origin :ref`), `gh release delete`, `gh repo delete`",
    source: S5_IRREVERSIBLE,
    match: (action) => {
      const args = push(action);
      if (args !== undefined)
        return hasFlag(args, "d", "--delete") || positionals(args).some((ref) => ref.startsWith(":"));
      const gh = ghCommand(action);
      return gh !== undefined && (gh.group === "release" || gh.group === "repo") && gh.sub === "delete";
    },
    fixtures: {
      positive: [exec("git push origin --delete x"), exec("git push origin :x"), exec("gh release delete v1")],
      negative: [exec("git push origin x")],
    },
  },
  {
    id: "irreversible.git-discard",
    effect: "classify",
    reasons: ["irreversible"],
    matches:
      "`git reset --hard|--merge|--keep`, `git clean -f`, `git checkout -- <paths>` / `.` / -f, `git restore` of the worktree, `git stash drop|clear`, `git branch -D`, `git reflog expire|delete`, `git update-ref -d`",
    source: S5_IRREVERSIBLE,
    match: gitDiscard,
    fixtures: {
      positive: [
        exec("git reset --hard"),
        exec("git clean -fdx"),
        exec("git checkout -- ."),
        exec("git restore src/a.ts"),
        exec("git stash drop"),
        exec("git branch -D x"),
      ],
      negative: [
        exec("git reset --soft HEAD~1"),
        exec("git clean -n"),
        exec("git checkout -b x"),
        exec("git restore --staged src/a.ts"),
        exec("git stash list"),
      ],
    },
  },
  {
    id: "irreversible.delete-outside-write-paths",
    effect: "classify",
    reasons: ["irreversible"],
    matches:
      "deleting a path outside the mandate's write paths (file-change deletes and `rm`, `rmdir`, `unlink`, `shred`, `trash`)",
    source: S5_IRREVERSIBLE,
    match: (action, ctx) =>
      (action.kind === "delete" || DELETERS.has(program(action) ?? "")) &&
      action.paths.some((path) => !covered(path, ctx.scope.writePaths)),
    fixtures: {
      positive: [file("delete", "/etc/hosts"), exec("rm -rf /tmp/other"), file("delete", "/wt/a", "/elsewhere/b")],
      negative: [file("delete", "/wt/src/a.ts"), exec("rm src/a.ts"), file("write", "/etc/hosts")],
    },
  },
];
