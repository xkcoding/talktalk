// The agent side of a fake session. The same engine runs in-process and inside the stdio fake
// child, so both modes produce the same lines in the same order. It is reactive: it never reads a
// clock or sets a timer; `delay` hands control to the caller's scheduler through `io.delay`.
import { lineOffsets, type Frame, type Script, type ScriptFailure } from "./script.ts";

export interface EngineIo {
  /** One agent line (a JSON frame or a raw malformed line). */
  line(text: string): void;
  /** Re-deliver the earlier line at journal `offset`. */
  redeliver(offset: number): void;
  delay(ms: number, resume: () => void): void;
  exit(code: number | null, signal: string | null): void;
  fail(failure: ScriptFailure): void;
}

function sameFrame(expected: Frame, line: string): boolean {
  try {
    return Bun.deepEquals(JSON.parse(line), expected, true);
  } catch {
    return false;
  }
}

export class ScriptEngine {
  readonly #script: Script;
  readonly #io: EngineIo;
  readonly #offsets: Map<number, number>;
  readonly #inbox: string[] = [];
  #pc = 0;
  #waiting = false;
  #exited = false;
  #running = false;

  constructor(script: Script, io: EngineIo) {
    this.#script = script;
    this.#io = io;
    this.#offsets = lineOffsets(script);
  }

  start(): void {
    this.#run();
  }

  /** A line the client wrote. */
  receive(line: string): void {
    if (this.#exited) return;
    this.#inbox.push(line);
    this.#run();
  }

  /** The client closed its side: report an unfinished script, then exit 0. */
  close(): void {
    if (this.#exited) return;
    const next = this.#script.steps[this.#pc];
    if (next !== undefined) this.#io.fail({ kind: "not_exhausted", ordinal: next.ordinal });
    this.#exit(0, null);
  }

  #exit(code: number | null, signal: string | null): void {
    this.#exited = true;
    this.#io.exit(code, signal);
  }

  /** Runs steps until blocked; re-entrant calls (a listener reacting synchronously) only queue. */
  #run(): void {
    if (this.#running) return;
    this.#running = true;
    try {
      this.#loop();
    } finally {
      this.#running = false;
    }
  }

  #loop(): void {
    while (!this.#exited && !this.#waiting) {
      const step = this.#script.steps[this.#pc];
      if (step === undefined) {
        const extra = this.#inbox.shift();
        if (extra !== undefined) this.#io.fail({ kind: "unexpected_outbound", actual: extra });
        if (this.#inbox.length === 0) return;
        continue;
      }
      if (step.op === "expect") {
        const line = this.#inbox.shift();
        if (line === undefined) return;
        if (!sameFrame(step.frame, line)) {
          this.#io.fail({ kind: "outbound_mismatch", ordinal: step.ordinal, expected: step.frame, actual: line });
          this.#exit(3, null);
          return;
        }
        this.#pc += 1;
        continue;
      }
      this.#pc += 1;
      switch (step.op) {
        case "emit":
          this.#io.line(JSON.stringify(step.frame));
          break;
        case "raw":
          this.#io.line(step.text);
          break;
        case "redeliver":
          this.#io.redeliver(this.#offsets.get(step.of) ?? -1);
          break;
        case "delay":
          this.#waiting = true;
          this.#io.delay(step.ms, () => {
            this.#waiting = false;
            this.#run();
          });
          break;
        case "exit":
          this.#exit(step.code, step.signal ?? null);
          break;
      }
    }
  }
}
