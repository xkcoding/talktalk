import { realpathSync, statSync } from "node:fs";
import path from "node:path";

import { systemPorts, type Ports } from "../../kernel/ports.ts";
import type { NotificationPermission, NotificationPoster, PostResult } from "../poster.ts";

export const POST_BOUND_MS = 3000;
const codesign = "/usr/bin/codesign";
const identifier = "dev.talktalk.shell";
type Content = Parameters<NotificationPoster["post"]>[0];
type Output = { code: number; stdout: string; stderr: string };
type Child = { pid?: number; done: Promise<Output>; kill(): void };

export interface Runner {
  fingerprint(files: string[]): string;
  spawn(argv: string[], env: Record<string, string>): Child;
}

export const nativeRunner: Runner = {
  fingerprint(files) {
    return files
      .map((file) => {
        if (realpathSync(file) !== file) throw new Error("unexpected symlink");
        const stat = statSync(file, { bigint: true });
        if (!stat.isFile()) throw new Error("expected a file");
        return [stat.dev, stat.ino, stat.ctimeNs, stat.size].join(":");
      })
      .join("/");
  },
  spawn(argv, env) {
    const child = Bun.spawn(argv, { env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    return {
      pid: child.pid,
      done: Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]).then(
        ([code, stdout, stderr]) => ({ code, stdout, stderr }),
      ),
      kill: () => child.kill("SIGKILL"),
    };
  },
};

function signer(details: string, expected: string): string | undefined {
  const lines = details.split("\n");
  if (!lines.includes("Identifier=" + expected)) return undefined;
  if (lines.includes("Signature=adhoc")) return "adhoc";
  const team = lines.find((line) => /^TeamIdentifier=[A-Z0-9]+$/.test(line));
  return team ?? lines.find((line) => /^Authority=.+/.test(line));
}

const verified = new WeakMap<Runner, Map<string, Promise<boolean>>>();
const timeout = Symbol("timeout");

export class ClosedShellPoster implements NotificationPoster {
  readonly #runner: Runner;
  readonly #ports: Pick<Ports, "clock" | "scheduler">;
  readonly #app: string;
  readonly #bundle: string;
  readonly #binary: string;
  readonly #log: (reason: string) => void;
  readonly #available = new Set<() => void>();
  #missing = false;
  constructor(
    options: {
      execPath?: string;
      runner?: Runner;
      ports?: Pick<Ports, "clock" | "scheduler">;
      log?: (reason: string) => void;
    } = {},
  ) {
    const exe = options.execPath ?? process.execPath;
    this.#app = path.dirname(path.dirname(path.dirname(exe)));
    if (
      !path.isAbsolute(exe) ||
      !this.#app.endsWith(".app") ||
      exe !== path.join(this.#app, "Contents/MacOS/talktalk-core")
    )
      this.#app = "";
    this.#bundle = path.join(this.#app, "Contents/Helpers/Notifier.app");
    this.#binary = path.join(this.#bundle, "Contents/MacOS/notifier");
    this.#runner = options.runner ?? nativeRunner;
    this.#ports = options.ports ?? systemPorts();
    this.#log = options.log ?? ((reason) => console.warn("notifier", reason));
  }

  subscribeAvailable(listener: () => void) {
    this.#available.add(listener);
    return () => {
      this.#available.delete(listener);
    };
  }

  async #run(argv: string[], deadline: number): Promise<Output> {
    const remaining = deadline - this.#ports.clock.monotonicMs();
    if (remaining <= 0) throw timeout;
    const child = this.#runner.spawn(argv, {});
    let cancel: (() => void) | undefined;
    const bound = new Promise<never>((_, reject) => {
      cancel = this.#ports.scheduler.after(remaining, () => {
        reject(timeout);
        child.kill();
      });
    });
    try {
      return await Promise.race([child.done, bound]);
    } finally {
      cancel?.();
    }
  }

  async #verify(deadline: number) {
    // Validate the outer seal too: matching ad hoc labels alone prove no relationship.
    const seal = await this.#run([codesign, "--verify", "--strict", "--deep", this.#app], deadline);
    if (seal.code !== 0) return false;
    const details = await Promise.all(
      [this.#app, this.#bundle].map((file) => this.#run([codesign, "-dv", "--verbose=2", file], deadline)),
    );
    const [app, helper] = details;
    if (app?.code !== 0 || helper?.code !== 0) return false;
    const identity = signer(app.stderr, identifier);
    return identity !== undefined && identity === signer(helper.stderr, identifier + ".notifier");
  }

  async #exec(args: string[]): Promise<Output | "poster_unavailable" | "poster_timeout"> {
    const deadline = this.#ports.clock.monotonicMs() + POST_BOUND_MS;
    let result: Output;
    try {
      if (!this.#app) throw new Error("outside bundle");
      const fingerprint = this.#runner.fingerprint([
        this.#binary,
        path.join(this.#bundle, "Contents/Info.plist"),
        path.join(this.#app, "Contents/Info.plist"),
        path.join(this.#app, "Contents/_CodeSignature/CodeResources"),
      ]);
      const cache = verified.get(this.#runner) ?? new Map<string, Promise<boolean>>();
      verified.set(this.#runner, cache);
      const key = this.#binary + ":" + fingerprint;
      let check = cache.get(key);
      if (!check) {
        check = this.#verify(deadline).catch((error: unknown) => {
          // A transient tool failure must not poison all future status observations.
          cache.delete(key);
          throw error;
        });
        cache.set(key, check);
      }
      if (!(await check)) throw new Error("identity");
      result = await this.#run([this.#binary, ...args], deadline);
    } catch (error) {
      if (error === timeout) {
        this.#log("poster_timeout");
        return "poster_timeout";
      }
      this.#missing = true;
      this.#log("poster_unavailable");
      return "poster_unavailable";
    }
    if (this.#missing) {
      this.#missing = false;
      for (const listener of this.#available) {
        try {
          listener();
        } catch {
          this.#log("availability listener failed");
        }
      }
    }
    return result;
  }

  async post({ identifier: id, title, body }: Content): Promise<PostResult> {
    // A malformed candidate must never trigger a helper recovery event.
    if ([id, title, body].some((arg) => /[\p{Cc}\p{Cf}]/u.test(arg))) return "invalid_content";
    const result = await this.#exec(["post", "--id", id, "--title", title, "--body", body]);
    if (typeof result === "string") return result;
    switch (result.code) {
      case 0:
        return "posted";
      case 3:
        return "permission_denied";
      case 4:
        return "permission_not_determined";
      default:
        this.#log("post exit " + result.code);
        return "failed";
    }
  }

  async status(): Promise<NotificationPermission> {
    const result = await this.#exec(["status"]);
    if (typeof result === "string") return "unknown";
    const word = result.stdout.replace(/\n$/, "");
    if (
      result.code === 0 &&
      (word === "authorized" || word === "provisional" || word === "denied" || word === "not_determined")
    )
      return word;
    this.#log("invalid status, exit " + result.code);
    return "unknown";
  }
}
