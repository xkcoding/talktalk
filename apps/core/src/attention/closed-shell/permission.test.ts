import { expect, test } from "bun:test";

import { Row } from "@talktalk/protocol";

import { readCandidate } from "../candidate-records.ts";
import { NotificationWorker } from "../candidate.ts";
import { enter, observedFixture } from "../testing/observed.ts";
import { NotificationPermissions, projectSettings, registerNotifierSettings } from "./permission.ts";
import { posterFixture } from "./testing.ts";

function setup() {
  const fixture = observedFixture();
  registerNotifierSettings(fixture.registry);
  const store = fixture.open();
  const f = posterFixture();
  const source = new NotificationPermissions(store, f.poster);
  const state = () => store.snapshot(["settings"]).records[0];
  const runs = () => f.calls.filter((c) => c.argv[1] === "status").length;
  return { ...f, source, store, time: fixture.ports.time, state, runs, fixture };
}
const frame = { type: "presence" as const, focused: true, visible: [] };
test("startup, connection and focus coalesce but a grant resumes each relevant candidate once", async () => {
  const { store, source, control, time, posts, state, runs } = setup();
  control.word = "denied";
  await source.start();
  expect(state()?.fields).toEqual({ notificationPermission: "denied" });
  const worker = new NotificationWorker(store, { poster: source, permission: source });
  await enter(store, "question", "question_one", "pending");
  await enter(store, "question", "question_two", "pending");
  worker.start();
  try {
    time.advance(0);
    await worker.idle();
    expect(posts()).toHaveLength(0);
    expect(store.snapshot(["notification_candidates"]).records.map((r) => readCandidate(r).result)).toEqual([
      "permission_denied",
      "permission_denied",
    ]);
    source.connected("one");
    source.present("one", frame);
    time.advance(9999);
    expect(runs()).toBe(1);
    control.word = "authorized";
    time.advance(1);
    await source.idle();
    time.advance(0);
    await worker.idle();
    expect(runs()).toBe(2);
    expect(posts()).toHaveLength(2);
    expect(new Set(posts().map((p) => p.argv[3])).size).toBe(2);
    expect(state()).toMatchObject({ version: 2, fields: { notificationPermission: "authorized" } });
    const row = state();
    if (!row) throw new Error("missing settings");
    const projected = projectSettings(row, {
      path: [],
      proxy: {},
      worktreeRoot: "/work",
      laneRuntime: "/runtime",
      terminalApp: "terminal",
    });
    expect(Row.decode(projected).ok).toBe(true);
    source.present("one", frame);
    time.advance(10000);
    await source.idle();
    expect(runs()).toBe(2);
    source.present("one", { ...frame, focused: false });
    source.present("one", frame);
    await source.idle();
    expect(runs()).toBe(3);
    time.advance(0);
    await worker.idle();
    expect(posts()).toHaveLength(2);
    expect(worker.failures).toEqual([]);
  } finally {
    worker.stop();
    source.stop();
    store.close();
  }
});
test("post results update the settings record, preserve provisional and ignore unknown exits", async () => {
  const { source, store, control, state, fixture, poster } = setup();
  control.word = "provisional";
  await source.start();
  for (const [code, value] of [
    [0, "provisional"],
    [3, "denied"],
    [4, "not_determined"],
    [99, "not_determined"],
    [0, "authorized"],
  ] as const) {
    control.code = code;
    await source.post({ identifier: "notify:a", title: "任务", body: "完成" });
    expect(source.get().value).toBe(value);
    expect(state()?.fields["notificationPermission"]).toBe(value);
  }
  source.stop();
  store.close();
  const reopened = fixture.open();
  expect(new NotificationPermissions(reopened, poster).get().value).toBe("authorized");
  reopened.close();
});
test("first presence covers connection and stop cancels the trailing refresh", async () => {
  const { source, store, control, runs, time } = setup();
  control.word = "denied\nauthorized";
  source.present("new", frame);
  await source.idle();
  expect(source.get().value).toBe("unknown");
  expect(runs()).toBe(1);
  source.disconnected("new");
  source.connected("new");
  source.stop();
  time.advance(10000);
  expect(runs()).toBe(1);
  store.close();
});
