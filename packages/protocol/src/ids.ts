// Identifiers (design.md D7): `<prefix>_<ULID>` and the request key that names one agent request.

export const ID_PREFIXES = [
  "task",
  "attempt",
  "lane",
  "approval",
  "question",
  "attention",
  "cmd",
  "effect",
  "cred",
  "agent",
  "mandate",
  "grant",
  "evidence",
  "artifact",
  "step",
  "repo",
  "template",
  "call",
  "boot",
  "sub",
] as const;
export type IdPrefix = (typeof ID_PREFIXES)[number];
export type Id<P extends IdPrefix> = `${P}_${string}`;
export type TaskId = Id<"task">;
export type AttemptId = Id<"attempt">;
export type LaneId = Id<"lane">;
export type ApprovalId = Id<"approval">;
export type QuestionId = Id<"question">;
export type AttentionId = Id<"attention">;
export type CommandId = Id<"cmd">;
export type EffectId = Id<"effect">;
export type CredentialId = Id<"cred">;
export type AgentInstanceId = Id<"agent">;
export type MandateId = Id<"mandate">;
export type GrantId = Id<"grant">;
export type EvidenceId = Id<"evidence">;
export type ArtifactId = Id<"artifact">;
export type StepId = Id<"step">;
export type RepoId = Id<"repo">;
export type TemplateId = Id<"template">;
export type CallId = Id<"call">;
export type BootId = Id<"boot">;
export type SubscriptionId = Id<"sub">;

/** Source of ULID bodies (26 Crockford base32 characters); injected so tests are deterministic. */
export interface IdSource {
  next(): string;
}

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const ULID_BODY = /^[0-9A-HJKMNP-TV-Z]{26}$/;

export function isUlid(value: string): boolean {
  return ULID_BODY.test(value);
}

export function isIdOf<P extends IdPrefix>(prefix: P, value: unknown): value is Id<P> {
  return typeof value === "string" && value.startsWith(`${prefix}_`) && isUlid(value.slice(prefix.length + 1));
}

/** A new id; throws if the id source returns something that is not a ULID body (a bug in it). */
export function newId<P extends IdPrefix>(prefix: P, ids: IdSource): Id<P> {
  const body = ids.next();
  if (!isUlid(body)) throw new TypeError(`IdSource returned "${body}", not a 26-character ULID body`);
  return `${prefix}_${body}`;
}

/** ULID body from a 48-bit millisecond time and 10 random bytes (pure; callers supply both). */
export function encodeUlid(timeMs: number, random: Uint8Array): string {
  if (!Number.isSafeInteger(timeMs) || timeMs < 0 || timeMs > 2 ** 48 - 1)
    throw new RangeError("ULID time out of range");
  if (random.length !== 10) throw new RangeError("ULID needs exactly 10 random bytes");
  let time = "";
  let rest = timeMs;
  for (let i = 0; i < 10; i += 1) {
    time = CROCKFORD.charAt(rest % 32) + time;
    rest = Math.floor(rest / 32);
  }
  let bits = 0n;
  for (const byte of random) bits = (bits << 8n) | BigInt(byte);
  let randomPart = "";
  for (let i = 0; i < 16; i += 1) {
    randomPart = CROCKFORD.charAt(Number(bits & 31n)) + randomPart;
    bits >>= 5n;
  }
  return time + randomPart;
}

// ─── Request key: <laneId>/<connEpoch>/<rpc> (overview §8.3 tuple; encoding per design.md D7) ──

export type RequestKey = `${LaneId}/${number}/${string}`;
export type RpcId = number | string;

const toBase64Url = (bytes: Uint8Array): string =>
  btoa(String.fromCodePoint(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");

function fromBase64Url(text: string): string | undefined {
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) return undefined;
  try {
    const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
    const bytes = Uint8Array.from(binary, (char) => char.codePointAt(0) ?? 0);
    const decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return toBase64Url(new TextEncoder().encode(decoded)) === text ? decoded : undefined;
  } catch {
    return undefined;
  }
}

/** `rpc` is `n<decimal>` for integer JSON-RPC ids and `s<base64url(UTF-8)>` for string ids; never `/`. */
export function encodeRequestKey(laneId: LaneId, connEpoch: number, rpcId: RpcId): RequestKey {
  if (!Number.isSafeInteger(connEpoch) || connEpoch < 1) throw new RangeError("connEpoch must be an integer >= 1");
  if (typeof rpcId === "number" && !Number.isSafeInteger(rpcId)) {
    throw new RangeError("numeric JSON-RPC ids must be safe integers");
  }
  const rpc = typeof rpcId === "number" ? `n${rpcId}` : `s${toBase64Url(new TextEncoder().encode(rpcId))}`;
  return `${laneId}/${connEpoch}/${rpc}`;
}

const REQUEST_KEY = /^(lane_[0-9A-HJKMNP-TV-Z]{26})\/([1-9]\d*)\/(n-?(?:0|[1-9]\d*)|s[A-Za-z0-9_-]*)$/;

export function parseRequestKey(key: string): { laneId: LaneId; connEpoch: number; rpcId: RpcId } | undefined {
  const match = REQUEST_KEY.exec(key);
  const laneId = match?.[1];
  if (match === null || !isIdOf("lane", laneId)) return undefined;
  const connEpoch = Number(match[2]);
  const rpc = match[3] ?? "";
  if (!Number.isSafeInteger(connEpoch)) return undefined;
  if (rpc.startsWith("n")) {
    const rpcId = Number(rpc.slice(1));
    return Number.isSafeInteger(rpcId) && rpc !== "n-0" ? { laneId, connEpoch, rpcId } : undefined;
  }
  const rpcId = fromBase64Url(rpc.slice(1));
  return rpcId === undefined ? undefined : { laneId, connEpoch, rpcId };
}

export function isRequestKey(value: unknown): value is RequestKey {
  return typeof value === "string" && parseRequestKey(value) !== undefined;
}
