import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { CoreFrame, PROTOCOL_VERSION, isPlainObject } from "@talktalk/protocol";

import { fakePorts } from "../kernel/fakes.ts";
import { endpointPath } from "../transport/bind.ts";
import { UnixClient } from "../transport/testing/client.ts";

const repo = path.resolve(import.meta.dir, "../../../..");
const binary = path.join(repo, "apps/core/dist/talktalk-core");
export function compileCore() {
  const result = Bun.spawnSync([process.execPath, "run", "--cwd=apps/core", "build"], {
    cwd: repo,
    env: { ...process.env },
  });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return binary;
}

/** Keep the owner socket on a real path. /tmp resolves to /private/tmp on macOS. */
export function shortRoot(preferred = process.env["TT_TEST_SOCKET_ROOT"], fallbacks = [os.tmpdir(), "/tmp"]) {
  const failures: string[] = [];
  for (const base of [preferred, ...fallbacks]) {
    if (!base) continue;
    try {
      const prefix = path.join(fs.realpathSync(base), ".dm");
      // Validate the exact six-byte mkdtemp suffix before creating anything.
      endpointPath(prefix + "XXXXXX", "owner");
      return fs.mkdtempSync(prefix);
    } catch (error) {
      const code = error instanceof Error && "code" in error ? String(error.code) : "unknown";
      failures.push(`${base} (${code})`);
    }
  }
  throw new Error(`no daemon root keeps run/core.sock under 104 bytes: ${failures.join(" | ")}`);
}

export function launch(root: string, program: string) {
  const ready = Promise.withResolvers<void>();
  const child = Bun.spawn([program, "serve"], {
    env: { HOME: root, TALKTALK_CONTROL_DIR: root, PATH: "/usr/bin:/bin" },
    ipc(message) {
      if (isPlainObject(message) && message["type"] === "ready") ready.resolve();
    },
    stderr: "ignore",
    onExit(_proc, code) {
      ready.reject(new Error("early exit " + String(code)));
    },
  });
  return { child, ready: ready.promise };
}

// The supervisor is fake. Each boot, crash, kernel lock and socket is real.
export class Service {
  readonly root = shortRoot();
  readonly program = path.join(this.root, "core");
  #current: ReturnType<typeof launch> | undefined;
  #running = false;
  #repair = Promise.withResolvers<void>();
  async install() {
    fs.linkSync(binary, this.program);
    await this.restart();
  }
  async restart() {
    const boot = launch(this.root, this.program);
    this.#current = boot;
    await boot.ready;
    this.#running = true;
    const repair = this.#repair;
    void boot.child.exited.then((code) => {
      if (!this.#running || code === 0 || this.#current !== boot) return undefined;
      this.#repair = Promise.withResolvers<void>();
      return this.restart().then(repair.resolve, repair.reject);
    });
  }
  get pid() {
    return this.#current?.child.pid;
  }
  crash() {
    const repaired = this.#repair.promise;
    this.#current?.child.kill("SIGKILL");
    return repaired;
  }
  async stop() {
    this.#running = false;
    const child = this.#current?.child;
    if (!child) return;
    child.kill("SIGTERM");
    if ((await child.exited) !== 0) throw new Error("unclean stop");
  }
  async update() {
    const next = path.join(this.root, "next");
    const built = Bun.spawnSync(
      [
        process.execPath,
        "build",
        "--compile",
        "apps/core/src/main.ts",
        "--define",
        'TALKTALK_BUILD_VERSION="0.3.0"',
        "--outfile",
        next,
      ],
      { cwd: repo, env: { ...process.env } },
    );
    if (built.exitCode !== 0) throw new Error(built.stderr.toString());
    fs.renameSync(next, this.program);
    await this.stop();
    await this.restart();
  }
  async close() {
    this.#running = false;
    const child = this.#current?.child;
    if (child && child.exitCode === null) {
      child.kill("SIGKILL");
      await child.exited;
    }
    fs.rmSync(this.root, { recursive: true, force: true });
  }
}

export async function connect(root: string) {
  const run = path.join(root, "run");
  const client = new UnixClient(path.join(run, "core.sock"));
  await client.ready;
  client.send({
    type: "hello",
    client: { kind: "shell", version: "0.1.0" },
    mode: "full",
    protocolVersion: PROTOCOL_VERSION,
    token: fs.readFileSync(path.join(run, "owner.token"), "utf8"),
  });
  await client.take(1);
  const welcome = CoreFrame.decode(client.frames[0]);
  if (!welcome.ok || welcome.value.type !== "welcome") throw new Error("no welcome");
  client.send({ type: "subscribe", subscriptionId: fakePorts(4).ids.id("sub"), topics: ["tasks"] });
  await client.take(2);
  const snapshot = CoreFrame.decode(client.frames[1]);
  if (!snapshot.ok || snapshot.value.type !== "snapshot" || !snapshot.value.chunk.last)
    throw new Error("incomplete snapshot");
  return { client, welcome: welcome.value, snapshot: snapshot.value };
}
