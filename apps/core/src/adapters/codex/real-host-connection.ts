import { encodeRequestKey, type RpcId } from "@talktalk/protocol";

import type { Ports } from "../../kernel/ports.ts";
import type { LaneHost } from "../../lanes/host/lane-host.ts";
import { killCommandTree } from "../../lanes/host/stop.ts";
import type { Store } from "../../store/store.ts";
import { checkOrigin, type EffectContext, type SessionIdentity, type SourceRef } from "../contract.ts";
import type { ContractConnection } from "./contract-host.ts";
import { decodeEnvelope } from "./envelope.ts";
import { ContractChannel } from "./real-host-channel.ts";
import { protocolDenial } from "./real-host-denial.ts";
import type { contractRedaction } from "./real-host-redaction.ts";
import { contractRequestStore, saveContractEvidence } from "./real-host-store.ts";

interface ConnectionOptions {
  readonly identity: SessionIdentity;
  readonly ports: Ports;
  readonly host: LaneHost;
  readonly channel: ContractChannel;
  readonly store: Store;
  readonly redact: ReturnType<typeof contractRedaction>;
  readonly agentRealPath: string;
  readonly profileSha256: string;
  readonly stop: () => Promise<void>;
}
/** C7 receipt offsets, never intent offsets alone, establish positive write evidence. */
export function contractConnection(options: ConnectionOptions): ContractConnection {
  const { identity, ports, host, channel, store } = options;
  const requests = contractRequestStore(store);
  const issued = new Map<string, EffectContext>();
  const consumed = new Set<string>();
  const cancelled = new Set<string>();
  const accepted = new Map<string, SourceRef>();
  const initialized = new Set<string>();
  let stopped = false;
  const valid = (ctx: EffectContext) =>
    !stopped &&
    !cancelled.has(ctx.outboxId) &&
    issued.get(ctx.outboxId) === ctx &&
    checkOrigin(identity, ctx) === undefined &&
    ctx.claimEpoch === 1;
  const effect = (id?: RpcId): EffectContext => {
    const ctx: EffectContext = Object.freeze({
      outboxId: ports.ids.id("effect"),
      claimEpoch: 1,
      attempt: { taskId: identity.taskId, attemptId: identity.attemptId, generation: identity.generation },
      laneId: identity.laneId,
      connEpoch: identity.connEpoch,
      preconditions: {
        controlVersion: 1,
        mandateVersion: 1,
        attemptGeneration: identity.generation,
        ...(id === undefined
          ? {}
          : {
              requestKey: encodeRequestKey(identity.laneId, identity.connEpoch, id),
              approvalState: "sending" as const,
              questionState: "sending" as const,
            }),
      },
    });
    issued.set(ctx.outboxId, ctx);
    return ctx;
  };
  // Adapter transports copy contexts. Match all immutable fields rather than object identity.
  const matches = (ctx: EffectContext) => {
    const original = issued.get(ctx.outboxId);
    return original !== undefined && valid(original) && JSON.stringify(original) === JSON.stringify(ctx);
  };
  return {
    identity,
    pid: host.agent?.process.pid ?? 0,
    validatedProfile: true,
    profileSha256: options.profileSha256,
    monotonicNow: () => ports.clock.monotonicMs(),
    clock: ports.clock,
    scheduler: ports.scheduler,
    journalRedactionInstalled: true,
    redact: options.redact.redact,
    store: requests,
    effect,
    current: async (entry, ctx) => {
      const saved = await requests.load(identity);
      const current = saved?.requests.find((r) => r.requestKey === entry.requestKey);
      return (
        matches(ctx) &&
        !consumed.has(ctx.outboxId) &&
        current?.requestVersion === entry.requestVersion &&
        (current.state === "queued" || current.state === "sending")
      );
    },
    write: {
      async write(wire, ctx) {
        // Transport supplies a final LF, the provider probe supplies bare JSON.
        // C7 accepts a single payload and adds its own LF at agent stdin.
        const line = wire.endsWith("\n") ? wire.slice(0, -1) : wire;
        if (!line || /[\r\n]/.test(line)) return { written: false, reason: "superseded" };
        const frame = decodeEnvelope(line);
        if (!frame) return { written: false, reason: "superseded" };
        const handshake = line === '{"method":"initialized"}' && initialized.has(ctx.outboxId);
        const writeKey = handshake ? `${ctx.outboxId}:initialized` : ctx.outboxId;
        if (!matches(ctx) || consumed.has(writeKey)) return { written: false, reason: "superseded" };
        consumed.add(writeKey);
        if (!(await saveContractEvidence(store, `intent:${writeKey}`, { context: JSON.stringify(ctx) })))
          return { written: false, reason: "stale_claim" };
        if (!matches(ctx)) return { written: false, reason: "superseded" };
        const requestKey = ctx.preconditions.requestKey;
        if (requestKey !== undefined) {
          if (
            (frame.kind !== "response" && frame.kind !== "error") ||
            encodeRequestKey(identity.laneId, identity.connEpoch, frame.id) !== requestKey
          )
            return { written: false, reason: "superseded" };
          const saved = await requests.load(identity);
          const entry = saved?.requests.find((r) => r.requestKey === requestKey);
          // Protocol denials of unknown requests have no request-map row.
          if (!entry && !protocolDenial(line)) return { written: false, reason: "superseded" };
          if (entry && (entry.state !== "sending" || entry.effect?.outboxId !== ctx.outboxId))
            return { written: false, reason: "superseded" };
        }
        if (!matches(ctx)) return { written: false, reason: "superseded" };
        const bound = ports.scheduler.after(1000, () => channel.close());
        let written: boolean;
        try {
          if (frame.kind === "request" && frame.method === "mcpServerStatus/list") options.redact.expectPage(frame.id);
          written = await channel.write(ctx.outboxId, ctx.claimEpoch, line);
        } finally {
          bound();
        }
        const record = channel.written.get(ctx.outboxId);
        if (!written) {
          if (record !== undefined) throw new Error("contract_write_unknown");
          return { written: false, reason: "lane_closed" };
        }
        if (record === undefined || record.connEpoch !== identity.connEpoch)
          throw new Error("contract_receipt_missing");
        const source: SourceRef = {
          kind: "journal",
          laneId: identity.laneId,
          connEpoch: identity.connEpoch,
          journalOffset: record.offset,
        };
        if (
          !(await saveContractEvidence(store, `receipt:${writeKey}`, {
            source: JSON.stringify(source),
            claimEpoch: ctx.claimEpoch,
          }))
        )
          throw new Error("contract_receipt_unknown");
        accepted.set(ctx.outboxId, source);
        if (frame.kind === "request" && frame.method === "initialize") initialized.add(ctx.outboxId);
        return { written: true };
      },
    },
    evidence: async (entry, ctx) => {
      const source = accepted.get(ctx.outboxId);
      if (!source) throw new Error("contract_positive_receipt_required");
      return {
        requestKey: entry.requestKey,
        requestVersion: entry.requestVersion,
        outboxId: ctx.outboxId,
        claimEpoch: ctx.claimEpoch,
        source,
      };
    },
    supersedeQueued: async (ctx) => {
      if (!matches(ctx)) return { ok: false, refusal: { code: "invalid_origin", reason: "contract_cancel_context" } };
      const durable = await saveContractEvidence(store, `cancel:${ctx.outboxId}`, { epoch: identity.connEpoch });
      if (!durable) return { ok: false, refusal: { code: "not_ready", reason: "contract_cancel_persistence" } };
      for (const [id, issuedCtx] of issued)
        if (id !== ctx.outboxId && issuedCtx.preconditions.requestKey !== undefined) cancelled.add(id);
      return { ok: true, value: true };
    },
    laneControl: {
      agentRealPath: options.agentRealPath,
      commandProcesses: async () => host.members.sweep().filter((pid) => pid !== host.agent?.process.pid),
      killCommandTree: async () => {
        const pids = await killCommandTree(host, ports.scheduler);
        return { killed: pids.length, pids };
      },
    },
    subscribe: (line, end, settingsChecks) => {
      options.redact.settingsVerifier(settingsChecks);
      return channel.subscribe((record) => {
        if (record.connEpoch !== identity.connEpoch) return;
        if (record.dir === "in")
          line(options.redact.delivery(record.line), {
            kind: "journal",
            laneId: identity.laneId,
            connEpoch: identity.connEpoch,
            journalOffset: record.offset,
          });
        if (record.dir === "meta" && record.event === "process.exited") end();
      });
    },
    async stop() {
      stopped = true;
      await options.stop();
    },
  };
}
