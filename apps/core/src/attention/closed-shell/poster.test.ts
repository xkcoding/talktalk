import { expect, test } from "bun:test";

import { drive } from "../../kernel/fakes.ts";
import { POST_BOUND_MS } from "./poster.ts";
import { posterFixture } from "./testing.ts";

const input = { identifier: "notify:a", title: "躬行 · 任务", body: "不要记录文本 $(echo 1)" };
test.each(["identifier", "title", "body"] as const)(
  "reject control characters and format characters in %s before helper access",
  async (field) => {
    const f = posterFixture();
    let recoveries = 0;
    f.poster.subscribeAvailable(() => recoveries++);
    for (const control of ["\u202e", "\u200b", "\0", "\n", "\u007f", "\u0085"]) {
      expect(await f.poster.post({ ...input, [field]: input[field] + control })).toBe("invalid_content");
    }
    expect(f.control.checks).toBe(0);
    expect(f.calls).toEqual([]);
    expect(await f.poster.post(input)).toBe("posted");
    expect(recoveries).toBe(0);
  },
);

test.each([
  [0, "posted"],
  [1, "failed"],
  [2, "failed"],
  [3, "permission_denied"],
  [4, "permission_not_determined"],
  [91, "failed"],
] as const)("INV-CLOSED-003: exit %i maps to %s without retry", async (code, expected) => {
  const f = posterFixture();
  f.control.code = code;
  expect(await f.poster.post(input)).toBe(expected);
  expect(f.posts()).toEqual([
    {
      argv: [
        "/A B/talktalk.app/Contents/Helpers/Notifier.app/Contents/MacOS/notifier",
        "post",
        "--id",
        input.identifier,
        "--title",
        input.title,
        "--body",
        input.body,
      ],
      env: {},
    },
  ]);
  expect(f.logs.join("")).not.toContain(input.body);
  if (code === 91) expect(f.logs).toEqual(["post exit 91"]);
});

test.each([{ missing: true }, { seal: 1 }, { id: "wrong" }, { signer: "Authority=other" }])(
  "INV-CLOSED-003: reject missing or mismatched helper %j",
  async (change) => {
    const f = posterFixture();
    Object.assign(f.control, change);
    expect(await f.poster.post(input)).toBe("poster_unavailable");
    expect(f.posts()).toHaveLength(0);
    expect(f.logs).toEqual(["poster_unavailable"]);
  },
);
test("INV-CLOSED-003: kill a hung helper once at the shared deadline", async () => {
  const f = posterFixture();
  f.control.hang = true;
  expect(await drive(f.ports.time, f.poster.post(input))).toBe("poster_timeout");
  expect(f.ports.clock.monotonicMs()).toBe(POST_BOUND_MS);
  expect(f.control.kills).toBe(1);
  expect(f.posts()).toHaveLength(1);
});
test("a throwing availability listener cannot undo a post or block another listener", async () => {
  const f = posterFixture();
  let recoveries = 0;
  f.poster.subscribeAvailable(() => {
    throw new Error(input.body);
  });
  f.poster.subscribeAvailable(() => recoveries++);
  f.control.missing = true;
  expect(await f.poster.status()).toBe("unknown");
  f.control.missing = false;
  expect(await f.poster.post(input)).toBe("posted");
  expect(await f.poster.status()).toBe("authorized");
  expect(f.posts()).toHaveLength(1);
  expect(recoveries).toBe(1);
  expect(f.logs).toEqual(["poster_unavailable", "availability listener failed"]);
});
test("share identity verification across concurrent requests and report recovery", async () => {
  const f = posterFixture();
  let recovered = 0;
  f.poster.subscribeAvailable(() => recovered++);
  f.control.missing = true;
  expect(await f.poster.status()).toBe("unknown");
  f.control.missing = false;
  expect(await Promise.all([f.poster.status(), f.poster.post(input)])).toEqual(["authorized", "posted"]);
  expect(recovered).toBe(1);
  expect(f.calls.filter((c) => c.argv[0] === "/usr/bin/codesign")).toHaveLength(3);
  const out = posterFixture("/tmp/talktalk-core");
  expect(await out.poster.post(input)).toBe("poster_unavailable");
  expect(out.calls).toEqual([]);
});
