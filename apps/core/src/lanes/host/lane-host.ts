// The lane host (design D1–D4; overview §2.6.1): owns the agent's stdio, journals every agent line
// and every core write before acting on it, forwards durable records to the core connection that
// holds the current lease, and relays fenced writes. It decides nothing and never restarts the
// agent on its own; it holds no owner token.
import {
  errorFrom,
  FRAME_LIMITS,
  FrameDecoder,
  parseFrame,
  PROTOCOL_VERSION,
  type LaneId,
  type ProtocolError,
} from "@talktalk/protocol";

import type { Clock, Scheduler } from "../../kernel/ports.ts";
import type { FramePort } from "../frames.ts";
import type { DurableJournal } from "../journal/durable.ts";
import { isMetaDetail, type JournalPayload, type JournalRecord } from "../journal/record.ts";
import { CoreFrame, type FrameOf } from "../wire.ts";
import type { AgentLauncher, AgentProcess, ExitStatus } from "./agent.ts";
import { WriteFence } from "./fence.ts";
import { NO_FORWARD_HOOKS, type ForwardHooks } from "./forward-hooks.ts";
import { Forwarder } from "./forwarder.ts";
import { LaneMembers, SWEEP_MS } from "./members.ts";
import { systemProcessTable, type ProcessTable } from "./tree.ts";

export interface LaneHostOptions {
  readonly laneId: LaneId;
  /** The per-lane host token, received at spawn; presented in every hello. */
  readonly token: string;
  readonly hostPid: number;
  readonly journal: DurableJournal;
  readonly forwarder: Forwarder;
  readonly forwardHooks?: ForwardHooks;
  readonly launcher: AgentLauncher;
  readonly clock: Pick<Clock, "wallMs" | "monotonicMs">;
  readonly scheduler: Scheduler;
  /** Redacts one agent line before it is journaled (credentials: patterns + injected values). */
  readonly redact: (line: string) => string;
  /** The process table for command tree listing and kills (default: the system's). */
  readonly processes?: ProcessTable;
  /** Lane process membership (default: in memory over `processes`; run.ts persists it). */
  readonly members?: LaneMembers;
  /** Diagnostics (refs and counts only, never agent content). */
  readonly log?: (event: string, detail?: Readonly<Record<string, unknown>>) => void;
}

type Frame<T extends CoreFrame["type"]> = FrameOf<CoreFrame, T>;
type Handler = (frame: CoreFrame, link: Link) => void | Promise<void>;

/** One authenticated-or-pending core connection. */
interface Link {
  readonly port: FramePort;
  lease: number;
}

interface Agent {
  readonly process: AgentProcess;
  readonly connEpoch: number;
  running: boolean;
  writing?: Promise<void>;
  /** Resolves after every stdout line and the exit record are journaled. */
  readonly done: Promise<ExitStatus>;
}

export class LaneHost {
  readonly options: LaneHostOptions;
  readonly forwardHooks: ForwardHooks;
  readonly fence = new WriteFence();
  readonly #handlers = new Map<string, Handler>();
  /** Every lane process seen (design D9); swept every SWEEP_MS while any may be alive. */
  readonly members: LaneMembers;
  #agent: Agent | undefined;
  #link: Link | undefined;
  #sweeping = false;
  #halted = false;

  constructor(options: LaneHostOptions) {
    this.options = options;
    this.forwardHooks = options.forwardHooks ?? NO_FORWARD_HOOKS;
    // TypeScript readonly alone still permits replacement from JavaScript.
    Object.defineProperty(this, "forwardHooks", { writable: false, configurable: false });
    this.members = options.members ?? new LaneMembers(options.processes ?? systemProcessTable);
    this.on("lane.welcome", (frame, link) => this.#welcome(frame, link));
    this.on("lane.ack", (frame) => void this.options.forwarder.acknowledge(frame.offset));
    this.on("ping", (frame, link) => link.port.send({ type: "pong", nonce: frame.nonce }));
    this.on("lane.probe", (frame, link) => link.port.send(this.status(frame.nonce)));
    this.on("lane.write", (frame, link) => this.#write(frame, link));
  }

  /** FileSink.flush drains the whole sink. Queue only writes, on the agent they targeted. */
  async #write(frame: Frame<"lane.write">, link: Link): Promise<void> {
    const agent = this.#agent;
    const send = () => this.#forward(frame, link, agent);
    if (!agent) return send();
    const task = agent.writing ? agent.writing.then(send) : send();
    agent.writing = task;
    try {
      await task;
    } finally {
      if (agent.writing === task) delete agent.writing;
    }
  }

  /**
   * A core write (INV-LANE-002): refused unless it arrived under the current lease with a claim
   * epoch not older than the newest seen for its outbox row; journaled as an `out` record before
   * it is sent. The lane host never retries a write.
   */
  async #forward(frame: Frame<"lane.write">, link: Link, agent: Agent | undefined): Promise<void> {
    if (link.port.closed) return;
    const { outboxId, claimEpoch, line } = frame;
    const reply = (error?: ProtocolError) =>
      link.port.send({
        type: "lane.writeResult",
        outboxId,
        claimEpoch,
        written: error === undefined,
        ...(error === undefined ? {} : { error }),
      });
    const verdict = this.fence.admit(link.lease, outboxId, claimEpoch);
    if (!verdict.ok) {
      this.options.log?.("write.refused", { outboxId, claimEpoch, reason: verdict.reason });
      reply(errorFrom("stale_epoch", `write refused: ${verdict.reason} (newest ${verdict.newest})`));
      return;
    }
    if (agent === undefined || agent !== this.#agent || !agent.running) {
      reply(errorFrom("lane_closed", "agent stdin is closed"));
      return;
    }
    const journaled = this.options.redact(line); // the agent gets the write as sent; the journal a redacted copy
    const record = this.options.journal.tryRecord(
      { dir: "out", outboxId, claimEpoch, line: journaled },
      agent.connEpoch,
    );
    if (record === undefined) {
      reply(errorFrom("unavailable", "journal unavailable: nothing was sent"));
      return;
    }
    this.options.forwarder.push(record);
    const write = { outboxId, claimEpoch };
    this.forwardHooks.beforeForward(write);
    let pending;
    try {
      pending = agent.process.write(`${line}\n`);
    } catch {
      void this.record({ dir: "meta", event: "write.failed", detail: { outboxId, claimEpoch } });
      reply(errorFrom("lane_closed", "agent stdin is closed"));
      return;
    }
    if (pending) {
      try {
        await pending.flushed;
      } catch {
        // Delivery is possible. Close only this link without a negative receipt.
        link.port.close();
        return;
      }
    }
    this.forwardHooks.afterForward(write);
    reply();
  }

  /** Registers the handler of one core frame type (used by the write, tt and stop modules). */
  on<T extends CoreFrame["type"]>(type: T, handler: (frame: Frame<T>, link: Link) => void | Promise<void>): void {
    const isType = (frame: CoreFrame): frame is Frame<T> => frame.type === type;
    this.#handlers.set(type, (frame, link) => (isType(frame) ? handler(frame, link) : undefined));
  }

  get agent(): Agent | undefined {
    return this.#agent;
  }

  get connEpoch(): number {
    return this.#agent?.connEpoch ?? this.options.journal.journal.lastConnEpoch;
  }

  /** The lease of the current core connection; 0 before the first welcome. */
  get lease(): number {
    return this.fence.lease;
  }

  status(nonce: number | null) {
    const agent = this.#agent;
    return {
      type: "lane.status",
      nonce,
      laneId: this.options.laneId,
      connEpoch: this.connEpoch,
      journalHead: this.options.journal.head,
      agentPid: agent?.process.pid ?? null,
      agentRunning: agent?.running ?? false,
      journalAvailable: this.options.journal.available,
    } as const;
  }

  /**
   * Journals a record, then forwards it. Resolves once it is durable and handed to the forwarder.
   * A meta record's detail is redacted first (it may carry lane-supplied text such as a refused op).
   */
  async record(payload: JournalPayload): Promise<JournalRecord> {
    const safe: JournalPayload =
      payload.dir === "meta" ? { ...payload, detail: this.#redactDetail(payload.detail) } : payload;
    const record = await this.options.journal.record(safe, Math.max(1, this.connEpoch));
    this.options.forwarder.push(record);
    return record;
  }

  /**
   * Every string in `value` run through the credentials redactor (patterns + injected values);
   * `undefined` when the redacted form is no longer a JSON object (the caller refuses the input).
   */
  redactObject(value: object): Readonly<Record<string, unknown>> | undefined {
    let parsed: unknown;
    try {
      parsed = JSON.parse(this.options.redact(JSON.stringify(value)));
    } catch {
      return undefined;
    }
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? { ...parsed } : undefined;
  }

  #redactDetail(detail: object) {
    const redacted = this.redactObject(detail);
    return redacted !== undefined && isMetaDetail(redacted) ? redacted : { redacted: true };
  }

  /** Sends to the current core connection, if any. */
  sendToCore(frame: object): void {
    this.#link?.port.send(frame);
  }

  /** Starts a new agent process with the next connection epoch. Refused while one is running. */
  async startAgent(): Promise<AgentProcess> {
    if (this.#agent?.running === true) throw new Error("agent_running");
    const connEpoch = this.options.journal.journal.lastConnEpoch + 1;
    const process = this.options.launcher.launch(connEpoch);
    const agent: Agent = { process, connEpoch, running: true, done: Promise.resolve({ code: null, signal: null }) };
    this.#agent = agent;
    this.members.add(process.pid);
    this.#sweep();
    await this.options.journal
      .record({ dir: "meta", event: "process.started", detail: { pid: process.pid } }, connEpoch)
      .then((record) => this.options.forwarder.push(record));
    Object.assign(agent, { done: this.#pump(agent) });
    this.options.log?.("agent.started", { pid: process.pid, connEpoch });
    return process;
  }

  /** Stops the membership sweeps (the stop sequence sweeps on its own). */
  halt(): void {
    this.#halted = true;
  }

  /** Sweeps membership every SWEEP_MS while the agent runs or any recorded lane process lives. */
  #sweep(): void {
    if (this.#sweeping || this.#halted) return;
    this.#sweeping = true;
    this.options.scheduler.after(SWEEP_MS, () => {
      this.#sweeping = false;
      if (this.#halted) return;
      const live = this.members.sweep();
      if (this.#agent?.running === true || live.length > 0) this.#sweep();
    });
  }

  /** Diagnostics only: stderr is drained (so the agent never blocks on it) and counted, not kept. */
  async #drainStderr(agent: Agent): Promise<void> {
    let bytes = 0;
    for await (const chunk of agent.process.stderr) bytes += chunk.length;
    this.options.log?.("agent.stderr", { pid: agent.process.pid, bytes });
  }

  async #pump(agent: Agent): Promise<ExitStatus> {
    void this.#drainStderr(agent);
    const decoder = new FrameDecoder(FRAME_LIMITS.lane);
    let failure: string | undefined;
    for await (const chunk of agent.process.stdout) {
      if (failure !== undefined) continue;
      for (const event of decoder.push(chunk)) {
        if (event.kind === "error") {
          failure = event.error.code;
          break;
        }
        await this.record({ dir: "in", line: this.options.redact(event.line) });
      }
    }
    const status = await agent.process.exited;
    agent.running = false;
    const detail = {
      code: status.code,
      signal: status.signal,
      ...(failure === undefined ? {} : { streamError: failure }),
    };
    await this.record({ dir: "meta", event: "process.exited", detail });
    this.options.log?.("agent.exited", { pid: agent.process.pid, ...detail });
    return status;
  }

  /**
   * A new core connection. The host sends its hello; nothing is forwarded on it until the core's
   * welcome. Attaching supersedes the previous connection, which is closed.
   */
  attach(port: FramePort): void {
    const previous = this.#link;
    const link: Link = { port, lease: 0 };
    this.#link = link;
    if (previous !== undefined) this.#detach(previous);
    port.onLine((line) => void this.#dispatch(line, link));
    port.onClose(() => this.#detach(link));
    port.send({
      type: "lane.hello",
      laneId: this.options.laneId,
      laneToken: this.options.token,
      protocolVersion: PROTOCOL_VERSION,
      hostPid: this.options.hostPid,
      agentPid: this.#agent?.running === true ? this.#agent.process.pid : null,
      connEpoch: Math.max(1, this.connEpoch),
      journalHead: this.options.journal.head,
    });
  }

  get attached(): boolean {
    return this.#link !== undefined && this.#link.lease > 0 && !this.#link.port.closed;
  }

  #welcome(frame: Frame<"lane.welcome">, link: Link): void {
    if (link !== this.#link) return;
    link.lease = this.fence.grant();
    const sink = { send: (record: JournalRecord) => link.port.send({ type: "lane.record", record }) };
    this.#sinks.set(link, sink);
    this.options.forwarder.attach(sink, frame.ackedOffset);
    if (!this.options.journal.available) link.port.send(this.status(null));
    for (const listener of this.#welcomed) listener();
  }

  readonly #welcomed: (() => void)[] = [];

  /** Called after each welcomed core connection (the tt server resends calls still waiting). */
  onWelcome(listener: () => void): void {
    this.#welcomed.push(listener);
  }

  #detach(link: Link): void {
    const sink = this.#sinks.get(link);
    if (sink !== undefined) this.options.forwarder.detach(sink);
    if (!link.port.closed) link.port.close();
    if (this.#link === link) this.#link = undefined;
  }

  readonly #sinks = new WeakMap<Link, { send(record: JournalRecord): void }>();

  async #dispatch(line: string, link: Link): Promise<void> {
    const parsed = parseFrame(CoreFrame, line);
    if (!parsed.ok) {
      this.options.log?.("core.frame_refused", { code: parsed.error.code });
      return;
    }
    // Before the welcome only the welcome itself is accepted.
    if (link.lease === 0 && parsed.frame.type !== "lane.welcome") return;
    await this.#handlers.get(parsed.frame.type)?.(parsed.frame, link);
  }
}
