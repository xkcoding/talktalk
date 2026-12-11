import { expect, test } from "bun:test";

import { effectContext } from "../../../../../packages/testkit/src/agents/ports.ts";
import { activeRecovery, approvalContext, recoveryFixture } from "./recovery-fixture.test.ts";

test("runtime isolation is fenced synchronously before asynchronous request persistence", async () => {
  const h = await recoveryFixture();
  await activeRecovery(h);
  h.isolation.observe = () => {
    h.isolation.ready = false;
    return Promise.resolve(true);
  };
  const receiving = h.receive({ method: "hook/started", params: {} });
  expect(h.lifecycle.workReady).toBe(false);
  await receiving;
  expect((await h.session.send({ text: "forbidden" }, effectContext(h.identity))).ok).toBe(false);
});

test("C2 respond uses exact current authorization and emits its typed request ID once", async () => {
  const h = await recoveryFixture();
  await activeRecovery(h, true);
  const entry = h.book.snapshot().requests[0];
  if (entry === undefined) throw new Error("fixture_request_missing");
  const answer = { kind: "decision", requestKey: entry.requestKey, decision: "accept" } as const;
  const ctx = approvalContext(h.identity, entry.requestKey);
  expect((await h.session.respond(answer, ctx)).ok).toBe(true);
  expect(h.write.frames().at(-1)).toEqual({ id: 0, result: { decision: "accept" } });
  expect((await h.session.respond(answer, ctx)).ok).toBe(false);
});

test("C13 authorization mismatch emits no response and close remains idempotent", async () => {
  const h = await recoveryFixture();
  await activeRecovery(h, true);
  const entry = h.book.snapshot().requests[0];
  if (entry === undefined) throw new Error("fixture_request_missing");
  h.control.answersCurrent = false;
  const count = h.write.attempts.length;
  expect(
    (
      await h.session.respond(
        { kind: "decision", requestKey: entry.requestKey, decision: "accept" },
        approvalContext(h.identity, entry.requestKey),
      )
    ).ok,
  ).toBe(false);
  expect(h.write.attempts).toHaveLength(count);
  await h.session.close();
  await h.session.close();
  expect(h.events.filter((event) => event.type === "session.error")).toHaveLength(1);
});
