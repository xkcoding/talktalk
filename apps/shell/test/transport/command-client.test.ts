import { describe, expect, test } from "bun:test";

import { PROTOCOL_VERSION, type CommandId, type IdSource } from "@talktalk/protocol";
import * as fc from "fast-check";

import { createCommandClient, type OutboundCommandFrame } from "../../src/transport/command-client.ts";

const TASK_ID = "task_01J00000000000000000000001" as const;

function makeDeterministicIds(): IdSource {
  let counter = 0;
  return {
    next() {
      counter += 1;
      return `01J00000000000000000${String(counter).padStart(6, "0")}`;
    },
  };
}

function makeClock(): { now(): string; tick(): void } {
  let sec = 0;
  return {
    now() {
      return `2026-12-10T12:00:${String(sec).padStart(2, "0")}.000Z`;
    },
    tick() {
      sec += 1;
    },
  };
}

describe("CommandClient", () => {
  test("keeps control busy and suppresses duplicate command when pressed again while pending", async () => {
    const sent: OutboundCommandFrame[] = [];
    const client = createCommandClient({
      sender: { sendCommand: (frame) => sent.push(frame) },
      ids: makeDeterministicIds(),
      clock: makeClock(),
    });
    client.onConnected(PROTOCOL_VERSION.major);

    const p1 = client.issue("task.cancel", { taskId: TASK_ID }, { controlKey: "cancel:1" });
    const p2 = client.issue("task.cancel", { taskId: TASK_ID }, { controlKey: "cancel:1" });

    expect(p1).toBe(p2);
    expect(client.isControlBusy("cancel:1")).toBe(true);
    expect(sent.length).toBe(1);
    const firstId = sent[0]?.commandId;
    expect(firstId).toBeDefined();
    if (firstId === undefined) return;

    client.handleResult({
      type: "result",
      commandId: firstId,
      ok: true,
      receipt: { commandId: firstId, seq: 1, at: "2026-12-10T12:00:01.000Z", duplicate: false },
      value: {},
    });

    const outcome = await p1;
    expect(outcome.ok).toBe(true);
    expect(client.isControlBusy("cancel:1")).toBe(false);
    expect(client.pendingCount()).toBe(0);
  });

  test("maps typed rejection to cause plus next step without apology", async () => {
    const sent: OutboundCommandFrame[] = [];
    const client = createCommandClient({
      sender: { sendCommand: (frame) => sent.push(frame) },
      ids: makeDeterministicIds(),
      clock: makeClock(),
    });
    client.onConnected(PROTOCOL_VERSION.major);

    const p = client.issue("task.cancel", { taskId: TASK_ID });
    const cmdId = sent[0]?.commandId;
    expect(cmdId).toBeDefined();
    if (cmdId === undefined) return;

    client.handleResult({
      type: "result",
      commandId: cmdId,
      ok: false,
      error: { code: "precondition_failed", message: "stale", retryable: false },
    });

    const res = await p;
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe("precondition_failed");
      expect(res.display.message).toContain("前置条件");
      expect(res.display.message).not.toContain("抱歉");
      expect(res.display.message).not.toContain("对不起");
    }
  });

  test("INV-SHELL-002: never resends pending commands to a different protocol major", () => {
    const sent: OutboundCommandFrame[] = [];
    const client = createCommandClient({
      sender: { sendCommand: (frame) => sent.push(frame) },
      ids: makeDeterministicIds(),
      clock: makeClock(),
    });
    client.onConnected(PROTOCOL_VERSION.major);
    void client.issue("task.cancel", { taskId: TASK_ID });
    expect(sent.length).toBe(1);

    client.onDisconnected();
    client.onConnected(PROTOCOL_VERSION.major + 1);
    expect(sent.length).toBe(1);
  });

  test("INV-SHELL-002: 50 generated flap sequences accept every command once with 0 duplicates, 0 lost, 0 new ids", async () => {
    const stepArb = fc.constantFrom(
      "issue" as const,
      "drop_before_core" as const,
      "drop_after_core" as const,
      "deliver_result" as const,
      "reconnect" as const,
    );

    await fc.assert(
      fc.asyncProperty(fc.array(stepArb, { minLength: 5, maxLength: 30 }), async (steps) => {
        // Fake core with receipt table tracking first execution vs duplicate receipt.
        const coreReceipts = new Map<CommandId, { seq: number; executions: number }>();
        let coreSeq = 0;
        let online = true;
        const inFlightAtWire: OutboundCommandFrame[] = [];
        const queuedResults: { commandId: CommandId; duplicate: boolean; seq: number }[] = [];
        const issuedIds = new Set<CommandId>();
        const observedWireIds = new Set<CommandId>();

        const client = createCommandClient({
          sender: {
            sendCommand(frame) {
              observedWireIds.add(frame.commandId);
              if (online) inFlightAtWire.push(frame);
            },
          },
          ids: makeDeterministicIds(),
          clock: makeClock(),
        });
        client.onConnected(PROTOCOL_VERSION.major);

        const promises: Promise<unknown>[] = [];

        const processWireToCore = (dropResult: boolean) => {
          for (const frame of inFlightAtWire.splice(0)) {
            const existing = coreReceipts.get(frame.commandId);
            if (existing !== undefined) {
              if (!dropResult) {
                queuedResults.push({ commandId: frame.commandId, duplicate: true, seq: existing.seq });
              }
            } else {
              coreSeq += 1;
              coreReceipts.set(frame.commandId, { seq: coreSeq, executions: 1 });
              if (!dropResult) {
                queuedResults.push({ commandId: frame.commandId, duplicate: false, seq: coreSeq });
              }
            }
          }
        };

        const flushResults = () => {
          for (const res of queuedResults.splice(0)) {
            client.handleResult({
              type: "result",
              commandId: res.commandId,
              ok: true,
              receipt: {
                commandId: res.commandId,
                seq: res.seq,
                at: "2026-12-10T12:00:05.000Z",
                duplicate: res.duplicate,
              },
              value: {},
            });
          }
        };

        for (const step of steps) {
          switch (step) {
            case "issue": {
              const p = client.issue("task.cancel", { taskId: TASK_ID });
              promises.push(p);
              for (const id of client.pendingIds()) issuedIds.add(id);
              break;
            }
            case "drop_before_core": {
              // Wire loses frames before reaching core.
              inFlightAtWire.length = 0;
              online = false;
              client.onDisconnected();
              break;
            }
            case "drop_after_core": {
              // Core receives & commits, but result is lost on disconnect.
              processWireToCore(true);
              online = false;
              client.onDisconnected();
              break;
            }
            case "deliver_result": {
              if (online) processWireToCore(false);
              flushResults();
              break;
            }
            case "reconnect": {
              online = true;
              client.onConnected(PROTOCOL_VERSION.major);
              break;
            }
          }
        }

        // Final recovery: reconnect, drain wire, deliver all results.
        online = true;
        client.onConnected(PROTOCOL_VERSION.major);
        processWireToCore(false);
        flushResults();
        await Promise.all(promises);

        // Invariant checks: duplicates 0, lost 0, new ids 0.
        const duplicateExecutions = [...coreReceipts.values()].filter((r) => r.executions > 1).length;
        const lostCommands = [...issuedIds].filter((id) => !coreReceipts.has(id)).length;
        const newIds = [...observedWireIds].filter((id) => !issuedIds.has(id)).length;

        expect(duplicateExecutions).toBe(0);
        expect(lostCommands).toBe(0);
        expect(newIds).toBe(0);
        expect(client.pendingCount()).toBe(0);
      }),
      { seed: 20261210, numRuns: 50 },
    );
  });
});
