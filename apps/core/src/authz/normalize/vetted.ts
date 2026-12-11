// Whether an exec action is a vetted read-only invocation, and whether it may read file contents below
// a directory (rules/readonly.ts; cross-review rounds 2–5; owner decision 2026-12-11). Only file types
// are inspected (lstat / stat): no file content is read here (round 5 F1).
import { pathCandidates } from "../rules/argv.ts";
import { programName } from "../rules/interpreters.ts";
import { parseVetted } from "../rules/readonly.ts";
import { canonical, lexical, type NormalizeContext } from "./fs.ts";

/** Exists and is not a regular file once resolved (a directory, a device, a FIFO). */
const notRegularFile = (operand: string, cwd: string, ctx: NormalizeContext): boolean => {
  const type = ctx.fs.stat(canonical(operand, cwd, ctx.fs));
  return type !== undefined && type !== "file";
};

/**
 * A file a vetted reader may read (round 5 F4): named on the command line (never `-`, stdin), and the
 * path itself a regular file — not a symlink (its target could change), FIFO, device, socket or dir.
 * Checked again on every request, so a grant stops matching once the path is replaced.
 */
const regularOperand = (operand: string, cwd: string, ctx: NormalizeContext): boolean =>
  operand !== "-" && ctx.fs.lstat(lexical(operand, cwd)) === "file";

/**
 * A read-only invocation: every option in its program's grammar, none naming a file (round 3 F1); a
 * reader's input is one or more regular files on the command line (round 5 F4); and no directory
 * operand for a program that descends (round 2 N3).
 */
export function readOnly(argv: readonly string[], cwd: string, ctx: NormalizeContext): boolean {
  const parsed = parseVetted(argv);
  if (parsed === undefined || parsed.namesFile) return false;
  const { spec, files } = parsed;
  if (spec.input === "files") {
    if (files.length === 0 || (spec.exactOperands !== undefined && files.length !== spec.exactOperands)) return false;
    if (!files.every((file) => regularOperand(file, cwd, ctx))) return false;
  }
  return !spec.descends || !parsed.operands.some((operand) => notRegularFile(operand, cwd, ctx));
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
 * Over-inclusive on purpose: it only removes Allow for task and exact-argv allow.
 */
export function recursiveRead(argv: readonly string[], cwd: string, ctx: NormalizeContext): boolean {
  const name = programName(argv[0] ?? "");
  if (NEVER_DESCEND.has(name)) return false;
  // A vetted program's grammar knows its recursion: only descending into a directory operand counts.
  const parsed = parseVetted(argv);
  if (parsed !== undefined) return parsed.spec.descends && parsed.operands.some((op) => notRegularFile(op, cwd, ctx));
  if (RECURSIVE_BY_DEFAULT.has(name)) return true;
  const args = argv.slice(1);
  const flag = args.some(
    (arg, i) =>
      arg === "--recursive" ||
      arg.startsWith("--directories=rec") ||
      (arg === "-d" && args[i + 1] === "recurse") ||
      (/^-[A-Za-z]+$/.test(arg) && /[rR]/.test(arg)),
  );
  return flag || pathCandidates(argv).some((operand) => notRegularFile(operand, cwd, ctx));
}
