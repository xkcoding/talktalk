// Lane journal records (design D2): one NDJSON line per record, `{offset, connEpoch, dir, at, …}`.
// `in` = a raw agent line after redaction; `out` = a core write with its effect identity;
// `meta` = process start/exit, command tree kill, lane stop, refused `tt` calls. Offsets are record
// numbers from 0, so a torn last line is detectable and dropped on reopen.
import { isIdOf, type EffectId } from "@talktalk/protocol";

export const META_EVENTS = [
  "process.started",
  "process.start_failed",
  "process.exited",
  "write.failed",
  "tree.killed",
  "lane.stopped",
  "tt.refused",
  "journal.recovered",
] as const;
export type MetaEvent = (typeof META_EVENTS)[number];

export type MetaValue = string | number | boolean | null | readonly MetaValue[] | { readonly [key: string]: MetaValue };
export type MetaDetail = { readonly [key: string]: MetaValue };

/** Wall time for display; monotonic time orders records written by one lane host process. */
export interface RecordTime {
  readonly wallMs: number;
  readonly monoMs: number;
}

export type JournalPayload =
  | { readonly dir: "in"; readonly line: string }
  | { readonly dir: "out"; readonly outboxId: EffectId; readonly claimEpoch: number; readonly line: string }
  | { readonly dir: "meta"; readonly event: MetaEvent; readonly detail: MetaDetail };

export type JournalRecord = JournalPayload & {
  readonly offset: number;
  readonly connEpoch: number;
  readonly at: RecordTime;
};

export function encodeRecord(record: JournalRecord): string {
  return `${JSON.stringify(record)}\n`;
}

type Obj = Readonly<Record<string, unknown>>;
const isObj = (value: unknown): value is Obj => typeof value === "object" && value !== null && !Array.isArray(value);
const isCount = (value: unknown, min: number): value is number => Number.isSafeInteger(value) && Number(value) >= min;
const isMetaEvent = (value: unknown): value is MetaEvent => META_EVENTS.some((event) => event === value);

function isMetaValue(value: unknown, depth = 0): value is MetaValue {
  if (depth > 8) return false;
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every((entry) => isMetaValue(entry, depth + 1));
  return isObj(value) && Object.values(value).every((entry) => isMetaValue(entry, depth + 1));
}
const isMetaDetail = (value: unknown): value is MetaDetail => isObj(value) && isMetaValue(value);

function decodeTime(value: unknown): RecordTime | undefined {
  if (!isObj(value)) return undefined;
  const { wallMs, monoMs } = value;
  return typeof wallMs === "number" && typeof monoMs === "number" ? { wallMs, monoMs } : undefined;
}

function decodePayload(value: Obj): JournalPayload | undefined {
  const { dir, line, outboxId, claimEpoch, event, detail } = value;
  if (dir === "in" && typeof line === "string") return { dir, line };
  if (dir === "out" && typeof line === "string" && isIdOf("effect", outboxId) && isCount(claimEpoch, 1))
    return { dir, outboxId, claimEpoch, line };
  if (dir === "meta" && isMetaEvent(event) && isMetaDetail(detail)) return { dir, event, detail };
  return undefined;
}

/** A record from one journal line (without its newline); `undefined` when the line is not one. */
export function decodeRecord(line: string): JournalRecord | undefined {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (!isObj(value) || !isCount(value["offset"], 0) || !isCount(value["connEpoch"], 1)) return undefined;
  const at = decodeTime(value["at"]);
  const payload = decodePayload(value);
  if (at === undefined || payload === undefined) return undefined;
  return { ...payload, offset: value["offset"], connEpoch: value["connEpoch"], at };
}
