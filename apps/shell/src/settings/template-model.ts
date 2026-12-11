import type { CommandArgs, CredentialId, Infer, ProtocolError, RepoRow, TemplateRow } from "@talktalk/protocol";

import type { CommandClient, CommandOutcome } from "../transport/command-client.ts";

export type RepoProjectionRow = Infer<typeof RepoRow>;
export type TemplateProjectionRow = Infer<typeof TemplateRow>;

export const TEMPLATES_EMPTY_POEM = "工欲善其事，必先利其器。";
export const TEMPLATES_EMPTY_SOURCE = "《论语·卫灵公》";
export const MAX_FIX_ROUNDS = 2;

export const ALWAYS_OWNER_EFFECTS = [
  { id: "push", label: "推送分支（push）" },
  { id: "merge", label: "合入拉取请求（merge）" },
  { id: "send", label: "对外发送消息（send）" },
] as const;

export interface ClampedFixRounds {
  readonly value: number;
  readonly clamped: boolean;
  readonly reason: string | null;
}

export function clampFixRounds(requested: number): ClampedFixRounds {
  if (!Number.isFinite(requested)) {
    return { value: 0, clamped: true, reason: "自动修复上限必须为 0 至 2 的整数。" };
  }
  const int = Math.trunc(requested);
  if (int < 0) {
    return { value: 0, clamped: true, reason: "自动修复上限不能小于 0。" };
  }
  if (int > MAX_FIX_ROUNDS) {
    return {
      value: MAX_FIX_ROUNDS,
      clamped: true,
      reason: "自动修复上限最多为 2 轮，超过部分不会自动执行，核心同样拒绝高于 2 的配置。",
    };
  }
  return { value: int, clamped: false, reason: null };
}

export function formatTemplateValidationError(error: ProtocolError): string {
  const details =
    error.details !== undefined &&
    error.details !== null &&
    typeof error.details === "object" &&
    !Array.isArray(error.details)
      ? error.details
      : null;
  const field = details?.["field"];
  if (typeof field === "string" && field.includes("prefixAllowlist")) {
    return `核心拒绝保存（${field}）：${error.message}（解释器命令不能加入前缀白名单）。`;
  }
  if (typeof field === "string" && field.length > 0) {
    return `核心拒绝保存（${field}）：${error.message}`;
  }
  return `核心拒绝保存：${error.message}`;
}

// One rule per line. A plain word is written as is; any other argument (whitespace, quotes,
// backslashes, empty) as a JSON string literal, so argument boundaries round-trip exactly.
const PLAIN_ARG = /^[^\s"\\]+$/;

function formatArg(arg: string): string {
  return PLAIN_ARG.test(arg) ? arg : JSON.stringify(arg);
}

/** Read one JSON string literal starting at `start` (a `"`); returns the value and the index after it. */
function readQuoted(line: string, start: number): { readonly value: string; readonly end: number } {
  let i = start + 1;
  while (i < line.length && line[i] !== '"') i += line[i] === "\\" ? 2 : 1;
  const literal = line.slice(start, Math.min(i + 1, line.length));
  try {
    const value: unknown = JSON.parse(literal);
    if (typeof value === "string") return { value, end: i + 1 };
  } catch {
    // An unterminated or invalid literal is kept as typed.
  }
  return { value: literal, end: i + 1 };
}

function parseArgvLine(line: string): string[] {
  const args: string[] = [];
  let i = 0;
  while (i < line.length) {
    if (/\s/.test(line[i] ?? "")) {
      i += 1;
      continue;
    }
    if (line[i] === '"') {
      const { value, end } = readQuoted(line, i);
      args.push(value);
      i = end;
      continue;
    }
    let j = i;
    while (j < line.length && !/\s/.test(line[j] ?? "")) j += 1;
    args.push(line.slice(i, j));
    i = j;
  }
  return args;
}

export function parseArgvLines(text: string): string[][] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map(parseArgvLine);
}

export function formatArgvLines(list: readonly (readonly string[])[]): string {
  return list.map((argv) => argv.map(formatArg).join(" ")).join("\n");
}

export function parsePlainLines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export interface CredentialOption {
  readonly id: CredentialId;
  readonly label: string;
}

export async function submitTemplateSave(
  client: Pick<CommandClient, "issue">,
  args: CommandArgs<"template.save">,
): Promise<CommandOutcome> {
  return await client.issue("template.save", args);
}

export async function submitRepoConfirmChecks(
  client: Pick<CommandClient, "issue">,
  args: CommandArgs<"repo.confirmChecks">,
): Promise<CommandOutcome> {
  return await client.issue("repo.confirmChecks", args);
}
