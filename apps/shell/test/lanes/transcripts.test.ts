import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

import { ClientFrame, CoreFrame, decodeCommand } from "@talktalk/protocol";

// The flow transcripts (task 8.1) use the C4 golden-transcript line format, plus `owner` steps the
// Playwright spec performs. Every core and client frame must decode with the C0 schemas, so the
// flow drives the shell with frames the core could really send.
const DIR = path.join(import.meta.dirname, "transcripts");
const FILES = [
  "dispatch.ndjson",
  "approval.ndjson",
  "acceptance.ndjson",
  "template-reconcile.ndjson",
  "settings-rejections.ndjson",
  "live-views.ndjson",
  "review-dialogs.ndjson",
  "unknown-outcome.ndjson",
  "credential-lost-ack.ndjson",
  "template-save-edit.ndjson",
];

function lines(file: string): Record<string, unknown>[] {
  return readFileSync(path.join(DIR, file), "utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line): Record<string, unknown> => JSON.parse(line));
}

describe("work-surface flow transcripts decode with the protocol schemas", () => {
  for (const file of FILES) {
    test(file, () => {
      const entries = lines(file);
      expect(entries.length).toBeGreaterThan(5);
      for (const entry of entries) {
        const frame = entry["frame"];
        if (entry["dir"] === "core") {
          const decoded = CoreFrame.decode(frame);
          expect(decoded.ok ? "ok" : JSON.stringify(decoded)).toBe("ok");
        } else if (entry["dir"] === "client") {
          const decoded = ClientFrame.decode(frame);
          expect(decoded.ok ? "ok" : JSON.stringify(decoded)).toBe("ok");
          if (decoded.ok && decoded.value.type === "command") {
            const command = decodeCommand(decoded.value.name, decoded.value.args);
            expect(command.ok ? "ok" : JSON.stringify(command)).toBe("ok");
          }
        } else {
          expect(["owner", "bridge"]).toContain(String(entry["dir"]));
        }
      }
    });
  }
});
