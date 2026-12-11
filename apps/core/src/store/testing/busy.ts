// Forced-busy suite (INV-STORE-006): every commit's first BEGIN IMMEDIATE attempts return
// SQLITE_BUSY; the store must absorb them and commit each command exactly once.
import { drive } from "../../kernel/fakes.ts";
import { commitWrites, count, createTask, fakeStore } from "./fixture.ts";

export const sqliteError = (code: string, message = code): Error => Object.assign(new Error(message), { code });

export interface BusyReport {
  readonly commits: number;
  readonly exactlyOnce: number;
  readonly busyAbsorbed: number;
}

export async function forcedBusyCommits(commits: number, busyPerCommit = 2): Promise<BusyReport> {
  let attemptsForThisCommit = 0;
  let busyAbsorbed = 0;
  const { store, ports, path } = fakeStore(7, {
    volatile: true,
    hooks: {
      beforeBegin: (attempt) => {
        attemptsForThisCommit = attempt;
        if (attempt <= busyPerCommit) {
          busyAbsorbed += 1;
          throw sqliteError("SQLITE_BUSY", "database is locked");
        }
      },
    },
  });
  let exactlyOnce = 0;
  for (let i = 0; i < commits; i += 1) {
    const outcome = await drive(ports.time, commitWrites(store, createTask(`task_${i}`)));
    const rows = count(path, "fixture_tasks", "id = ?", `task_${i}`);
    if (outcome.ok && rows === 1 && attemptsForThisCommit === busyPerCommit + 1) exactlyOnce += 1;
  }
  const receipts = count(path, "receipts");
  store.close();
  return { commits, exactlyOnce: receipts === commits ? exactlyOnce : 0, busyAbsorbed };
}
