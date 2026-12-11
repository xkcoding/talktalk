import { describe, expect, test } from "bun:test";

import { submitCredentialSet } from "../../src/settings/index.ts";
import { createCommandClient, type OutboundCommandFrame } from "../../src/transport/command-client.ts";

// Review finding 1: a secret is written once. It never waits in the CommandClient's resend queue,
// is never retransmitted on reconnect, and an unsettled write ends as failed when the connection
// drops (the owner re-enters the value; the shell keeps no copy to resend).
const CANARY = "talktalk-fixture-canary-secret-one-shot-41b2";

function makeClient() {
  const sent: OutboundCommandFrame[] = [];
  let seq = 0;
  const client = createCommandClient({
    sender: { sendCommand: (frame) => void sent.push(frame) },
    clock: { now: () => "2026-12-10T14:32:00.000Z" },
    ids: { next: () => `01ARZ3NDEKTSV4RRFFQ69G7C${String(++seq).padStart(2, "0")}` },
  });
  const withCanary = () => sent.filter((f) => JSON.stringify(f).includes(CANARY)).length;
  return { client, sent, withCanary };
}

const ARGS = { service: "npm", account: "xkcoding", kind: "token", value: CANARY } as const;

/** The outcome if the promise settles within a few microtasks (no real time), else "unsettled". */
async function settledWithin<T>(promise: Promise<T>): Promise<T | "unsettled"> {
  let result: T | "unsettled" = "unsettled";
  void promise.then((value) => {
    result = value;
    return value;
  });
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
  return result;
}

describe("credential.set is a one-shot write", () => {
  test("sent once; a reconnect while unsettled does not resend it, and the write ends as failed", async () => {
    const { client, withCanary } = makeClient();
    client.onConnected(1);
    const outcome = submitCredentialSet(client, ARGS);
    expect(withCanary()).toBe(1);

    client.onDisconnected();
    client.onConnected(1);
    expect(withCanary()).toBe(1);

    const settled = await settledWithin(outcome);
    expect(settled === "unsettled" ? "unsettled" : settled.ok).toBe(false);
    // Lost before the result: the write may have landed (round 2, new #4).
    expect(settled !== "unsettled" && !settled.ok ? settled.deliveryUnknown : undefined).toBe(true);
    expect(client.pendingCount()).toBe(0);
  });

  test("while disconnected it is refused at once, never queued for a later connection", async () => {
    const { client, withCanary } = makeClient();
    const outcome = submitCredentialSet(client, ARGS);
    const settled = await settledWithin(outcome);
    expect(settled === "unsettled" ? "unsettled" : settled.ok).toBe(false);
    client.onConnected(1);
    expect(withCanary()).toBe(0);
    expect(client.pendingCount()).toBe(0);
  });
});

// Review round 2, partial #1: nothing in the shell may keep the value reachable while the write is
// unsettled: not the pending entry, not the submit helper's frame. Checked with a WeakRef and a
// full collection; the sender here keeps nothing.
function submitFromScope(client: ReturnType<typeof createCommandClient>) {
  const args = { service: "npm", account: "xkcoding", kind: "token" as const, value: `${CANARY}-gc` };
  const ref = new WeakRef(args);
  const outcome = submitCredentialSet(client, args);
  return { ref, outcome };
}

describe("credential.set keeps no reference to the value while unsettled", () => {
  test("the args object is collectable before the result arrives", () => {
    let sent = 0;
    const client = createCommandClient({
      sender: { sendCommand: () => void (sent += 1) },
      clock: { now: () => "2026-12-10T14:32:00.000Z" },
      ids: { next: () => "01ARZ3NDEKTSV4RRFFQ69G7G01" },
    });
    client.onConnected(1);
    const { ref, outcome } = submitFromScope(client);
    expect(sent).toBe(1);
    Bun.gc(true);
    expect(ref.deref()).toBeUndefined();
    expect(client.pendingCount()).toBe(1);
    void outcome;
  });
});
