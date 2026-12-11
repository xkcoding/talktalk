// The lane journal (design D2, INV-LANE-001): append-only, one record per line, offsets 0, 1, 2, …
// A record is durable (written and fsynced) before `append` returns, so a caller that forwards only
// what `append` returned never forwards an unjournaled record. On open, a torn last line (a write
// cut short by a crash or a full disk) is dropped; any other damage refuses to open.
import type { JournalFile } from "./file.ts";
import { decodeRecord, encodeRecord, type JournalPayload, type JournalRecord, type RecordTime } from "./record.ts";

/** The journal cannot be written now (for example, disk full). Nothing was appended. */
export class JournalUnavailableError extends Error {
  constructor() {
    super("journal_unavailable");
    this.name = "JournalUnavailableError";
  }
}

/** The journal file holds something other than consecutive records plus a torn last line. */
export class JournalCorruptError extends Error {
  constructor(detail: string) {
    super(`journal_corrupt: ${detail}`);
    this.name = "JournalCorruptError";
  }
}

const NEWLINE = 0x0a;
const utf8 = new TextDecoder("utf-8", { fatal: true });
const encoder = new TextEncoder();

function parse(bytes: Uint8Array): { records: JournalRecord[]; complete: number } {
  const complete = bytes.lastIndexOf(NEWLINE) + 1;
  const records: JournalRecord[] = [];
  let text: string;
  try {
    text = utf8.decode(bytes.subarray(0, complete));
  } catch {
    throw new JournalCorruptError("not UTF-8");
  }
  for (const line of text.split("\n")) {
    if (line === "") continue;
    const record = decodeRecord(line);
    if (record === undefined) throw new JournalCorruptError(`unreadable record after offset ${records.length - 1}`);
    if (record.offset !== records.length) throw new JournalCorruptError(`offset ${record.offset} out of sequence`);
    const previous = records.at(-1);
    if (previous !== undefined && record.connEpoch < previous.connEpoch)
      throw new JournalCorruptError(`connection epoch decreases at offset ${record.offset}`);
    records.push(record);
  }
  return { records, complete };
}

export class Journal {
  readonly #file: JournalFile;
  #size: number;
  #next: number;
  #lastEpoch: number;
  /** A failed append may have left a partial line; it is cut before the next append. */
  #dirty = false;

  private constructor(file: JournalFile, size: number, next: number, lastEpoch: number) {
    this.#file = file;
    this.#size = size;
    this.#next = next;
    this.#lastEpoch = lastEpoch;
  }

  /** Opens the journal, dropping a torn last line. Throws JournalCorruptError on other damage. */
  static open(file: JournalFile): Journal {
    const bytes = file.read();
    const { records, complete } = parse(bytes);
    if (complete < bytes.length) file.truncate(complete);
    return new Journal(file, complete, records.length, records.at(-1)?.connEpoch ?? 0);
  }

  /** Offset of the last record; -1 when the journal is empty. */
  get head(): number {
    return this.#next - 1;
  }

  /** Connection epoch of the last record; 0 when the journal is empty. */
  get lastConnEpoch(): number {
    return this.#lastEpoch;
  }

  /** Appends one record durably and returns it. Throws JournalUnavailableError if it could not. */
  append(payload: JournalPayload, connEpoch: number, at: RecordTime): JournalRecord {
    if (!Number.isSafeInteger(connEpoch) || connEpoch < Math.max(1, this.#lastEpoch))
      throw new RangeError(`connection epoch ${connEpoch} is below the journal's ${this.#lastEpoch}`);
    const record: JournalRecord = { ...payload, offset: this.#next, connEpoch, at };
    const bytes = encoder.encode(encodeRecord(record));
    try {
      if (this.#dirty) {
        this.#file.truncate(this.#size);
        this.#dirty = false;
      }
      this.#file.append(bytes);
    } catch {
      this.#dirty = true;
      throw new JournalUnavailableError();
    }
    this.#size += bytes.length;
    this.#next += 1;
    this.#lastEpoch = connEpoch;
    return record;
  }

  /** Every durable record with an offset greater than `offset`, in offset order. */
  after(offset: number): JournalRecord[] {
    let bytes: Uint8Array;
    try {
      bytes = this.#file.read().subarray(0, this.#size);
    } catch {
      throw new JournalUnavailableError();
    }
    return parse(bytes).records.filter((record) => record.offset > offset);
  }
}
