import { afterEach, describe, expect, test } from "bun:test";

import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";

import { commandsOf } from "../../src/lanes/use-topic-rows.ts";
import { credentialSetCallback } from "../../src/settings/credential-model.ts";
import { createShellChannelClient } from "../../src/transport/channel.ts";

// Review round 3, gap (a): retention through the real path the settings pane uses: its callback,
// the command client and the channel client's IPC send, whose result never arrives. Nothing in the
// shell may keep the value reachable; the IPC fake keeps nothing either.
const CANARY = "talktalk-fixture-canary-secret-retention-5e7a";

let cleanup: (() => void) | null = null;
const pendingCalls: Promise<unknown>[] = [];
afterEach(() => {
  cleanup?.();
  cleanup = null;
  pendingCalls.length = 0;
});

async function connectedClient() {
  const createdWindow = Reflect.get(globalThis, "window") === undefined;
  if (createdWindow) Reflect.set(globalThis, "window", globalThis);
  let deliver: ((event: unknown) => void) | null = null;
  let commands = 0;
  mockIPC((cmd, args) => {
    if (cmd === "channel_connect") {
      const channel: unknown = Reflect.get(Object(args), "onEvent");
      const handler: unknown = Reflect.get(Object(channel), "onmessage");
      if (typeof handler === "function") deliver = (event) => Reflect.apply(handler, channel, [event]);
      return null;
    }
    if (cmd === "channel_command") {
      commands += 1;
      // The core never answers. Like the real IPC, the fake keeps the pending call alive (so the
      // shell's continuations on it stay reachable) but keeps nothing of the frame itself.
      const pending = new Promise(() => undefined);
      pendingCalls.push(pending);
      return pending;
    }
    return null;
  });
  cleanup = () => {
    clearMocks();
    if (createdWindow) Reflect.deleteProperty(globalThis, "window");
  };
  const client = createShellChannelClient({
    clock: { nowMs: () => 1_765_368_000_000, now: () => "2026-12-10T12:00:00.000Z" },
    ids: { next: () => "01J00000000000000000000001" },
  });
  await client.connect();
  const emit = (event: unknown) => deliver?.(event);
  emit({ kind: "state", state: "connected" });
  emit({
    kind: "frame",
    frame: {
      type: "welcome",
      coreVersion: "0.1.0",
      protocolVersion: { major: 1, minor: 0 },
      bootId: "boot_01J00000000000000000000001",
      serverTime: "2026-12-10T12:00:00.000Z",
    },
  });
  return { client, sentCommands: () => commands };
}

function submitFromScope(onSetCredential: ReturnType<typeof credentialSetCallback>) {
  const args = { service: "npm", account: "xkcoding", kind: "token" as const, value: CANARY };
  const ref = new WeakRef(args);
  void onSetCredential(args);
  return ref;
}

describe("credential write through the settings pane keeps no reference to the value", () => {
  test("callback + command client + channel IPC send: the args are collectable while unsettled", async () => {
    const { client, sentCommands } = await connectedClient();
    const ref = submitFromScope(credentialSetCallback(commandsOf(client)));
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
    expect(sentCommands()).toBe(1);
    Bun.gc(true);
    expect(ref.deref()).toBeUndefined();
  });
});
