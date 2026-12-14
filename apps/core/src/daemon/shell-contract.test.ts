import { expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

// The protocol registry discovers Bun test titles. Verify each pointer to
// its native test here. The Rust gate executes the behavioural assertions.
function nativeCase(file: string, name: string) {
  const source = fs.readFileSync(path.join(import.meta.dir, "../../../shell/src-tauri/src/daemon", file), "utf8");
  expect(source).toMatch(new RegExp("#\\[test\\]\\s+fn " + name + "\\("));
}

test("INV-DAEMON-001 links to the native plist write counter", () => {
  nativeCase("ops/tests.rs", "inv_daemon_001_inv_daemon_004_stop_start_and_update");
});
test("INV-DAEMON-005 links to the native persisted restart counter", () => {
  nativeCase("version.rs", "inv_daemon_005_persists_across_sessions_and_failures");
});
