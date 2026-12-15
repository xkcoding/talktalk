import { realpathSync } from "node:fs";
import { dirname } from "node:path";

import { systemPorts, type Scheduler } from "../kernel/ports.ts";
import { startLaneProxy } from "../lanes/proxy/proxy.ts";
import { denialSummary, type SandboxRun, type SandboxInput } from "./runner.ts";

function pathLiteral(path: string) {
  if (path === "/" || !path.startsWith("/") || realpathSync(path) !== path || /["\\\r\n\0]/.test(path))
    throw Error("Unsafe sandbox path");
  return JSON.stringify(path);
}
function profile(
  { dir, temp, gitAccess }: SandboxInput,
  control: string,
  tools: readonly string[],
  tag: string,
  port?: number,
) {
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
    '(deny default (with message "' + tag + '"))',
    // The shell probes these on startup even for a no-op. Still deny both.
    '(deny file-read* (literal "/dev/dtracehelper") (literal "/dev/tty") (with no-report))',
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
    "(deny file-read* file-write* (subpath " + pathLiteral(control) + ') (with message "' + tag + '"))',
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

// Query only kernel Seatbelt reports for this invocation, including descendants.
// Unified logging can omit events. An unavailable report never proves a denial.
// Discard the messages themselves: paths may contain sensitive candidate data.
function showLog(tag: string, started: number) {
  const predicate =
    'processID == 0 AND subsystem == "com.apple.sandbox.reporting" AND category == "violation" AND eventMessage CONTAINS "' +
    tag +
    '"';
  return Bun.spawn(["/usr/bin/log", "show", "--style", "ndjson", "--start", "@" + started, "--predicate", predicate], {
    cwd: "/",
    env: { PATH: "/usr/bin:/bin" },
    stdin: "ignore",
    stderr: "ignore",
    stdout: "pipe",
    timeout: 3000,
    killSignal: "SIGKILL",
  });
}
type Needs = { git: string; temp: string; proxyPort?: number | undefined };
type Log = Pick<ReturnType<typeof showLog>, "stdout" | "exited" | "signalCode">;
function required(operation: string, target: string, needs: Needs) {
  if (operation === "file-read-data") return target === needs.git || target === needs.temp;
  return (
    operation === "network-outbound" &&
    needs.proxyPort !== undefined &&
    target === "remote:127.0.0.1:" + needs.proxyPort
  );
}

export async function denialReport(open: () => Log, tag: string, needs: Needs, proxyDenials = 0) {
  try {
    const { denials, infrastructure } = await readReport(open(), tag, needs);
    return { ...denialSummary(denials + proxyDenials), infrastructure };
  } catch {
    // A failed query proves neither a zero count nor an infrastructure denial.
    return { ...denialSummary(proxyDenials, true), infrastructure: false };
  }
}
async function readReport(log: Log, tag: string, needs: Needs) {
  let denials = 0,
    infrastructure = false;
  const reader = log.stdout.pipeThrough(new TextDecoderStream()).getReader();
  let pending = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    const lines = (pending + value).split("\n");
    pending = lines.pop() ?? "";
    for (const line of lines) {
      if (!line) continue;
      const event: unknown = JSON.parse(line);
      if (!event || typeof event !== "object" || !("eventMessage" in event) || typeof event.eventMessage !== "string")
        continue;
      const message = event.eventMessage;
      if (!message.endsWith("\n" + tag)) continue;
      const match =
        /^Sandbox: [^()\n]+\(\d+\) deny\(\d+\) (file-read-data|file-write[^ ]*|network-outbound) (.*)$/.exec(
          message.slice(0, -tag.length - 1),
        );
      if (!match) continue;
      denials++;
      infrastructure ||= required(match[1] ?? "", match[2] ?? "", needs);
    }
  }
  if ((await log.exited) !== 0 || log.signalCode || pending.trim()) throw Error("Incomplete sandbox report");
  return { denials, infrastructure };
}

// The only network grant lasts for prepare and is the C7 CONNECT proxy.
// Count observed refusals only. Seatbelt does not expose silent denials here.
export function seatbelt(control: string, scheduler: Scheduler, tools: readonly string[] = []): SandboxRun {
  const { clock, ids } = systemPorts();
  const resolved = Bun.spawnSync(["/usr/bin/xcrun", "--find", "git"], { env: { PATH: "/usr/bin:/bin" }, cwd: "/" });
  if (!resolved.success) throw Error("Developer Git unavailable");
  const git = realpathSync(resolved.stdout.toString().trim());
  const gitBin = dirname(git);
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
      const tag = "ttverify" + ids.next();
      const started = Math.floor(clock.wallMs() / 1000);
      const policy = profile(input, control, [...tools, gitBin], tag, proxy?.port);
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
      try {
        input.onStart?.(child.pid);
      } catch (error) {
        stop();
        throw error;
      }
      input.signal.addEventListener("abort", stop, { once: true });
      const [code, out, err] = await Promise.all([child.exited, bounded(child.stdout), bounded(child.stderr)]).finally(
        () => {
          input.signal.removeEventListener("abort", stop);
          stop();
        },
      );
      input.onExit?.();
      const report = await denialReport(
        () => showLog(tag, started),
        tag,
        {
          git,
          temp: input.temp,
          proxyPort: proxy?.port,
        },
        denials,
      );
      return { exit: child.signalCode ? null : code, output: out + err, ...report };
    } finally {
      proxy?.stop();
    }
  };
}
