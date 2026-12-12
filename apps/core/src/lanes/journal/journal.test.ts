// Journal writer (task 1.1): durable append before forward, offsets and epochs, torn last line,
// journal-unavailable stops forwarding.
import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { fakePorts } from "../../kernel/fakes.ts";
import { DurableJournal } from "./durable.ts";
import { openJournalFile, type JournalFile } from "./file.ts";
import { Journal, JournalCorruptError, JournalUnavailableError } from "./journal.ts";
import type { JournalPayload, JournalRecord } from "./record.ts";

const AT = { wallMs: 1, monoMs: 1 };
const line = (n: number): JournalPayload => ({ dir: "in", line: `{"id":${n}}` });

function tempFile(): string {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "journal-")), "lane", "journal.ndjson");
}

/** A real file whose appends can be made to fail, optionally after writing part of the line. */
function faultyFile(file: string) {
  const real = openJournalFile(file);
  const state = { fail: false, partial: false };
  const port: JournalFile = {
    read: () => real.read(),
    truncate: (length) => real.truncate(length),
    append(bytes) {
      if (!state.fail) return real.append(bytes);
      if (state.partial) real.append(bytes.subarray(0, Math.floor(bytes.length / 2)));
      throw new Error("ENOSPC: no space left on device");
    },
  };
  return { port, state };
}

const linesOf = (file: string) => fs.readFileSync(file, "utf8").split("\n").filter(Boolean);

describe("INV-LANE-001 journal before forward", () => {
  test("offsets increase from 0, every record carries its connection epoch, and is on disk first", async () => {
    const file = tempFile();
    const ports = fakePorts();
    const durable = new DurableJournal(Journal.open(openJournalFile(file)), { ...ports, retryMs: 100 });
    const forwarded: { record: JournalRecord; onDisk: number }[] = [];
    const forward = (record: JournalRecord) => forwarded.push({ record, onDisk: linesOf(file).length });
    await durable.record(line(0), 1).then(forward);
    await durable.record({ dir: "meta", event: "process.started", detail: { pid: 42 } }, 1).then(forward);
    await durable.record(line(2), 2).then(forward);
    expect(forwarded.map(({ record }) => [record.offset, record.connEpoch, record.dir])).toEqual([
      [0, 1, "in"],
      [1, 1, "meta"],
      [2, 2, "in"],
    ]);
    expect(forwarded.map(({ onDisk }) => onDisk)).toEqual([1, 2, 3]);
    expect(Journal.open(openJournalFile(file)).after(-1)).toEqual(forwarded.map(({ record }) => record));
  });

  test("an outbound write is journaled with its outbox id and claim epoch in the same order", () => {
    const journal = Journal.open(openJournalFile(tempFile()));
    journal.append(line(0), 1, AT);
    const out = journal.append(
      { dir: "out", outboxId: "effect_01JF0000000000000000000000", claimEpoch: 3, line: "{}" },
      1,
      AT,
    );
    journal.append(line(2), 1, AT);
    expect(out).toMatchObject({ offset: 1, dir: "out", outboxId: "effect_01JF0000000000000000000000", claimEpoch: 3 });
    expect(journal.after(0).map((record) => record.dir)).toEqual(["out", "in"]);
  });

  test("a connection epoch below the journal's last one is refused", () => {
    const journal = Journal.open(openJournalFile(tempFile()));
    journal.append(line(0), 2, AT);
    expect(() => journal.append(line(1), 1, AT)).toThrow(RangeError);
    expect(journal.head).toBe(0);
  });
});

describe("torn last line", () => {
  test("a partial last line is dropped on reopen and the next offset follows the last whole record", () => {
    const file = tempFile();
    const journal = Journal.open(openJournalFile(file));
    journal.append(line(0), 1, AT);
    journal.append(line(1), 1, AT);
    fs.appendFileSync(file, '{"offset":2,"connEpoch":1,"dir":"in","li');
    const reopened = Journal.open(openJournalFile(file));
    expect(reopened.head).toBe(1);
    expect(reopened.append(line(2), 1, AT).offset).toBe(2);
    expect(linesOf(file).map((text) => JSON.parse(text).offset)).toEqual([0, 1, 2]);
  });

  test.each([
    ["an unreadable record before the last line", '{"offset":0}\n'],
    ["an offset out of sequence", `${JSON.stringify({ offset: 5, connEpoch: 1, dir: "in", line: "x", at: AT })}\n`],
  ])("%s refuses to open", (_name, text) => {
    const file = tempFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    expect(() => Journal.open(openJournalFile(file))).toThrow(JournalCorruptError);
  });

  test("a failed append that wrote half a line is cut before the next append", () => {
    const file = tempFile();
    const { port, state } = faultyFile(file);
    const journal = Journal.open(port);
    journal.append(line(0), 1, AT);
    Object.assign(state, { fail: true, partial: true });
    expect(() => journal.append(line(1), 1, AT)).toThrow(JournalUnavailableError);
    state.fail = false;
    expect(journal.append(line(1), 1, AT).offset).toBe(1);
    expect(
      Journal.open(openJournalFile(file))
        .after(-1)
        .map((record) => record.offset),
    ).toEqual([0, 1]);
  });
});

describe("journal unavailable", () => {
  test("nothing is forwarded or written to the agent until an append succeeds again", async () => {
    const file = tempFile();
    const { port, state } = faultyFile(file);
    const ports = fakePorts();
    const availability: boolean[] = [];
    const durable = new DurableJournal(Journal.open(port), {
      ...ports,
      retryMs: 500,
      onAvailability: (available) => availability.push(available),
    });
    const forwarded: number[] = [];
    await durable.record(line(0), 1).then((record) => forwarded.push(record.offset));
    state.fail = true;
    const pending = [durable.record(line(1), 1), durable.record(line(2), 1)].map((done) =>
      done.then((record) => forwarded.push(record.offset)),
    );
    await Promise.resolve();
    expect(forwarded).toEqual([0]);
    expect(availability).toEqual([false]);
    expect(
      durable.tryRecord({ dir: "out", outboxId: "effect_01JF0000000000000000000000", claimEpoch: 1, line: "{}" }, 1),
    ).toBeUndefined();
    ports.time.advance(500);
    await Promise.resolve();
    expect(forwarded).toEqual([0]);
    state.fail = false;
    ports.time.advance(500);
    await Promise.all(pending);
    expect(forwarded).toEqual([0, 1, 2]);
    expect(availability).toEqual([false, true]);
    expect(linesOf(file)).toHaveLength(3);
  });

  test("closing rejects waiting records and stops retrying", async () => {
    const { port, state } = faultyFile(tempFile());
    const ports = fakePorts();
    const durable = new DurableJournal(Journal.open(port), { ...ports, retryMs: 500 });
    state.fail = true;
    const waiting = durable.record(line(0), 1);
    durable.close();
    expect(await waiting.then(String, (error: unknown) => String(error))).toContain("journal_closed");
    expect(ports.time.pending()).toBe(0);
  });
});
