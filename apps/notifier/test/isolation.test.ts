import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { isolation } from "../../../packages/testkit/src/index.ts";

const root = path.resolve(import.meta.dir, "../../..");

test("INV-CLOSED-001: the helper has no owner client, environment lookup or control path", () => {
  for (const name of ["main.rs", "native.rs"]) {
    const source = readFileSync(path.join(import.meta.dir, "../src", name), "utf8");
    expect(source).not.toMatch(/owner\.token|core\.sock|CONTROL_DIR|UnixStream|std::fs|env::var|talktalk_protocol/);
  }
});

if (process.env["TT_REAL_SANDBOX"] === "1") {
  test("INV-CLOSED-001: Seatbelt kills control reads and socket connects, the nested helper survives", () => {
    const { home } = isolation();
    const control = path.join(home, "Library", "Application Support", "talktalk");
    mkdirSync(control, { recursive: true });
    const sentinel = path.join(control, "owner.token");
    writeFileSync(sentinel, "fixture");
    // Use a short path for sockaddr_un even in a deep worktree. The socket
    // rule applies to every Unix destination, including the control directory.
    const socketDir = mkdtempSync("/tmp/tt-notifier-");
    const socket = path.join(socketDir, "core.sock");
    const listener = Bun.listen({
      unix: socket,
      socket: {
        data() {},
        open(client) {
          client.end();
        },
      },
    });
    const profile = `(version 1)(allow default)
      (deny file-read* (subpath ${JSON.stringify(control)}) (with send-signal SIGKILL))
      (deny network-outbound (remote unix-socket) (with send-signal SIGKILL))`;
    const run = (...argv: string[]) =>
      Bun.spawnSync(["/usr/bin/sandbox-exec", "-p", profile, ...argv], {
        env: { HOME: home, TALKTALK_CONTROL_DIR: control },
        stdin: "ignore",
        timeout: 3000,
      });
    try {
      expect(run("/bin/cat", sentinel).signalCode).toBe("SIGKILL");
      expect(run("/usr/bin/nc", "-zU", socket).signalCode).toBe("SIGKILL");
      const binary = path.join(
        root,
        "target/release/bundle/macos/talktalk.app/Contents/Helpers/Notifier.app/Contents/MacOS/notifier",
      );
      const status = run(binary, "status");
      expect(status.exitCode).toBe(0);
      const state = status.stdout.toString().trim();
      expect(["authorized", "denied", "not_determined", "provisional"]).toContain(state);
      if (state === "denied" || state === "not_determined") {
        expect(run(binary, "post", "--id", "probe", "--title", "躬行", "--body", "测试").exitCode).toBe(
          state === "denied" ? 3 : 4,
        );
      }
    } finally {
      listener.stop(true);
      rmSync(socketDir, { recursive: true, force: true });
    }
  });
}
