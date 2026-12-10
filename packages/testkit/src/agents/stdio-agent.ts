// Stdio fake agent: a local Bun child that runs one script with ScriptEngine. It never opens a
// file, a socket or another process; it only reads stdin and writes stdout. Handshake:
//   parent → child  {"$fake":"load","script":…,"chunkSize"?:n}   then client lines
//   child → parent  agent lines, plus {"$fake":"delay","ms"} / {"$fake":"redeliver","offset"} /
//                   {"$fake":"fail","failure"}; the parent answers a delay with {"$fake":"tick"}.
// Delays wait for the parent's virtual scheduler, never for a timer.
import { FRAME_LIMITS, FrameDecoder } from "../../../../packages/protocol/src/index.ts";
import { ScriptEngine } from "./engine.ts";
import { CONTROL_KEY, isObj, parseScript, validateScript } from "./script.ts";

/** Path of this entrypoint, for the parent's spawn. */
export const STDIO_AGENT_ENTRY = import.meta.path;

type Control = Readonly<Record<string, unknown>>;

/** Parses a harness control frame; `undefined` for anything else (agent or client lines). */
export function parseControl(line: string): Control | undefined {
  if (!line.startsWith(`{"${CONTROL_KEY}"`)) return undefined;
  try {
    const value: unknown = JSON.parse(line);
    return isObj(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

export const controlLine = (control: Control): string => `${JSON.stringify(control)}\n`;

async function main(): Promise<void> {
  const out = Bun.stdout.writer();
  const encoder = new TextEncoder();
  let chunkSize = 0;
  const write = (text: string): void => {
    const bytes = encoder.encode(text);
    const size = chunkSize > 0 ? chunkSize : bytes.length;
    for (let at = 0; at < bytes.length; at += size) {
      void out.write(bytes.subarray(at, at + size));
      void out.flush();
    }
  };
  let engine: ScriptEngine | undefined;
  let resume: (() => void) | undefined;
  let exiting = false;

  const exit = async (code: number | null, signal: string | null): Promise<void> => {
    exiting = true;
    await out.flush();
    await out.end();
    if (signal !== null) process.kill(process.pid, signal);
    process.exit(code ?? 0);
  };

  const load = (control: Control): void => {
    const script = parseScript(control["script"]);
    const problems = script === undefined ? ["not a script"] : validateScript(script);
    if (script === undefined || problems.length > 0) throw new Error(`invalid script: ${problems.join("; ")}`);
    chunkSize = typeof control["chunkSize"] === "number" ? control["chunkSize"] : 0;
    engine = new ScriptEngine(script, {
      line: (text) => write(`${text}\n`),
      redeliver: (offset) => write(controlLine({ [CONTROL_KEY]: "redeliver", offset })),
      delay: (ms, next) => {
        resume = next;
        write(controlLine({ [CONTROL_KEY]: "delay", ms }));
      },
      exit: (code, signal) => void exit(code, signal),
      fail: (failure) => write(controlLine({ [CONTROL_KEY]: "fail", failure })),
    });
    engine.start();
  };

  const decoder = new FrameDecoder(FRAME_LIMITS.lane);
  for await (const chunk of Bun.stdin.stream()) {
    for (const event of decoder.push(chunk)) {
      if (exiting) return;
      if (event.kind === "error") throw new Error(event.error.message);
      const control = parseControl(event.line);
      if (control?.[CONTROL_KEY] === "load") load(control);
      else if (control?.[CONTROL_KEY] === "tick") {
        const next = resume;
        resume = undefined;
        next?.();
      } else engine?.receive(event.line);
    }
  }
  if (!exiting) engine?.close();
  if (!exiting) await exit(0, null);
}

if (import.meta.main) await main();
