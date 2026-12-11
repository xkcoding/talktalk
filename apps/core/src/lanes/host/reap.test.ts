// Lane membership and reaping against a synthetic process table (design D9): only a recorded
// incarnation (pid + start time) is ever a member or signalled; a historical group id is never
// trusted; a pid reused between the table snapshot and the signal gets no fatal signal.
import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

import { drive, fakePorts } from "../../kernel/fakes.ts";
import { tempDir } from "../testing/support.ts";
import { LaneMembers } from "./members.ts";
import { reap } from "./reap.ts";
import type { ProcessRow, ProcessTable } from "./tree.ts";

/** A process table whose rows the test sets, recording every signal sent. */
function syntheticTable(initial: readonly ProcessRow[]) {
  const state = { rows: [...initial], onList: (_count: number) => undefined as void, lists: 0 };
  const signals: [number, string][] = [];
  const table: ProcessTable = {
    list: () => {
      state.lists += 1;
      state.onList(state.lists);
      return state.rows;
    },
    kill: (pid, signal) => {
      signals.push([pid, String(signal)]);
      if (signal === "SIGKILL") state.rows = state.rows.filter((row) => row.pid !== pid);
      return state.rows.some((row) => row.pid === pid);
    },
  };
  return { table, state, signals };
}

const row = (pid: number, ppid: number, pgid: number, start: string): ProcessRow => ({ pid, ppid, pgid, start });

describe("design D9 lane membership is incarnation-checked", () => {
  test("a dead leader's group id never recruits the processes of a later group with that id", async () => {
    // Lane process 100 (a group leader) was recorded; it died. Pid 100 was reused by an unrelated
    // session leader, which exited too, leaving its group member 200 (pgid 100) alive.
    const file = path.join(tempDir("members"), "members.json");
    fs.writeFileSync(file, JSON.stringify([{ pid: 100, start: "Mon 09:00:00" }]));
    const later = syntheticTable([row(200, 1, 100, "Mon 09:05:00")]);
    const recorded = new LaneMembers(later.table, { file });
    expect(recorded.sweep()).toEqual([]);
    const ports = fakePorts();
    await drive(
      ports.time,
      reap({ members: recorded, processes: later.table, scheduler: ports.scheduler, boundMs: 100 }),
    );
    expect(later.signals).toEqual([]);
  });

  test("a pid reused between the table snapshot and the signal gets no fatal signal and is resumed", async () => {
    const { table, state, signals } = syntheticTable([row(300, 1, 300, "Mon 09:00:00")]);
    const members = new LaneMembers(table);
    members.add(300);
    // Every table read after the first sweep shows pid 300 as a different process.
    state.onList = (count) => {
      if (count >= 3) state.rows = [row(300, 1, 300, "Mon 09:07:00")];
    };
    const ports = fakePorts();
    await drive(ports.time, reap({ members, processes: table, scheduler: ports.scheduler, boundMs: 100 }));
    expect(signals.filter(([, signal]) => signal === "SIGTERM" || signal === "SIGKILL")).toEqual([]);
    const stops = signals.filter(([, signal]) => signal === "SIGSTOP").length;
    expect(signals.filter(([, signal]) => signal === "SIGCONT").length).toBe(stops);
  });
});

describe("design D9 membership persistence never blocks termination", () => {
  test("every recorded member is persisted and a later reader (uninstall) sees the same incarnations", () => {
    const file = path.join(tempDir("members"), "members.json");
    const { table, state } = syntheticTable([row(500, 1, 500, "Mon 09:00:00")]);
    const members = new LaneMembers(table, { file });
    members.add(500);
    state.rows = [...state.rows, row(501, 500, 501, "Mon 09:00:01")];
    members.sweep();
    expect(members.persistError).toBeUndefined();
    const reader = new LaneMembers(table, { file });
    expect([...reader.known]).toEqual([
      [500, "Mon 09:00:00"],
      [501, "Mon 09:00:01"],
    ]);
  });

  test("a members.json that cannot be written still lets reap signal every member, and is reported", async () => {
    const dir = tempDir("members-ro");
    const file = path.join(dir, "members.json");
    const { table, state, signals } = syntheticTable([row(400, 1, 400, "Mon 09:00:00")]);
    const members = new LaneMembers(table, { file });
    members.add(400);
    fs.chmodSync(dir, 0o500); // disk full or read-only from here on
    state.rows = [...state.rows, row(401, 400, 401, "Mon 09:00:01")]; // a child the next sweep finds
    const ports = fakePorts();
    try {
      await drive(ports.time, reap({ members, processes: table, scheduler: ports.scheduler, boundMs: 100 }));
    } finally {
      fs.chmodSync(dir, 0o700);
    }
    const killed = signals.filter(([, signal]) => signal === "SIGKILL").map(([pid]) => pid);
    expect(killed.toSorted((a, b) => a - b)).toEqual([400, 401]);
    expect(members.persistError).toContain("members.json");
  });
});
