// Pure text classifiers. Every rule here is defined in scripts/baseline/DEFINITIONS.md; change both together.

// ---------- Lane messages (Codex CLI history.jsonl rows sent into a dispatched lane) ----------

export type LaneMessageKind =
  | "dispatch"
  | "resume"
  | "verificationFailed"
  | "coordinatorNote"
  | "laneQuestionAnswer"
  | "handwritten";

/** Prefixes the dispatch coordinator uses for notes it sends into a lane (original 2026-12-09 rule set). */
const COORDINATOR_PREFIXES = [
  "Coordinator",
  "[coordinator]",
  "Continue applying",
  "调度方",
  "用户决定（协调者",
  "用户已授权",
  "追加用户授权",
  "用户对 5.4",
  "Constraints for this machine",
];

export function classifyLaneMessage(text: string): LaneMessageKind {
  const t = text.trim();
  if (t.startsWith("/goal Apply")) return "dispatch";
  if (t.startsWith("/goal resume")) return "resume";
  if (t.startsWith("Verification failed")) return "verificationFailed";
  if (COORDINATOR_PREFIXES.some((prefix) => t.startsWith(prefix))) return "coordinatorNote";
  if (t.startsWith(">")) return "laneQuestionAnswer";
  return "handwritten";
}

/** `Apply the OpenSpec change <name>` → name (dispatch prompts of codex, omp, pi, agy lanes). */
export function laneChangeName(text: string): string | undefined {
  return /Apply (?:the )?OpenSpec change ([\w.-]+)/i.exec(text)?.[1];
}

/** A `>` row is the lane's quoted question followed by the answer typed back: the last paragraph is the answer. */
export function splitQuestionAnswer(text: string): { question: string; answer: string } {
  const parts = text.trim().split(/\n\s*\n/);
  if (parts.length < 2) return { question: text.trim(), answer: "" };
  return { question: parts.slice(0, -1).join("\n\n"), answer: parts.at(-1)?.trim() ?? "" };
}

// ---------- Authorizations ----------

const ASKS_PERMISSION = /是否(允许|授权|接受|同意|可以)|允许.{0,30}[吗？?]|例外|permission|may I|allow/i;
const GRANTS = /授权|允许|批准|同意|可以|接受|approve|allow|go ahead/i;
const DENIES = /不允许|不授权|拒绝|不行|不要|不可以|不接受|deny|don't|do not/i;
const ONE_SHOT = /仅|只|一次|单次|唯一|本次|这次|1 条|逐项|once|only|this time|single/i;

export type AuthorizationSource = "laneQuestion" | "coordinatorNote";

/**
 * An authorization is a permission granted to a lane for an action outside its standing rules.
 * `>` rows: the lane asked for permission and the answer grants it. Coordinator notes: the note
 * relays a grant (授权/允许). Verification-failure messages never count, even when they quote the word.
 */
export function authorizationOf(text: string): { source: AuthorizationSource; oneShot: boolean } | undefined {
  const kind = classifyLaneMessage(text);
  if (kind === "laneQuestionAnswer") {
    const { question, answer } = splitQuestionAnswer(text);
    if (!ASKS_PERMISSION.test(question) || answer === "" || !GRANTS.test(answer) || DENIES.test(answer))
      return undefined;
    return { source: "laneQuestion", oneShot: ONE_SHOT.test(answer) || ONE_SHOT.test(question) };
  }
  if (kind === "coordinatorNote" && /授权|允许|authori[sz]|allow/i.test(text)) {
    return { source: "coordinatorNote", oneShot: ONE_SHOT.test(text) };
  }
  return undefined;
}

/** Original 2026-12-09 count: any in-window history row containing the word 授权. */
export const mentionsAuthorization = (text: string): boolean => text.includes("授权");

/** Action class of a lane question / authorization, for "asked more than once". First match wins. */
const ACTION_CLASSES: readonly (readonly [string, RegExp])[] = [
  ["keychain-or-credentials", /keychain|凭证|token|令牌|credential|密钥/i],
  ["real-network-or-live-service", /真实(网络|接口|联网|环境|验收|收|发)|联网|registry|网络请求|live|线上|sit\b/i],
  ["send-message", /发送|发消息|send/i],
  ["outside-workdir", /目录外|外部.{0,6}目录|outside|工作区外|另一个 checkout|external/i],
  ["ui-or-manual-check", /截图|点击|浏览器|手动|人工|screenshot|click|browser/i],
  ["scope-or-design-gap", /缺口|不一致|冲突|歧义|偏差|不符|gap|conflict|mismatch|ambigu/i],
];

export function actionClass(text: string): string {
  return ACTION_CLASSES.find(([, pattern]) => pattern.test(text))?.[0] ?? "other";
}

// ---------- OpenSpec tasks ----------

export const isTaskLine = (line: string): boolean => /^\s*- \[[ xX]\]/.test(line);
export const isCheckedTask = (line: string): boolean => /^\s*- \[[xX]\]/.test(line);

/** Original 2026-12-09 regexes: a backticked command naming a runnable tool; a verification phrase. */
const EXECUTABLE =
  /`[^`]*\b(npm|pnpm|yarn|npx|mvn|gradle|pytest|python3?|uv run|go test|cargo|make|bash|curl|node|openspec|git diff|jq|tsc|vitest|playwright|docker|mysql|ruff|bun)\b[^`]*`/;
const PROSE_VERIFICATION = /验证[：:]|单测|测试通过|Verify|校验|确认/;

export type TaskVerification = "executable" | "prose" | "none";

export function classifyTask(line: string): TaskVerification {
  if (EXECUTABLE.test(line)) return "executable";
  return PROSE_VERIFICATION.test(line) ? "prose" : "none";
}

// ---------- Owner messages in Claude Code ----------

/** `/dispatch:<agent> status` (the command text after slash-command normalisation). */
export function statusPollAgent(text: string): string | undefined {
  return /^\/dispatch:(\w+) status\b/.exec(text.trim())?.[1];
}

/** A short owner-typed question about progress (manual poll in free text). */
const PROGRESS_ASK =
  /进度|进展|怎么样了|到哪了|跑完了吗|好了吗|完成了吗|做完了吗|还在跑|卡住了|现在呢|状态如何|什么状态|看下状态|看看状态|how('| i)s it going|any progress|status\?/i;
export const isProgressAsk = (text: string): boolean => text.length <= 80 && PROGRESS_ASK.test(text);

/** Owner asks to clean up lanes: a removal verb and a lane/worktree/herdr object in the same message. */
export const isCleanupAsk = (text: string): boolean =>
  /清理|删除|移除|删掉|remove|clean ?up/i.test(text) && /worktree|herdr|lane/i.test(text);

/** Owner approves a merge in chat ("review 下，没问题就合并"). */
export const isMergeApproval = (text: string): boolean => /合并|合入|\bmerge\b/i.test(text) && text.length <= 200;

/** Normalised owner text for "asked more than once": no whitespace/punctuation, lower case. */
export function normalizeAsk(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, "")
    .slice(0, 120);
}

// ---------- Credentials (counts only; values are never returned) ----------

const CREDENTIAL_PATTERNS: readonly RegExp[] = [
  /authorization["']?\s*[:=]\s*["']?(bearer|basic|token)\s+[\w.~+/=-]{8,}/i,
  /\b(cookie|set-cookie)["']?\s*:\s*[^\n]*=[^\s;]{8,}/i,
  /(?:^|\s)(-b|--cookie)\s+["'][^"'\n]*=[^"'\s;]{8,}/,
  /\b(api[_-]?key|access[_-]?token|refresh[_-]?token|secret[_-]?key|client[_-]?secret|password|x-api-key|x-auth-token)["']?\s*[:=]\s*["']?[\w.~+/=-]{8,}/i,
  /\bsk-[\w-]{16,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/,
  /\beyJ[\w-]{10,}\.[\w-]{10,}\./,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

export const hasCredential = (text: string): boolean => CREDENTIAL_PATTERNS.some((pattern) => pattern.test(text));

const PASTE_BLOCK = /<pasted_content\b[^>]*>([\s\S]*?)(<\/pasted_content>|$)/g;

/** Paste blocks in one message, how many carry a credential, and whether the typed text outside them does. */
export function credentialScan(text: string): { pasteBlocks: number; credentialPasteBlocks: number; inline: boolean } {
  let pasteBlocks = 0;
  let credentialPasteBlocks = 0;
  for (const match of text.matchAll(PASTE_BLOCK)) {
    pasteBlocks += 1;
    if (hasCredential(match[1] ?? "")) credentialPasteBlocks += 1;
  }
  return { pasteBlocks, credentialPasteBlocks, inline: hasCredential(text.replace(PASTE_BLOCK, "")) };
}

// ---------- Coordinator tool calls ----------

const VERIFICATION_COMMAND =
  /\b(test|tests|check|validate|verify|build|lint|typecheck|gate|mvn|gradle|pytest|vitest|jest|tsc|cargo|playwright)\b|npm run|pnpm|bun run|git diff --check|openspec validate/i;

/** A coordinator shell command that runs a check itself (not one that only reads files or status). */
export const isVerificationCommand = (command: string): boolean => VERIFICATION_COMMAND.test(command);

/** First prompt of a peer-review session (peer skill template or a plain review request). */
export const isReviewPrompt = (text: string): boolean =>
  /评审|审查|反对意见|找问题|第二意见|review|critique|second opinion|fact-check|事实核查/i.test(text);
