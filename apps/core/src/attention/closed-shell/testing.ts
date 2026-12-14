import { fakePorts } from "../../kernel/fakes.ts";
import { ClosedShellPoster, type Runner } from "./poster.ts";

export function posterFixture(execPath = "/A B/talktalk.app/Contents/MacOS/talktalk-core") {
  const ports = fakePorts(7);
  const logs: string[] = [];
  const calls: { argv: string[]; env: Record<string, string> }[] = [];
  const control = {
    code: 0,
    word: "authorized",
    missing: false,
    seal: 0,
    signer: "Signature=adhoc",
    id: "dev.talktalk.shell.notifier",
    hang: false,
    kills: 0,
    checks: 0,
  };
  const runner: Runner = {
    fingerprint() {
      control.checks++;
      if (control.missing) throw new Error("missing");
      return "same";
    },
    spawn(argv, env) {
      calls.push({ argv, env });
      if (argv.some((arg) => arg.includes("\0"))) throw new TypeError("ERR_INVALID_ARG_VALUE");
      const signing = argv[0] === "/usr/bin/codesign";
      const nested = argv.at(-1)?.endsWith("Notifier.app");
      const stderr = nested
        ? "Identifier=" + control.id + "\n" + control.signer
        : "Identifier=dev.talktalk.shell\nSignature=adhoc";
      return {
        kill() {
          control.kills++;
        },
        done:
          !signing && control.hang
            ? new Promise(() => {})
            : Promise.resolve({
                code: signing ? control.seal : control.code,
                stdout: control.word + "\n",
                stderr,
              }),
      };
    },
  };
  const poster = new ClosedShellPoster({ execPath, ports, runner, log: (s) => logs.push(s) });
  return { poster, ports, control, logs, calls, posts: () => calls.filter((c) => c.argv[1] === "post") };
}
