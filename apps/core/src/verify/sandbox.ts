import { realpathSync } from "node:fs";
import { dirname } from "node:path";

import type { Scheduler } from "../kernel/ports.ts";
import { startLaneProxy } from "../lanes/proxy/proxy.ts";
import type { SandboxRun, SandboxInput } from "./runner.ts";

function pathLiteral(path: string) {
  if (path === "/" || !path.startsWith("/") || realpathSync(path) !== path || /["\\\r\n\0]/.test(path))
    throw Error("Unsafe sandbox path");
  return JSON.stringify(path);
}
function profile({ dir, temp, gitAccess }: SandboxInput, control: string, tools: readonly string[], port?: number) {
  const metadata = gitAccess ? [gitAccess.metadata, gitAccess.objects] : [];
  const paths = [dir, temp, ...tools, ...metadata];
  if (paths.some((p) => control === p || control.startsWith(p + "/") || p.startsWith(control + "/")))
    throw Error("Overlapping sandbox roots");
  const write = [dir, temp].map((p) => "(subpath " + pathLiteral(p) + ")").join(" ");
  const read = [
    "/bin",
    "/usr",
    "/sbin",
    "/System",
    "/Library/Developer/CommandLineTools",
    "/opt/homebrew/Cellar",
    "/opt/homebrew/bin",
    "/private/etc",
    "/private/var/db/timezone",
    "/private/var/select/sh",
  ].map((p) => "(subpath " + JSON.stringify(p) + ")");
  return [
    "(version 1)",
    "(deny default)",
    "(allow process-exec process-fork sysctl-read)",
    "(allow signal process-info* (target same-sandbox))",
    '(allow file-read* (literal "/") (literal "/dev/random") (literal "/dev/urandom"))',
    '(allow file-read* file-write* (literal "/dev/null"))',
    "(allow file-read-metadata " + paths.map((p) => "(path-ancestors " + pathLiteral(p) + ")").join(" ") + ")",
    "(allow file-read* file-map-executable " +
      read.join(" ") +
      " " +
      tools.map((p) => "(subpath " + pathLiteral(p) + ")").join(" ") +
      " " +
      write +
      ")",
    ...metadata.map((p) => "(allow file-read* (subpath " + pathLiteral(p) + "))"),
    "(allow file-write* " + write + ")",
    port ? '(allow network-outbound (remote ip "localhost:' + port + '"))' : "",
    "(deny file-read* file-write* (subpath " + pathLiteral(control) + "))",
  ].join("\n");
}

async function bounded(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size <= 480000) chunks.push(value);
  }
  return size > 480000 ? "[oversized output withheld]" : Buffer.concat(chunks).toString();
}

// The only network grant lasts for prepare and is the C7 CONNECT proxy.
// Count observed refusals only. Seatbelt does not expose silent denials here.
export function seatbelt(control: string, scheduler: Scheduler, tools: readonly string[] = []): SandboxRun {
  const resolved = Bun.spawnSync(["/usr/bin/xcrun", "--find", "git"], { env: { PATH: "/usr/bin:/bin" }, cwd: "/" });
  if (!resolved.success) throw Error("Developer Git unavailable");
  const gitBin = dirname(realpathSync(resolved.stdout.toString().trim()));
  return async (input) => {
    input.signal.throwIfAborted();
    let denials = 0;
    const proxy =
      input.phase === "prepare" && input.registries.length
        ? startLaneProxy({
            allow: input.registries,
            scheduler,
            log: (entry) => {
              if (entry.decision !== "allow") denials++;
            },
          })
        : undefined;
    try {
      const policy = profile(input, control, [...tools, gitBin], proxy?.port);
      const env: Record<string, string> = { ...input.env, PATH: gitBin + ":" + input.env["PATH"] };
      if (input.gitAccess)
        Object.assign(env, {
          GIT_DIR: input.gitAccess.metadata,
          GIT_WORK_TREE: input.dir,
          GIT_OBJECT_DIRECTORY: input.gitAccess.objects,
          GIT_ATTR_NOSYSTEM: "1",
          GIT_OPTIONAL_LOCKS: "0",
          GIT_NO_REPLACE_OBJECTS: "1",
        });
      if (proxy) env["HTTPS_PROXY"] = env["https_proxy"] = "http://127.0.0.1:" + proxy.port;
      const child = Bun.spawn(["/usr/bin/sandbox-exec", "-p", policy, ...input.argv], {
        env,
        cwd: input.dir,
        detached: true,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
      const stop = () => {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch (error) {
          if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
        }
      };
      input.signal.addEventListener("abort", stop, { once: true });
      try {
        const [code, out, err] = await Promise.all([child.exited, bounded(child.stdout), bounded(child.stderr)]);
        const output = out + err;
        denials += (output.match(/operation not permitted|permission denied/gi) ?? []).length;
        const exit = child.signalCode || err.startsWith("sandbox-exec:") ? null : code;
        return { exit, output, denials };
      } finally {
        input.signal.removeEventListener("abort", stop);
        stop();
      }
    } finally {
      proxy?.stop();
    }
  };
}
