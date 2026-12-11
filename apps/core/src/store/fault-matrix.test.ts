import { expect, test } from "bun:test";

import { faultMatrix, migrationFaults, OPERATIONS } from "./testing/fault-matrix.ts";

test("INV-STORE-001: a fault after any statement of any kind of store transaction leaves no partial commit", async () => {
  const reports = await faultMatrix();
  console.log(
    reports
      .map(
        (report) =>
          `${report.name}: ${report.points} fault points, ${report.partialCommits} partial, ${report.unfired} unfired`,
      )
      .join("\n"),
  );
  expect(reports.map((report) => report.name)).toEqual(OPERATIONS.map((operation) => operation.name));
  for (const report of reports) {
    expect(report.points).toBeGreaterThan(1);
    // unfired: a fault point where the injected fault never fired proves nothing (a vacuous pass).
    expect({ name: report.name, partialCommits: report.partialCommits, unfired: report.unfired }).toEqual({
      name: report.name,
      partialCommits: 0,
      unfired: 0,
    });
  }
}, 60_000);

test("INV-STORE-001: a migration failing at any of its statements leaves the previous schema and rows", () => {
  expect(migrationFaults()).toEqual({ name: "migration", points: 3, partialCommits: 0, unfired: 0 });
}, 60_000);
