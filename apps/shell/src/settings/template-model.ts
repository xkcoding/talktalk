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

export function parseArgvLines(text: string): string[][] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => line.split(/\s+/));
}

export function formatArgvLines(list: readonly (readonly string[])[]): string {
  return list.map((argv) => argv.join(" ")).join("\n");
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
