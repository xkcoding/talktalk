// Agent request → normalized action (spec "Action normalization"; design.md D3). Argv-first: an argv
// is taken as is; a command string goes through the POSIX-subset tokenizer; a compound string becomes
// `sh -c <string>`. Paths are canonical. Anything that cannot be parsed or resolved is a classification
// error, which the pipeline sends to the owner (INV-AUTHZ-004). Adapter input is untrusted: it is
// decoded here, and an unknown request type is an error, never a guess.
import { s, type Infer } from "@talktalk/protocol";

import type { Action, ActionKind } from "../action.ts";
import { inside } from "../paths.ts";
import { pathCandidates } from "../rules/argv.ts";
import { interpreterTarget, programName, SHELLS, SYSTEM_BIN } from "../rules/interpreters.ts";
import { parseVetted } from "../rules/readonly.ts";
import { contentDigest } from "./digest.ts";
import { bothPaths, canonical, type FsPort, type NormalizeContext } from "./fs.ts";
import { commandRequest } from "./method.ts";
import { tokenize } from "./tokenize.ts";

const text = (max: number) => s.string({ min: 1, max });
const destination = { host: text(255), port: s.int({ min: 1, max: 65_535 }), protocol: text(32) };

const AgentRequestSchema = s.union("type", [
  s.object({
    type: s.literal("command"),
    command: s.oneOf([text(65_536), s.array(s.string({ max: 65_536 }), { min: 1, max: 1024 })]),
    cwd: text(4096),
    networkApprovalContext: s.optional(s.object(destination)),
  }),
  s.object({
    type: s.literal("file_change"),
    cwd: text(4096),
    changes: s.array(
      s.object({
        path: text(4096),
        kind: s.enum(["add", "update", "delete", "move"]),
        movePath: s.optional(text(4096)),
      }),
      { min: 1, max: 1024 },
    ),
  }),
  s.object({ type: s.literal("network"), cwd: text(4096), ...destination, method: s.optional(text(16)) }),
  s.object({
    type: s.literal("permissions"),
    cwd: text(4096),
    paths: s.optional(s.array(text(4096), { max: 256 })),
  }),
  s.object({
    type: s.literal("exec_policy_amendment"),
    cwd: text(4096),
    command: s.array(s.string({ max: 4096 }), { min: 1, max: 256 }),
  }),
]);
export type AgentRequest = Infer<typeof AgentRequestSchema>;

export type NormalizeErrorCode =
  | "unknown_request"
  | "unterminated_quote"
  | "command_substitution"
  | "empty_command"
  | "resolution_failed";

export interface NormalizeError {
  readonly code: NormalizeErrorCode;
  readonly detail: string;
}

export type Normalized =
  | { readonly ok: true; readonly action: Action }
  | { readonly ok: false; readonly error: NormalizeError };

const fail = (code: NormalizeErrorCode, detail: string): Normalized => ({ ok: false, error: { code, detail } });

/** A program named by path that resolves inside the worktree: the agent chose its code. */
function worktreeProgram(argv0: string, cwd: string, ctx: NormalizeContext): boolean {
  return argv0.includes("/") && inside(canonical(argv0, cwd, ctx.fs), ctx.worktree);
}

/**
 * `[sh|bash|…, -c|-lc, script]` with a simple script is that script's argv — only when the shell is a
 * bare name or a system path (review #1: `./bash -lc …` runs the worktree's `bash`, so it stays).
 */
function unwrapShell(argv: readonly string[], cwd: string, ctx: NormalizeContext): readonly string[] {
  const [shell, flag, script] = argv;
  if (argv.length !== 3 || shell === undefined || script === undefined) return argv;
  if (!SHELLS.some((name) => name === programName(shell)) || (flag !== "-c" && flag !== "-lc")) return argv;
  const system =
    !shell.includes("/") ||
    (SYSTEM_BIN.has(shell.slice(0, shell.lastIndexOf("/"))) && !worktreeProgram(shell, cwd, ctx));
  if (!system) return argv;
  const inner = tokenize(script);
  return inner.ok ? inner.argv : argv;
}

function commandArgv(
  command: string | readonly string[],
  cwd: string,
  ctx: NormalizeContext,
): { argv: readonly string[] } | Normalized {
  if (typeof command !== "string") return { argv: unwrapShell(command, cwd, ctx) };
  const tokens = tokenize(command);
  if (tokens.ok) return { argv: tokens.argv };
  switch (tokens.reason) {
    case "compound":
      return { argv: ["sh", "-c", command] };
    case "empty":
      return fail("empty_command", "the command is empty");
    default:
      return fail(tokens.reason, `the command contains a construct the parser does not support (${tokens.reason})`);
  }
}

/** Everything in a command that may name a path, option-attached values included, resolved against cwd. */
function operandPaths(argv: readonly string[], cwd: string, fs: FsPort): string[] {
  return [...new Set(pathCandidates(argv).flatMap((arg) => bothPaths(arg, cwd, fs)))];
}

function execAction(argv: readonly string[], cwd: string, ctx: NormalizeContext): Action {
  const argv0 = argv[0] ?? "";
  // A worktree program runs code the agent chose whatever its name (review #1: `./bash`); it has no
  // digest (owner decision 2026-12-11: only `<runner> <file>` is bound).
  const target = worktreeProgram(argv0, cwd, ctx)
    ? { type: "unresolvable" as const, why: "a program inside the worktree" }
    : interpreterTarget(argv);
  const interpreter = target !== undefined;
  return {
    kind: "exec",
    argv,
    cwd,
    paths: operandPaths(argv, cwd, ctx.fs),
    interpreter,
    contentDigest: target !== undefined ? contentDigest(target, cwd, ctx) : null,
    readOnly: !interpreter && readOnly(argv, cwd, ctx),
    recursiveRead: !interpreter && recursiveRead(argv, cwd, ctx),
  };
}

/**
 * Programs that never read file contents below a directory: they read only names and metadata there
 * (ls, find, du, tree, …) or do not descend at all (cat, head, wc, … on a directory just fail).
 */
const NEVER_DESCEND = new Set(
  "ls pwd stat du df find tree realpath basename dirname mkdir rmdir touch test file wc cat head tail".split(" "),
);
/** Programs that search recursively when given no path (ripgrep, the silver searcher, ack, ugrep). */
const RECURSIVE_BY_DEFAULT = new Set(["rg", "ag", "ack", "ug"]);

/**
 * May read file contents below a directory (follow-up to round 3; the simpler fail-closed choice: no
 * walk of the tree). A recursive flag (`-r`, `-R` in any short cluster, `--recursive`, `-d recurse`,
 * `--directories=recurse`), any operand that is a directory, or a program that recurses by default.
 * Over-inclusive on purpose (`sort -rn` counts): it only removes Allow for task and exact-argv allow.
 */
function recursiveRead(argv: readonly string[], cwd: string, ctx: NormalizeContext): boolean {
  const name = programName(argv[0] ?? "");
  if (NEVER_DESCEND.has(name)) return false;
  // A vetted program's grammar knows its recursion: only descending into a directory operand counts.
  const parsed = parseVetted(argv);
  if (parsed !== undefined) {
    return (
      parsed.spec.descends && parsed.operands.some((operand) => notRegularFile(canonical(operand, cwd, ctx.fs), ctx))
    );
  }
  if (RECURSIVE_BY_DEFAULT.has(name)) return true;
  const args = argv.slice(1);
  const flag = args.some(
    (arg, i) =>
      arg === "--recursive" ||
      arg.startsWith("--directories=rec") ||
      (arg === "-d" && args[i + 1] === "recurse") ||
      (/^-[A-Za-z]+$/.test(arg) && /[rR]/.test(arg)),
  );
  return flag || pathCandidates(argv).some((operand) => notRegularFile(canonical(operand, cwd, ctx.fs), ctx));
}

/** Exists but is not a regular file (a directory, a device): a program that descends would read below it. */
const notRegularFile = (path: string, ctx: NormalizeContext): boolean =>
  ctx.fs.realpath(path) !== undefined && ctx.fs.readFile(path) === undefined;

/**
 * A read-only invocation (rules/readonly.ts): every option in its program's grammar, none naming a
 * file (round 3 F1), and no directory operand for a program that descends (round 2 N3).
 */
function readOnly(argv: readonly string[], cwd: string, ctx: NormalizeContext): boolean {
  const parsed = parseVetted(argv);
  if (parsed === undefined || parsed.namesFile) return false;
  return (
    !parsed.spec.descends || !parsed.operands.some((operand) => notRegularFile(canonical(operand, cwd, ctx.fs), ctx))
  );
}

const SEVERITY: readonly ActionKind[] = ["delete", "move", "create", "write"];
const CHANGE_KINDS = { add: "create", update: "write", delete: "delete", move: "move" } as const;

function build(request: AgentRequest, ctx: NormalizeContext): Normalized {
  if (!request.cwd.startsWith("/")) return fail("resolution_failed", "cwd must be absolute");
  const cwd = canonical(request.cwd, "/", ctx.fs);
  const base = { cwd, argv: [], paths: [], interpreter: false, contentDigest: null } as const;
  switch (request.type) {
    case "command": {
      const parsed = commandArgv(request.command, cwd, ctx);
      if (request.networkApprovalContext !== undefined) {
        // Round 2 N2, round 3 F6/F7: the method comes from the command or stays unknown (owner, never
        // grantable), and the command's argv and the files it sends stay on the action for classification.
        const { host, port, protocol } = request.networkApprovalContext;
        const network = { host: host.toLowerCase(), port, protocol };
        if ("ok" in parsed) return { ok: true, action: { ...base, kind: "network", network } };
        const { method, files } = commandRequest(parsed.argv);
        const paths = [
          ...new Set([...operandPaths(parsed.argv, cwd, ctx.fs), ...files.flatMap((f) => bothPaths(f, cwd, ctx.fs))]),
        ];
        return {
          ok: true,
          action: {
            ...base,
            kind: "network",
            argv: parsed.argv,
            paths,
            network: method === undefined ? network : { ...network, method },
          },
        };
      }
      if ("ok" in parsed) return parsed;
      return { ok: true, action: execAction(parsed.argv, cwd, ctx) };
    }
    case "file_change": {
      const kinds = new Set<ActionKind>(request.changes.map((change) => CHANGE_KINDS[change.kind]));
      const kind = SEVERITY.find((candidate) => kinds.has(candidate)) ?? "write";
      const raw = request.changes.flatMap((change) =>
        change.movePath === undefined ? [change.path] : [change.path, change.movePath],
      );
      // Order kept, nothing merged: a move is the ordered (source, destination) pair (review #10).
      const paths = raw.flatMap((path) => bothPaths(path, cwd, ctx.fs));
      // Round 2 N8: each change keeps its own kind and move boundary for exact grant matching.
      const changes = request.changes.map((change) => {
        const path = canonical(change.path, cwd, ctx.fs);
        const kindOf = CHANGE_KINDS[change.kind];
        return change.movePath === undefined
          ? { kind: kindOf, path }
          : { kind: kindOf, path, movePath: canonical(change.movePath, cwd, ctx.fs) };
      });
      return { ok: true, action: { ...base, kind, paths, changes } };
    }
    case "network": {
      const network = { host: request.host.toLowerCase(), port: request.port, protocol: request.protocol };
      return {
        ok: true,
        action: {
          ...base,
          kind: "network",
          network: request.method === undefined ? network : { ...network, method: request.method.toUpperCase() },
        },
      };
    }
    case "permissions":
      return {
        ok: true,
        action: {
          ...base,
          kind: "sandbox_widen",
          paths: (request.paths ?? []).flatMap((path) => bothPaths(path, cwd, ctx.fs)),
        },
      };
    case "exec_policy_amendment":
      break;
  }
  return { ok: true, action: { ...base, kind: "trust_config", argv: request.command } };
}

/** Normalize one agent request; never throws. */
export function normalize(request: unknown, ctx: NormalizeContext): Normalized {
  const decoded = AgentRequestSchema.decode(request);
  if (!decoded.ok) return fail("unknown_request", `${decoded.path || "request"}: ${decoded.reason}`);
  try {
    return build(decoded.value, ctx);
  } catch (error) {
    return fail("resolution_failed", error instanceof Error ? error.message : "path resolution failed");
  }
}
