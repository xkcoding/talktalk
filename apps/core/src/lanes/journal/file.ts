// The journal's file port (design D2): append + fsync before anything is forwarded. Tests wrap it
// to inject write failures (disk full) and torn writes.
import fs from "node:fs";
import path from "node:path";

export interface JournalFile {
  /** The whole current content; empty when the file does not exist yet. */
  read(): Uint8Array;
  /** Appends `bytes` and makes them durable (write, then fsync). Throws on any failure. */
  append(bytes: Uint8Array): void;
  /** Cuts the file to `length` bytes and makes that durable. */
  truncate(length: number): void;
}

/** The production port: a 0600 file in a 0700 directory, opened for append. */
export function openJournalFile(file: string): JournalFile & { close(): void } {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const fd = fs.openSync(file, "a+", 0o600);
  return {
    read: () => new Uint8Array(fs.readFileSync(file)),
    append(bytes) {
      let written = 0;
      while (written < bytes.length) written += fs.writeSync(fd, bytes, written, bytes.length - written);
      fs.fsyncSync(fd);
    },
    truncate(length) {
      fs.ftruncateSync(fd, length);
      fs.fsyncSync(fd);
    },
    close: () => fs.closeSync(fd),
  };
}
