// The `tt` subcommand (wired into `main.ts` by daemon-lifecycle, C6): reads TT_SOCKET,
// TT_TASK_ID, TT_ATTEMPT_ID and TT_GENERATION, sends one call to the lane's tt.sock and prints the
// result. Exit codes: 0 done, 2 usage, 3 refused, 4 lane closed or unreachable, 5 ask timed out,
// 6 failed. It holds no capability beyond the socket path its lane's profile lets it reach.
import {
  FRAME_LIMITS,
  FrameDecoder,
  isIdOf,
  newId,
  parseFrame,
  PROTOCOL_VERSION,
  TtReply,
  type IdSource,
  type Infer,
  type Scheduler,
} from "@talktalk/protocol";

import { systemPorts } from "../kernel/ports.ts";
import { parseTtArgs, USAGE, type TtCommand } from "./args.ts";

export const EXIT = { ok: 0, usage: 2, refused: 3, closed: 4, timeout: 5, failed: 6 } as const;

const REFUSED = new Set(["not_permitted", "stale_generation", "lane_mismatch", "invalid_args"]);
/** Connection and frame time bound for report and artifact calls (ask uses its own timeout). */
const CALL_BOUND_MS = 30_000;

export interface TtIo {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  readonly ids: IdSource;
  readonly scheduler: Scheduler;
}

type Reply = Infer<typeof TtReply>;

/** One call: connect, send, wait for the reply; `closed` when the socket is gone, `timeout` after `ms`. */
function call(socket: string, frame: object, ms: number, scheduler: Scheduler): Promise<Reply | "closed" | "timeout"> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (result: Reply | "closed" | "timeout") => {
      if (done) return;
      done = true;
      cancel();
      resolve(result);
    };
    const cancel = scheduler.after(ms, () => finish("timeout"));
    const decoder = new FrameDecoder(FRAME_LIMITS.tt);
    Bun.connect({
      unix: socket,
      socket: {
        open: (conn) => void conn.write(`${JSON.stringify(frame)}\n`),
        data(conn, chunk) {
          for (const event of decoder.push(chunk)) {
            const parsed = event.kind === "line" ? parseFrame(TtReply, event.line) : undefined;
            finish(parsed?.ok === true ? parsed.frame : "closed");
            conn.end();
          }
        },
        close: () => finish("closed"),
        error: () => finish("closed"),
      },
    }).catch(() => finish("closed"));
  });
}

function print(command: TtCommand, value: unknown, io: TtIo): void {
  if (command.op === "ask" && typeof value === "object" && value !== null) {
    const answer: unknown = Reflect.get(value, "answer");
    const option: unknown = typeof answer === "object" && answer !== null ? Reflect.get(answer, "optionId") : undefined;
    const text: unknown = typeof answer === "object" && answer !== null ? Reflect.get(answer, "text") : undefined;
    io.stdout(`${typeof option === "string" ? option : typeof text === "string" ? text : ""}\n`);
    return;
  }
  io.stdout(`${JSON.stringify(value ?? null)}\n`);
}

export async function ttMain(argv: readonly string[], io: TtIo): Promise<number> {
  const command = parseTtArgs(argv);
  if ("error" in command) {
    io.stderr(`tt: ${command.error}\n${USAGE}\n`);
    return EXIT.usage;
  }
  const { TT_SOCKET: socket, TT_TASK_ID: taskId, TT_ATTEMPT_ID: attemptId, TT_GENERATION: generation } = io.env;
  if (
    socket === undefined ||
    !isIdOf("task", taskId) ||
    !isIdOf("attempt", attemptId) ||
    !/^[1-9]\d*$/.test(generation ?? "")
  ) {
    io.stderr("tt: run inside a talktalk lane (TT_SOCKET, TT_TASK_ID, TT_ATTEMPT_ID, TT_GENERATION)\n");
    return EXIT.usage;
  }
  const frame = {
    type: "tt.call",
    protocolVersion: PROTOCOL_VERSION,
    callId: newId("call", io.ids),
    taskId,
    attemptId,
    generation: Number(generation),
    op: command.op,
    args: command.args,
  };
  const bound = command.op === "ask" ? command.args.timeoutMs : CALL_BOUND_MS;
  const reply = await call(socket, frame, bound, io.scheduler);
  if (reply === "timeout") {
    io.stderr(
      command.op === "ask"
        ? "tt: no answer before the timeout; the answer is kept for a later ask\n"
        : "tt: timed out\n",
    );
    return command.op === "ask" ? EXIT.timeout : EXIT.failed;
  }
  if (reply === "closed") {
    io.stderr("tt: lane closed (tt.sock is not reachable)\n");
    return EXIT.closed;
  }
  if (reply.ok) {
    print(command, reply.value, io);
    return EXIT.ok;
  }
  const code = reply.error?.code ?? "internal";
  io.stderr(`tt: ${code}: ${reply.error?.message ?? ""}\n`);
  return code === "lane_closed" ? EXIT.closed : REFUSED.has(code) ? EXIT.refused : EXIT.failed;
}

/** `talktalk-core tt …`: the process entry C6 wires; exits with ttMain's code. */
export async function ttCommand(argv: readonly string[]): Promise<never> {
  const ports = systemPorts();
  const code = await ttMain(argv, {
    env: process.env,
    stdout: (text) => void process.stdout.write(text),
    stderr: (text) => void process.stderr.write(text),
    ids: ports.ids,
    scheduler: ports.scheduler,
  });
  process.exit(code);
}
