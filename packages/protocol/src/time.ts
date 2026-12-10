// Times (design.md D8): RFC 3339 UTC with milliseconds as strings; durations are integer ms.

/** `2026-12-10T09:04:00.000Z` */
export type Timestamp = string;

const RFC3339_UTC_MS = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\.(\d{3})Z$/;

/** True for a real calendar instant written exactly as `YYYY-MM-DDTHH:MM:SS.mmmZ`. */
export function isTimestamp(value: unknown): value is Timestamp {
  if (typeof value !== "string" || !RFC3339_UTC_MS.test(value)) return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

/** Format epoch milliseconds as a protocol timestamp. */
export function toTimestamp(epochMs: number): Timestamp {
  return new Date(epochMs).toISOString();
}
