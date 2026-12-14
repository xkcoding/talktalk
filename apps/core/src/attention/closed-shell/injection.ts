// CLI only. Keep the owner's signed bundle and notification grant intact.
// Use real codesign checks, filesystem lookups, subprocess exits and deadlines.
// Substitute only the response to status and the process launched for post.
import assert from "node:assert/strict";

import { ClosedShellPoster, nativeRunner, POST_BOUND_MS, type Runner } from "./poster.ts";

export function processFixture(execPath: string) {
  const calls: { argv: string[] }[] = [];
  const control = { checks: 0, kills: 0, code: 0, missing: false, hang: false };
  let pending: ReturnType<Runner["spawn"]> | undefined;
  const runner: Runner = {
    fingerprint(files) {
      control.checks++;
      if (control.missing) {
        const binary = files[0];
        assert.ok(binary);
        return nativeRunner.fingerprint([binary + ".missing"]);
      }
      return nativeRunner.fingerprint(files);
    },
    spawn(argv, env) {
      calls.push({ argv });
      if (argv[0] === "/usr/bin/codesign") return nativeRunner.spawn(argv, env);
      if (argv[1] === "status") return nativeRunner.spawn(["/bin/echo", "authorized"], env);
      assert.equal(argv[1], "post");
      const command = control.hang
        ? ["/bin/sleep", String(POST_BOUND_MS / 1000 + 5)]
        : [process.execPath, "-e", "process.exit(" + control.code + ")"];
      const child = nativeRunner.spawn(command, env);
      pending = child;
      return {
        done: child.done,
        kill() {
          control.kills++;
          child.kill();
        },
      };
    },
  };
  const poster = new ClosedShellPoster({ runner, execPath, log: () => {} });
  return {
    poster,
    control,
    calls,
    posts: () => calls.filter((c) => c.argv[1] === "post"),
    async finish() {
      if (control.missing) {
        assert.equal(pending, undefined);
        return { spawned: false };
      }
      assert.ok(pending?.pid);
      const { code } = await pending.done;
      if (control.hang) {
        assert.notEqual(code, 0, "hung child exited normally");
        assert.equal(control.kills, 1);
      } else assert.equal(code, control.code);
      return { spawned: true, code, reaped: true };
    },
  };
}
