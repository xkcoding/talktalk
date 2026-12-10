// Fake transports: the agent engine in this process, or the stdio fake child. Both assign journal
// offsets to agent lines in arrival order (as the lane host's journal does) and report the exit.
import path from "node:path";

import { FRAME_LIMITS, FrameDecoder, type LaneId } from "../../../../packages/protocol/src/index.ts";
import { isolation } from "../index.ts";
import type { SourceRef } from "./contract.ts";
import { ScriptEngine } from "./engine.ts";
import { VirtualScheduler } from "./ports.ts";
import { CONTROL_KEY, parseFailure, type Script, type ScriptFailure } from "./script.ts";
import { controlLine, parseControl, STDIO_AGENT_ENTRY } from "./stdio-agent.ts";

interface TransportSink {
  line(text: string, source: SourceRef): void;
  /** Agent bytes that are not a line (bad UTF-8, too large, unterminated at EOF), at their offset. */
  malformed(detail: string, source: SourceRef): void;
  exit(code: number | null, signal: string | null): void;
}

export interface Transport {
  /** Agent-side failures (mismatched or unexpected client lines, unfinished script). */
  readonly failures: ScriptFailure[];
  start(): void;
  /** One client line (without newline). */
  deliver(line: string): void;
  /** Resolves when at least `count` agent lines arrived, or the agent exited. */
  whenReceived(count: number): Promise<void>;
  /** Closes the client side; resolves once the exit was reported. */
  close(): Promise<void>;
  /** Resolves once the exit was reported. */
  readonly exited: Promise<void>;
}

export interface TransportOptions {
  readonly script: Script;
  readonly scheduler: VirtualScheduler;
  readonly laneId: LaneId;
  readonly connEpoch: number;
  readonly sink: TransportSink;
}

abstract class JournalTransport implements Transport {
  readonly failures: ScriptFailure[] = [];
  readonly exited: Promise<void>;
  protected readonly options: TransportOptions;
  readonly #lines: string[] = [];
  #waiters: { readonly count: number; readonly resolve: () => void }[] = [];
  #markExited!: () => void;
  #ended = false;

  constructor(options: TransportOptions) {
    this.options = options;
    this.exited = new Promise((resolve) => {
      this.#markExited = resolve;
    });
  }

  abstract start(): void;
  abstract deliver(line: string): void;
  abstract close(): Promise<void>;

  #source(journalOffset: number): SourceRef {
    return { kind: "journal", laneId: this.options.laneId, connEpoch: this.options.connEpoch, journalOffset };
  }

  protected agentLine(text: string): void {
    const offset = this.#lines.push(text) - 1;
    this.options.sink.line(text, this.#source(offset));
    const ready = this.#waiters.filter((waiter) => waiter.count <= this.#lines.length);
    this.#waiters = this.#waiters.filter((waiter) => !ready.includes(waiter));
    for (const waiter of ready) waiter.resolve();
  }

  /** Malformed agent bytes take a journal offset like a line; replaying them stays malformed. */
  protected agentMalformed(detail: string): void {
    const offset = this.#lines.push("") - 1;
    this.options.sink.malformed(detail, this.#source(offset));
  }

  /** A journal replay of an earlier line: same text, same offset. */
  protected redeliver(offset: number): void {
    const text = this.#lines[offset];
    if (text !== undefined) this.options.sink.line(text, this.#source(offset));
  }

  protected agentExit(code: number | null, signal: string | null): void {
    this.#ended = true;
    this.options.sink.exit(code, signal);
    for (const waiter of this.#waiters.splice(0)) waiter.resolve();
    this.#markExited();
  }

  whenReceived(count: number): Promise<void> {
    if (this.#ended || this.#lines.length >= count) return Promise.resolve();
    return new Promise((resolve) => this.#waiters.push({ count, resolve }));
  }
}

/** In-process mode: no byte I/O; the engine calls straight into the session. */
export class InProcessTransport extends JournalTransport {
  readonly #engine: ScriptEngine;

  constructor(options: TransportOptions) {
    super(options);
    this.#engine = new ScriptEngine(options.script, {
      line: (text) => this.agentLine(text),
      redeliver: (offset) => this.redeliver(offset),
      delay: (ms, resume) => void options.scheduler.after(ms, resume),
      exit: (code, signal) => this.agentExit(code, signal),
      fail: (failure) => this.failures.push(failure),
    });
  }

  /**
   * The agent starts on a later macrotask, as a child process would: start() resolves before any
   * agent line, so callers must await readiness gates instead of relying on synchronous delivery.
   */
  start(): void {
    setImmediate(() => this.#engine.start());
  }

  deliver(line: string): void {
    this.#engine.receive(line);
  }

  close(): Promise<void> {
    this.#engine.close();
    return this.exited;
  }
}

/** Only these variables reach the stdio fake; HOME and TMPDIR are the isolation's temp dirs. */
function fakeAgentEnv(): Record<string, string> {
  const active = isolation();
  return { PATH: process.env["PATH"] ?? "", HOME: active.home, TMPDIR: active.tmp, TT_FAKE_AGENT: "1" };
}

/** Stdio mode: a local Bun child running the same engine, with framing, chunking and EOF. */
export class StdioTransport extends JournalTransport {
  readonly env = fakeAgentEnv();
  readonly #command: readonly string[];
  readonly #chunkSize: number;
  #process: Bun.Subprocess<"pipe", "pipe", "ignore"> | undefined;

  constructor(options: TransportOptions & { readonly chunkSize?: number; readonly command?: readonly string[] }) {
    super(options);
    this.#chunkSize = options.chunkSize ?? 0;
    this.#command = options.command ?? [process.execPath, STDIO_AGENT_ENTRY];
  }

  start(): void {
    const child = Bun.spawn([...this.#command], {
      cwd: path.dirname(STDIO_AGENT_ENTRY),
      env: this.env,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "ignore",
    });
    this.#process = child;
    this.#write(controlLine({ [CONTROL_KEY]: "load", script: this.options.script, chunkSize: this.#chunkSize }));
    void this.#read(child);
  }

  /** Feeds raw stdout bytes (exposed so framing can be tested with exact chunk boundaries). */
  readonly decoder = new FrameDecoder(FRAME_LIMITS.lane);

  #partial = false;
  #broken = false;

  push(chunk: Uint8Array): void {
    const lastNewline = chunk.lastIndexOf(0x0a);
    this.#partial = lastNewline === -1 ? this.#partial || chunk.length > 0 : lastNewline < chunk.length - 1;
    for (const event of this.decoder.push(chunk)) {
      if (event.kind === "error") {
        // Fatal for the stream (the decoder stops): reported as the agent's protocol error.
        this.#broken = true;
        this.agentMalformed(event.error.message);
        continue;
      }
      const control = parseControl(event.line);
      if (control === undefined) this.agentLine(event.line);
      else this.#control(control);
    }
  }

  #control(control: Readonly<Record<string, unknown>>): void {
    const kind = control[CONTROL_KEY];
    if (kind === "delay" && typeof control["ms"] === "number")
      this.options.scheduler.after(control["ms"], () => this.#write(controlLine({ [CONTROL_KEY]: "tick" })));
    else if (kind === "redeliver" && typeof control["offset"] === "number") this.redeliver(control["offset"]);
    else if (kind === "fail") {
      const failure = parseFailure(control["failure"]);
      if (failure !== undefined) this.failures.push(failure);
    }
  }

  /** The agent's stdout ended; bytes after the last newline are an unterminated line. */
  endOfStream(): void {
    if (this.#partial && !this.#broken) this.agentMalformed("unterminated final line at end of stream");
    this.#partial = false;
  }

  async #read(child: Bun.Subprocess<"pipe", "pipe", "ignore">): Promise<void> {
    for await (const chunk of child.stdout) this.push(chunk);
    this.endOfStream();
    await child.exited;
    const signal = typeof child.signalCode === "string" ? child.signalCode : null;
    this.agentExit(signal === null ? child.exitCode : null, signal);
  }

  #write(text: string): void {
    const stdin = this.#process?.stdin;
    if (stdin === undefined) return;
    try {
      void stdin.write(text);
      void stdin.flush();
    } catch {
      // The child is gone; its exit is reported by #read.
    }
  }

  deliver(line: string): void {
    this.#write(`${line}\n`);
  }

  async close(): Promise<void> {
    try {
      await this.#process?.stdin.end();
    } catch {
      // Already closed by the child's exit.
    }
    return this.exited;
  }
}
