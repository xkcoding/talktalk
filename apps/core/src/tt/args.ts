// `tt` command line (overview §4.2): the lane's write-back CLI. Pure parsing into a protocol call;
// the transport is in main.ts.
//   tt report progress|blocked|ready --summary <text>
//   tt ask <question> [--option <id>[=<label>]]... [--timeout <seconds>]
//   tt artifact add <path relative to the worktree root> [--kind log|screenshot|report|other]
export type TtCommand =
  | {
      readonly op: "report";
      readonly args: { readonly kind: "progress" | "blocked" | "ready"; readonly summary: string };
    }
  | {
      readonly op: "ask";
      readonly args: {
        readonly question: string;
        readonly options?: readonly { readonly id: string; readonly label: string }[];
        readonly timeoutMs: number;
      };
    }
  | {
      readonly op: "artifact.add";
      readonly args: { readonly path: string; readonly kind?: "log" | "screenshot" | "report" | "other" };
    };

export const USAGE = [
  "usage: tt report progress|blocked|ready --summary <text>",
  "       tt ask <question> [--option <id>[=<label>]]... [--timeout <seconds>]",
  "       tt artifact add <path> [--kind log|screenshot|report|other]",
].join("\n");

/** Default and maximum wait of `tt ask` (the protocol allows up to one day). */
export const ASK_DEFAULT_MS = 600_000;
const ASK_MAX_MS = 86_400_000;

const REPORT_KINDS = ["progress", "blocked", "ready"] as const;
const ARTIFACT_KINDS = ["log", "screenshot", "report", "other"] as const;
const isOneOf = <T extends string>(values: readonly T[], value: string | undefined): value is T =>
  values.some((entry) => entry === value);

/** Flags with a value, in order; `undefined` on a flag without its value or an unknown flag. */
function flags(
  rest: readonly string[],
  known: readonly string[],
): { positional: string[]; values: [string, string][] } | undefined {
  const positional: string[] = [];
  const values: [string, string][] = [];
  for (let index = 0; index < rest.length; index += 1) {
    const word = rest[index] ?? "";
    if (!word.startsWith("--")) {
      positional.push(word);
      continue;
    }
    const value = rest[index + 1];
    if (!known.includes(word) || value === undefined) return undefined;
    values.push([word, value]);
    index += 1;
  }
  return { positional, values };
}

export function parseTtArgs(argv: readonly string[]): TtCommand | { readonly error: string } {
  const [command, ...rest] = argv;
  if (command === "report") {
    const parsed = flags(rest.slice(1), ["--summary"]);
    const kind = rest[0];
    const summary = parsed?.values.find(([flag]) => flag === "--summary")?.[1];
    if (!isOneOf(REPORT_KINDS, kind) || summary === undefined || summary === "" || parsed?.positional.length !== 0)
      return { error: "report needs a kind (progress, blocked, ready) and --summary <text>" };
    return { op: "report", args: { kind, summary } };
  }
  if (command === "ask") {
    const parsed = flags(rest, ["--option", "--timeout"]);
    const question = parsed?.positional.join(" ") ?? "";
    if (parsed === undefined || question === "") return { error: "ask needs a question" };
    const options = parsed.values
      .filter(([flag]) => flag === "--option")
      .map(([, value]) => {
        const at = value.indexOf("=");
        return at === -1 ? { id: value, label: value } : { id: value.slice(0, at), label: value.slice(at + 1) };
      });
    const timeout = parsed.values.find(([flag]) => flag === "--timeout")?.[1];
    const timeoutMs = timeout === undefined ? ASK_DEFAULT_MS : Number(timeout) * 1000;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > ASK_MAX_MS)
      return { error: "--timeout takes whole seconds, at most one day" };
    return { op: "ask", args: { question, ...(options.length === 0 ? {} : { options }), timeoutMs } };
  }
  if (command === "artifact" && rest[0] === "add") {
    const parsed = flags(rest.slice(1), ["--kind"]);
    const file = parsed?.positional[0];
    const kind = parsed?.values.find(([flag]) => flag === "--kind")?.[1];
    if (parsed === undefined || file === undefined || parsed.positional.length !== 1)
      return { error: "artifact add needs one path" };
    if (kind !== undefined && !isOneOf(ARTIFACT_KINDS, kind))
      return { error: "--kind is log, screenshot, report or other" };
    return { op: "artifact.add", args: { path: file, ...(kind === undefined ? {} : { kind }) } };
  }
  return { error: "unknown command" };
}
