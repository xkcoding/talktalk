// Acknowledged offsets (design D3): the core acknowledges an offset only after the command that
// applies its record committed. The lane host persists the highest acknowledged offset next to the
// journal (write to a temp file, fsync, rename) and, on (re)connect, resends every record after it.
// Duplicates are harmless: the core's receipt per (laneId, offset) makes the apply idempotent.
import fs from "node:fs";
import path from "node:path";

import type { Journal } from "./journal.ts";
import type { JournalRecord } from "./record.ts";

export interface AckedOffsetFile {
  /** The persisted offset; -1 when nothing was acknowledged yet. */
  read(): number;
  /** Durably replaces the persisted offset. */
  write(offset: number): void;
}

export function ackedOffsetFile(file: string): AckedOffsetFile {
  return {
    read() {
      let text: string;
      try {
        text = fs.readFileSync(file, "utf8");
      } catch {
        return -1;
      }
      const value: unknown = JSON.parse(text);
      const offset = typeof value === "object" && value !== null ? Reflect.get(value, "ackedOffset") : undefined;
      return Number.isSafeInteger(offset) && Number(offset) >= -1 ? Number(offset) : -1;
    },
    write(offset) {
      const temp = `${file}.tmp`;
      const fd = fs.openSync(temp, "w", 0o600);
      try {
        fs.writeSync(fd, `${JSON.stringify({ ackedOffset: offset })}\n`);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(temp, file);
      const dir = fs.openSync(path.dirname(file), "r");
      try {
        fs.fsyncSync(dir);
      } finally {
        fs.closeSync(dir);
      }
    },
  };
}

export class AckState {
  readonly #file: AckedOffsetFile;
  #acked: number;

  constructor(file: AckedOffsetFile) {
    this.#file = file;
    this.#acked = file.read();
  }

  get acked(): number {
    return this.#acked;
  }

  /**
   * Records an acknowledgement. Offsets beyond the journal head are refused (a confused core);
   * a lower or repeated offset changes nothing.
   */
  ack(offset: number, head: number): boolean {
    if (!Number.isSafeInteger(offset) || offset > head) return false;
    if (offset <= this.#acked) return true;
    this.#file.write(offset);
    this.#acked = offset;
    return true;
  }

  /**
   * Records to resend after a welcome. Everything up to the higher of the two acknowledged offsets
   * was committed by the core (each side learns of a commit only after it happened).
   */
  replay(journal: Journal, coreAcked: number): JournalRecord[] {
    return journal.after(Math.max(this.#acked, coreAcked));
  }
}
