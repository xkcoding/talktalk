import { afterEach, describe, expect, test } from "bun:test";

import { rowKey, type IdSource } from "@talktalk/protocol";

import { createShellChannelClient } from "../../src/transport/channel.ts";
import { visibleCoreBanner } from "../../src/transport/connection.ts";
import { installFakeTauriChannel, loadGoldenTranscript } from "./fake-channel.ts";

function makeTranscriptIds(): IdSource {
  return {
    next() {
      return "01J00000000000000000000001";
    },
  };
}

let cleanup: (() => void) | null = null;

afterEach(() => {
  if (cleanup !== null) {
    cleanup();
    cleanup = null;
  }
});

describe("shared golden transcripts via mockIPC channel fake", () => {
  test("basic.ndjson produces identical client state in TypeScript and Rust", async () => {
    const fake = installFakeTauriChannel();
    cleanup = () => fake.cleanup();

    const transcript = loadGoldenTranscript("basic.ndjson");
    expect(transcript.length).toBe(6);

    const client = createShellChannelClient({
      ids: makeTranscriptIds(),
      clock: {
        nowMs: () => 1_765_368_000_000,
        now: () => "2026-12-10T12:00:00.000Z",
      },
    });

    await client.connect();
    const sub = client.subscribeTopics(["tasks"]);
    expect(sub.id).toBe("sub_01J00000000000000000000001");

    let commandPromise: ReturnType<typeof client.sendCommand> | null = null;

    for (const entry of transcript) {
      if (entry.dir === "core") {
        if (entry.frame["type"] === "welcome") {
          fake.emit({ kind: "state", state: "connected" });
        }
        fake.emit({ kind: "frame", frame: entry.frame });
      } else if (entry.frame["type"] === "command") {
        commandPromise = client.sendCommand("task.cancel", {
          taskId: "task_01J00000000000000000000001",
        });
      }
    }

    expect(client.getConnection().status).toBe("core.connected");
    expect(client.isStale()).toBe(false);

    const state = sub.getState();
    expect(state.lastSeq).toBe(11);
    expect(state.asOf).toBe("2026-12-10T12:00:05.000Z");
    const row = state.rows.get(rowKey("task", "task_01J00000000000000000000001"));
    expect(row).toBeDefined();
    expect(row?.entity).toBe("task");
    if (row?.entity === "task") {
      expect(row.state).toBe("verifying");
      expect(row.version).toBe(2);
      expect(row.changeId).toBe("shell-foundation");
    }

    expect(commandPromise).not.toBeNull();
    if (commandPromise !== null) {
      const outcome = await commandPromise;
      expect(outcome.ok).toBe(true);
      if (outcome.ok) {
        expect(outcome.commandId).toBe("cmd_01J00000000000000000000001");
        expect(outcome.duplicate).toBe(false);
      }
    }

    // Outbound frames sent through mockIPC match subscribe + command.
    expect(fake.sentFrames.length).toBe(2);
    await client.close();
  });

  test("reconnect keeps stale state and banner active until replacement snapshot lands", async () => {
    const fake = installFakeTauriChannel();
    cleanup = () => fake.cleanup();

    let nowMs = 1_765_368_000_000;
    const client = createShellChannelClient({
      ids: makeTranscriptIds(),
      clock: {
        nowMs: () => nowMs,
        now: () => new Date(nowMs).toISOString(),
      },
    });

    await client.connect();
    const sub = client.subscribeTopics(["tasks"]);

    const welcomeFrame = {
      type: "welcome",
      coreVersion: "0.1.0",
      protocolVersion: { major: 1, minor: 0 },
      bootId: "boot_01J00000000000000000000001",
      serverTime: "2026-12-10T12:00:00.000Z",
    };
    const makeSnap = (seq: number, asOf: string) => ({
      type: "snapshot",
      subscriptionId: sub.id,
      asOf,
      seq,
      chunk: { index: 0, last: true },
      rows: [],
    });

    // Initial connect: stays stale until first snapshot lands.
    fake.emit({ kind: "state", state: "connected" });
    fake.emit({ kind: "frame", frame: welcomeFrame });
    expect(client.isStale()).toBe(true);

    fake.emit({ kind: "frame", frame: makeSnap(1, "2026-12-10T12:00:00.000Z") });
    expect(client.isStale()).toBe(false);
    expect(visibleCoreBanner(client.getConnection(), nowMs)).toBeNull();

    // Disconnect and pass 1 s banner threshold.
    nowMs += 5_000;
    fake.emit({ kind: "state", state: "reconnecting", cause: "closed" });
    nowMs += 1_200;
    expect(client.isStale()).toBe(true);
    expect(visibleCoreBanner(client.getConnection(), nowMs)?.status).toBe("core.reconnecting");

    // Reconnect welcome arrives, but replacement snapshot is delayed: MUST remain stale with banner.
    fake.emit({ kind: "state", state: "connected" });
    fake.emit({ kind: "frame", frame: welcomeFrame });
    expect(client.isStale()).toBe(true);
    expect(client.getConnection().staleSince).not.toBeNull();
    expect(visibleCoreBanner(client.getConnection(), nowMs)?.status).toBe("core.reconnecting");

    // Replacement snapshot finally lands -> now recovered and fresh.
    nowMs += 2_000;
    fake.emit({ kind: "frame", frame: makeSnap(2, "2026-12-10T12:00:08.000Z") });
    expect(client.isStale()).toBe(false);
    expect(client.getConnection().staleSince).toBeNull();
    expect(visibleCoreBanner(client.getConnection(), nowMs)).toBeNull();

    await client.close();
  });

  test("rejected channel_command settles with typed error, releases busy control, and never retries on reconnect", async () => {
    let commandAttempts = 0;
    const fake = installFakeTauriChannel({
      onCommand: () => {
        commandAttempts += 1;
        throw { code: "frame_too_large", message: "frame exceeds 1 MiB", retryable: false };
      },
    });
    cleanup = () => fake.cleanup();

    const client = createShellChannelClient({
      ids: makeTranscriptIds(),
      clock: {
        nowMs: () => 1_765_368_000_000,
        now: () => "2026-12-10T12:00:00.000Z",
      },
    });

    await client.connect();
    const welcomeFrame = {
      type: "welcome",
      coreVersion: "0.1.0",
      protocolVersion: { major: 1, minor: 0 },
      bootId: "boot_01J00000000000000000000001",
      serverTime: "2026-12-10T12:00:00.000Z",
    };
    fake.emit({ kind: "state", state: "connected" });
    fake.emit({ kind: "frame", frame: welcomeFrame });

    const outcome = await client.sendCommand(
      "task.cancel",
      { taskId: "task_01J00000000000000000000001" },
      { controlKey: "cancel-btn" },
    );

    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.error.code).toBe("frame_too_large");
      expect(outcome.display.message.length).toBeGreaterThan(0);
    }
    expect(client.isControlBusy("cancel-btn")).toBe(false);
    expect(commandAttempts).toBe(1);

    // Reconnect MUST NOT resend the rejected payload.
    fake.emit({ kind: "state", state: "reconnecting", cause: "closed" });
    fake.emit({ kind: "state", state: "connected" });
    fake.emit({ kind: "frame", frame: welcomeFrame });
    await Promise.resolve();
    expect(commandAttempts).toBe(1);

    await client.close();
  });

  test("rejected channel_subscribe surfaces typed error and is not retried on reconnect", async () => {
    let subscribeAttempts = 0;
    const fake = installFakeTauriChannel({
      onSubscribe: () => {
        subscribeAttempts += 1;
        throw { code: "malformed_frame", message: "bad subscribe frame", retryable: false };
      },
    });
    cleanup = () => fake.cleanup();

    const firstError = Promise.withResolvers<string>();
    const client = createShellChannelClient({
      ids: makeTranscriptIds(),
      clock: {
        nowMs: () => 1_765_368_000_000,
        now: () => "2026-12-10T12:00:00.000Z",
      },
      onTransportError: (err) => {
        firstError.resolve(err.code);
      },
    });

    await client.connect();
    const welcomeFrame = {
      type: "welcome",
      coreVersion: "0.1.0",
      protocolVersion: { major: 1, minor: 0 },
      bootId: "boot_01J00000000000000000000001",
      serverTime: "2026-12-10T12:00:00.000Z",
    };
    fake.emit({ kind: "state", state: "connected" });
    fake.emit({ kind: "frame", frame: welcomeFrame });

    const sub = client.subscribeTopics(["tasks"]);
    const errorCode = await firstError.promise;

    expect(subscribeAttempts).toBe(1);
    expect(errorCode).toBe("malformed_frame");
    expect(sub.getError()?.code).toBe("malformed_frame");

    // Reconnect must not resend the rejected subscribe payload.
    fake.emit({ kind: "state", state: "reconnecting", cause: "closed" });
    fake.emit({ kind: "state", state: "connected" });
    fake.emit({ kind: "frame", frame: welcomeFrame });
    await Promise.resolve();
    expect(subscribeAttempts).toBe(1);

    await client.close();
  });

  test("rejected replacement subscribe keeps the cached rows stale with the banner", async () => {
    let subscribeAttempts = 0;
    const rejected = Promise.withResolvers<string>();
    const fake = installFakeTauriChannel({
      onSubscribe: () => {
        subscribeAttempts += 1;
        if (subscribeAttempts === 1) return null;
        throw { code: "frame_too_large", message: "subscribe frame exceeds 1 MiB", retryable: false };
      },
    });
    cleanup = () => fake.cleanup();

    let nowMs = 1_765_368_000_000;
    const client = createShellChannelClient({
      ids: makeTranscriptIds(),
      clock: { nowMs: () => nowMs, now: () => new Date(nowMs).toISOString() },
      onTransportError: (err) => rejected.resolve(err.code),
    });
    await client.connect();
    const sub = client.subscribeTopics(["tasks"]);
    const welcomeFrame = {
      type: "welcome",
      coreVersion: "0.1.0",
      protocolVersion: { major: 1, minor: 0 },
      bootId: "boot_01J00000000000000000000001",
      serverTime: "2026-12-10T12:00:00.000Z",
    };
    const goldenSnapshot = loadGoldenTranscript("basic.ndjson").find((e) => e.frame["type"] === "snapshot");
    expect(goldenSnapshot).toBeDefined();

    // Cache a snapshot with one row.
    fake.emit({ kind: "state", state: "connected" });
    fake.emit({ kind: "frame", frame: welcomeFrame });
    fake.emit({ kind: "frame", frame: { ...goldenSnapshot?.frame, subscriptionId: sub.id } });
    expect(client.isStale()).toBe(false);
    expect(sub.getState().rows.size).toBe(1);

    // Disconnect, reconnect, and the replacement subscribe is rejected (non-retryable).
    fake.emit({ kind: "state", state: "reconnecting", cause: "closed" });
    nowMs += 1_200;
    fake.emit({ kind: "state", state: "connected" });
    fake.emit({ kind: "frame", frame: welcomeFrame });
    expect(await rejected.promise).toBe("frame_too_large");
    expect(subscribeAttempts).toBe(2);
    expect(sub.getError()?.code).toBe("frame_too_large");

    // The old rows are still on screen and no replacement snapshot will come: they stay stale.
    expect(sub.getState().hasSnapshot).toBe(false);
    expect(sub.getState().rows.size).toBe(1);
    expect(client.isStale()).toBe(true);
    expect(client.getConnection().staleSince).not.toBeNull();
    expect(visibleCoreBanner(client.getConnection(), nowMs)?.status).toBe("core.reconnecting");

    // A later reconnect does not resend the rejected payload and still leaves the rows stale.
    fake.emit({ kind: "state", state: "reconnecting", cause: "closed" });
    fake.emit({ kind: "state", state: "connected" });
    fake.emit({ kind: "frame", frame: welcomeFrame });
    await Promise.resolve();
    expect(subscribeAttempts).toBe(2);
    expect(client.isStale()).toBe(true);

    // Releasing the subject clears the stale state for the rest of the frame.
    sub.unsubscribe();
    expect(client.isStale()).toBe(false);

    await client.close();
  });
});
