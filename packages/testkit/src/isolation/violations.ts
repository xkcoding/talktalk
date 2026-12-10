// Violation log shared by every isolation guard.
//
// Guards both throw and append a line here. The global afterAll in the preload fails the
// run when the log is non-empty, so a guard still fails the run when the code under test
// swallows the thrown error (multica's TestAgentCLIGuardDetectsSwallowedFailure pattern).
import fs from "node:fs";

const appendFileSync = fs.appendFileSync;
const existsSync = fs.existsSync;
const readFileSync = fs.readFileSync;

class GuardViolation extends Error {
  override name = "GuardViolation";
}

export interface ViolationLog {
  readonly path: string;
  record(kind: string, detail: string, fix: string): GuardViolation;
  read(): string[];
}

export function createViolationLog(path: string): ViolationLog {
  return {
    path,
    record(kind, detail, fix) {
      appendFileSync(path, `${kind}\t${detail}\n`);
      return new GuardViolation(`talktalk test guard [${kind}]: ${detail}. ${fix}`);
    },
    read() {
      if (!existsSync(path)) return [];
      return readFileSync(path, "utf8")
        .split("\n")
        .filter((line) => line.length > 0);
    },
  };
}
