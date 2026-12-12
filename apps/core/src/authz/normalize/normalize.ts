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
import { contentDigest } from "./digest.ts";
import { unvettedEnv } from "./env.ts";
import { bothPaths, canonical, type FsPort, type NormalizeContext } from "./fs.ts";
import { commandRequest } from "./method.ts";
import { tokenize } from "./tokenize.ts";
import { readOnly, recursiveRead, resolveProgram } from "./vetted.ts";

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

/**
 * A program the agent controls: a path, or a bare name resolved through the effective PATH (round 5
 * F7: a worktree `ls` on PATH), that lands inside the worktree or the lane's TMPDIR.
 */
function agentProgram(argv0: string, cwd: string, ctx: NormalizeContext): boolean {
  const resolved = resolveProgram(argv0, cwd, ctx);
  // Round 6 N1: where it was found counts as well as what it is (a worktree link to /bin/sh).
  const paths =
    resolved !== undefined
      ? [resolved.found, resolved.real]
      : argv0.includes("/")
        ? [canonical(argv0, cwd, ctx.fs)]
        : [];
  const tmp = ctx.env["TMPDIR"];
  return paths.some((path) => inside(path, ctx.worktree) || (tmp !== undefined && tmp !== "" && inside(path, tmp)));
}

/**
 * `[sh|bash|…, -c|-lc, script]` with a simple script is that script's argv — only when the shell
 * resolves (through PATH for a bare name) to a system directory (review #1: `./bash -lc …` runs the
 * worktree's `bash`, so it stays; round 5 F7: so does a worktree `bash` found through PATH).
 */
function unwrapShell(argv: readonly string[], cwd: string, ctx: NormalizeContext): readonly string[] {
  const [shell, flag, script] = argv;
  if (argv.length !== 3 || shell === undefined || script === undefined) return argv;
  // Round 6 N2: only a plain `-c`. A login (`-l`, `-lc`, `--login`), interactive or rcfile shell runs
  // startup files first, so it stays an interpreter.
  if (!SHELLS.some((name) => name === programName(shell)) || flag !== "-c") return argv;
  const real = resolveProgram(shell, cwd, ctx)?.real;
  const system =
    real !== undefined && SYSTEM_BIN.has(real.slice(0, real.lastIndexOf("/"))) && !agentProgram(shell, cwd, ctx);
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
  // A program the agent controls runs code it chose whatever its name (review #1: `./bash`; round 5
  // F7: found through PATH); it has no digest (owner decision 2026-12-11: only `<runner> <file>`).
  const target = agentProgram(argv0, cwd, ctx)
    ? { type: "unresolvable" as const, why: "a program inside the worktree" }
    : interpreterTarget(argv);
  const interpreter = target !== undefined;
  // The runner of a bound `<runner> <file>` must resolve through PATH; its real path is in the digest.
  const runner = target?.type === "file" ? resolveProgram(argv0, cwd, ctx)?.real : undefined;
  const digest =
    target === undefined || (target.type === "file" && runner === undefined)
      ? null
      : contentDigest(target, cwd, ctx, runner);
  return {
    kind: "exec",
    argv,
    cwd,
    paths: operandPaths(argv, cwd, ctx.fs),
    interpreter,
    contentDigest: digest,
    readOnly: !interpreter && readOnly(argv, cwd, ctx),
    recursiveRead: !interpreter && recursiveRead(argv, cwd, ctx),
    unvettedEnv: unvettedEnv(ctx),
  };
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
            unvettedEnv: unvettedEnv(ctx),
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
