import { expect, test } from "bun:test";

import { VirtualScheduler } from "../../../../../packages/testkit/src/agents/ports.ts";
import { decisionFixture } from "./decision-fixture.test.ts";
import { decisionResponse, type DecisionAuthorization } from "./decisions.ts";
import { IsolationGate } from "./isolation-gate.ts";
import { PERMISSION_METHOD, QUESTION_METHOD } from "./structured-requests.ts";

const ownerAccept = { kind: "decision", by: "owner", decision: "accept" } as const;
const ownerDecline = { kind: "decision", by: "owner", decision: "decline" } as const;
const grantAccept = { kind: "decision", by: "grant", decision: "accept" } as const;
const authorizePermissions = (fileSystem: unknown): DecisionAuthorization =>
  JSON.parse(JSON.stringify({ kind: "permissions", by: "owner", scope: "turn", permissions: { fileSystem } }));
const permissions = { network: { enabled: true }, fileSystem: { read: ["/lane/a", "/lane/b"], write: ["/lane/a"] } };
const questions = [
  {
    id: "question-1",
    header: "Pick",
    question: "Which?",
    isOther: false,
    isSecret: false,
    options: [
      { label: "A", description: "first" },
      { label: "B", description: "second" },
    ],
  },
];
const answers = { kind: "answers", by: "owner", answers: { "question-1": ["A"] } } as const;
const net = { host: "example.invalid", protocol: "https", port: 443 };

test.each(["accept", "decline"] as const)(
  "normal %s response echoes typed RPC ID, never item identity",
  async (decision) => {
    const h = await decisionFixture();
    expect((await h.send({ kind: "decision", by: "owner", decision }, decision)).ok).toBe(true);
    expect(h.frames).toEqual([{ id: 0, result: { decision } }]);
  },
);

test("task grants produce per-request accept rather than session approval", async () => {
  const h = await decisionFixture();
  expect((await h.send(grantAccept)).ok).toBe(true);
  expect(h.frames).toEqual([{ id: 0, result: { decision: "accept" } }]);
});

test.each(
  [[], ["decline"], ["cancel"], ["accept", "unexpected"]].map((availableDecisions) => ({ availableDecisions })),
)("unavailable or invalid accept list %j emits no response", async ({ availableDecisions }) => {
  const h = await decisionFixture(undefined, { availableDecisions });
  expect((await h.send(ownerAccept)).ok).toBe(false);
  expect(h.frames).toEqual([]);
});

test("decline remains allowed when omitted from S4 availableDecisions", async () => {
  const h = await decisionFixture(undefined, {
    availableDecisions: ["accept", { acceptWithExecpolicyAmendment: { execpolicy_amendment: ["git"] } }, "cancel"],
  });
  expect((await h.send(ownerDecline, "decline")).ok).toBe(true);
  expect(h.frames).toEqual([{ id: 0, result: { decision: "decline" } }]);
});

test("decline survives a malformed decision list", async () => {
  const h = await decisionFixture(undefined, { availableDecisions: [null] });
  expect((await h.send(ownerDecline, "decline")).ok).toBe(true);
});

test.each([
  "acceptForSession",
  "cancel",
  { acceptWithExecpolicyAmendment: { execpolicy_amendment: ["git"] } },
  { applyNetworkPolicyAmendment: { network_policy_amendment: { host: "example.invalid", action: "allow" } } },
])("forbidden decision %j is never rendered", async (decision) => {
  const h = await decisionFixture();
  // Deliberately exercise an untyped integration boundary.
  const authorization: DecisionAuthorization = JSON.parse(JSON.stringify({ ...ownerAccept, decision }));
  expect(decisionResponse(h.sending(), authorization).ok).toBe(false);
});

test("incomplete or conflicting action context requires owner review", async () => {
  const h = await decisionFixture(undefined, { command: "different" });
  expect((await h.send(grantAccept)).ok).toBe(false);
  expect(h.frames).toEqual([]);
  expect(decisionResponse(h.sending(), ownerAccept).ok).toBe(true);
});

test.each(["completed", "failed", "declined"])(
  "file approvals preserve grantRoot and final %s separately",
  async (status) => {
    const h = await decisionFixture("item/fileChange/requestApproval", {
      grantRoot: "/lane",
      changes: [{ path: "/lane/a", kind: { type: "add" }, diff: "+ok" }],
    });
    expect(h.entry?.context.request.grantRoot).toBe("/lane");
    expect((await h.send(ownerAccept)).ok).toBe(true);
    await h.book.consume(
      {
        kind: "notification",
        method: "item/completed",
        params: { threadId: "thread", turnId: "turn", item: { id: "item", type: "fileChange", status } },
      },
      h.source(4),
    );
    expect(h.book.snapshot().requests[0]).toMatchObject({
      state: "written",
      authorizedDecision: "accept",
      itemStatus: status,
    });
  },
);

test("a destination grant requires matching host, protocol and known port", async () => {
  const h = await decisionFixture(undefined, { networkApprovalContext: { host: net.host, protocol: net.protocol } });
  const authority = { ...grantAccept, network: net, releasesDestination: true } as const;
  expect(decisionResponse(h.sending(), authority, net).ok).toBe(true);
  for (const destination of [
    { ...net, port: 8443 },
    { ...net, host: "other.invalid" },
    { ...net, protocol: "http" },
  ])
    expect(decisionResponse(h.sending(), authority, destination).ok).toBe(false);
  expect(h.events.at(-1)).toMatchObject({ action: { kind: "network" } });
});

test("missing port never becomes a grant to all ports; explicit owner uncertainty is required", async () => {
  const h = await decisionFixture(undefined, { networkApprovalContext: { host: net.host, protocol: net.protocol } });
  expect(decisionResponse(h.sending(), { ...grantAccept, network: net, releasesDestination: true }).ok).toBe(false);
  expect(decisionResponse(h.sending(), { ...ownerAccept, network: net, releasesDestination: true }).ok).toBe(false);
  const unknown = { ...net, port: null };
  expect(decisionResponse(h.sending(), { ...grantAccept, network: unknown, releasesDestination: true }).ok).toBe(false);
  expect(decisionResponse(h.sending(), { ...ownerAccept, network: unknown, releasesDestination: true }).ok).toBe(true);
  expect(decisionResponse(h.sending(), { ...ownerAccept, network: unknown }).ok).toBe(false);
});

test("multiple destination requests each need their own decision despite possible upstream release", async () => {
  const first = await decisionFixture(undefined, {
    networkApprovalContext: { host: net.host, protocol: net.protocol },
  });
  const second = await decisionFixture(undefined, {
    networkApprovalContext: { host: net.host, protocol: net.protocol },
  });
  const allowed = { ...ownerAccept, network: { ...net, port: null }, releasesDestination: true } as const;
  expect((await first.send(allowed)).ok).toBe(true);
  expect(second.frames).toEqual([]);
  expect(second.entry?.state).toBe("open");
});

test("permission requests persist requested scope and render only owner-approved subset for the turn", async () => {
  const h = await decisionFixture(PERMISSION_METHOD, { permissions });
  expect(h.entry?.permissions).toEqual(permissions);
  expect(h.events.at(-1)).toMatchObject({ action: { kind: "sandbox_widen" } });
  const subset = { fileSystem: { read: ["/lane/b"], write: null } };
  expect((await h.send({ kind: "permissions", by: "owner", permissions: subset, scope: "turn" })).ok).toBe(true);
  expect(h.frames).toEqual([{ id: 0, result: { permissions: subset, scope: "turn" } }]);
});

test("permission denial grants nothing and retains explicit turn scope", async () => {
  const h = await decisionFixture(PERMISSION_METHOD, { permissions });
  expect((await h.send(ownerDecline, "decline")).ok).toBe(true);
  expect(h.frames).toEqual([{ id: 0, result: { permissions: {}, scope: "turn" } }]);
});

test.each(["session", "grant", "extra-path", "network"])("permission %s widening is refused", async (kind) => {
  const h = await decisionFixture(PERMISSION_METHOD, { permissions: { ...permissions, network: null } });
  const authorization: DecisionAuthorization = JSON.parse(
    JSON.stringify({
      kind: "permissions",
      by: kind === "grant" ? "grant" : "owner",
      scope: kind === "session" ? "session" : "turn",
      permissions:
        kind === "network"
          ? { network: { enabled: true } }
          : { fileSystem: { read: [kind === "extra-path" ? "/outside" : "/lane/a"], write: null } },
    }),
  );
  expect((await h.send(authorization)).ok).toBe(false);
  expect(h.frames).toEqual([]);
});

test("entry subsets retain deny exclusions and cannot raise glob depth", async () => {
  const deny = { path: { type: "path", path: "/lane/private" }, access: "deny" };
  const read = { path: { type: "glob_pattern", pattern: "/lane/**" }, access: "read" };
  const fs = { read: null, write: null, globScanMaxDepth: 2, entries: [read, deny] };
  const h = await decisionFixture(PERMISSION_METHOD, { permissions: { network: null, fileSystem: fs } });
  expect(decisionResponse(h.sending(), authorizePermissions(fs)).ok).toBe(true);
  expect(decisionResponse(h.sending(), authorizePermissions({ ...fs, entries: [read] })).ok).toBe(false);
  expect(decisionResponse(h.sending(), authorizePermissions({ ...fs, globScanMaxDepth: 3 })).ok).toBe(false);
});

test("question requests preserve original IDs and never turn autoResolutionMs into an answer", async () => {
  const h = await decisionFixture(QUESTION_METHOD, { questions, autoResolutionMs: 0, isBlocking: false });
  expect(h.observed.ok).toBe(true);
  expect(h.events.at(-1)).toMatchObject({
    type: "question.asked",
    questions: [{ id: "question-1", text: "Which?", options: ["A", "B"] }],
  });
  expect(h.frames).toEqual([]);
  expect(h.entry?.questions).toEqual(questions);
  expect(JSON.stringify(h.saved())).not.toContain("autoResolutionMs");
  expect((await h.send(answers, "answers")).ok).toBe(true);
  expect(h.frames).toEqual([{ id: 0, result: { answers: { "question-1": { answers: ["A"] } } } }]);
});

test("late question answers after clearing emit no bytes", async () => {
  const h = await decisionFixture(QUESTION_METHOD, { questions });
  await h.book.consume(
    { kind: "notification", method: "serverRequest/resolved", params: { threadId: "thread", requestId: 0 } },
    h.source(3),
  );
  expect((await h.send(answers, "answers")).ok).toBe(false);
  expect(h.frames).toEqual([]);
});

test.each(["wrong-id", "extra-id", "invalid-option", "grant"])("question %s answer is refused", async (kind) => {
  const h = await decisionFixture(QUESTION_METHOD, { questions });
  const authorization: DecisionAuthorization = JSON.parse(
    JSON.stringify({
      ...answers,
      by: kind === "grant" ? "grant" : "owner",
      answers:
        kind === "wrong-id"
          ? { other: ["A"] }
          : kind === "extra-id"
            ? { ...answers.answers, other: ["A"] }
            : { "question-1": [kind === "invalid-option" ? "unknown" : "A"] },
    }),
  );
  expect((await h.send(authorization, "answers")).ok).toBe(false);
  expect(h.frames).toEqual([]);
});

test("secret free-text answers go directly to the host and never into the request snapshot", async () => {
  const h = await decisionFixture(QUESTION_METHOD, { questions: [{ ...questions[0], isSecret: true, options: null }] });
  expect(
    (await h.send({ kind: "answers", by: "owner", answers: { "question-1": ["synthetic-secret"] } }, "answers")).ok,
  ).toBe(true);
  expect(JSON.stringify(h.saved())).not.toContain("synthetic-secret");
  expect(JSON.stringify(h.events)).not.toContain("synthetic-secret");
});

test("duplicate question IDs and malformed permission requests fail before publication", async () => {
  for (const h of [
    await decisionFixture(QUESTION_METHOD, { questions: [...questions, ...questions] }),
    await decisionFixture(PERMISSION_METHOD, { permissions: { network: { enabled: "true" }, fileSystem: null } }),
  ]) {
    expect(h.observed.ok).toBe(false);
    expect(h.events).toEqual([]);
  }
});

test("MCP elicitation always declines, breaks isolation and stops work without owner approval", async () => {
  const declines: unknown[] = [],
    stopped: string[] = [];
  const gate = new IsolationGate(
    {
      scheduler: new VirtualScheduler(),
      rpc: { request: () => Promise.resolve({ ok: true, value: {} }) },
      stop: (reason) => {
        stopped.push(reason);
      },
      decline: (id, result) => {
        declines.push({ id, result });
        return Promise.resolve({ ok: true, value: undefined });
      },
    },
    "/lane",
  );
  await gate.observe({ kind: "request", id: "0", method: "mcpServer/elicitation/request", params: {} });
  expect(declines).toEqual([{ id: "0", result: { action: "decline", content: null, _meta: null } }]);
  expect(stopped).toEqual(["isolation_broken"]);
  expect(gate.ready).toBe(false);
});

test("malformed amendment entries invalidate accept without preventing decline", async () => {
  const h = await decisionFixture(undefined, {
    availableDecisions: ["accept", { acceptWithExecpolicyAmendment: null }],
  });
  expect(decisionResponse(h.sending(), ownerAccept).ok).toBe(false);
  expect(decisionResponse(h.sending("decline"), ownerDecline).ok).toBe(true);
});

test("redacted requested permissions cannot become a different authorized path", async () => {
  const h = await decisionFixture(PERMISSION_METHOD, {
    permissions: { network: null, fileSystem: { read: ["/lane/synthetic-secret"], write: null } },
  });
  expect(JSON.stringify(h.saved())).not.toContain("synthetic-secret");
  expect(h.entry?.context.redacted).toBe(true);
  expect((await h.send(authorizePermissions({ read: ["/lane/[redacted]"], write: null }))).ok).toBe(false);
  expect(h.frames).toEqual([]);
});

test("expired current question state cannot be queued even with owner answers", async () => {
  const h = await decisionFixture(QUESTION_METHOD, { questions });
  const entry = h.sending("answers");
  const expired = { ...entry, state: "cleared" as const };
  expect(decisionResponse(expired, answers).ok).toBe(false);
});

test("per-command permission widening is visible and cannot ride an ordinary task grant", async () => {
  const h = await decisionFixture(undefined, { additionalPermissions: permissions });
  expect(h.entry?.permissions).toEqual(permissions);
  expect(h.entry?.context.problems).toContain("additional_permissions_owner_required");
  expect((await h.send(grantAccept)).ok).toBe(false);
  expect(h.frames).toEqual([]);
  expect(decisionResponse(h.sending(), ownerAccept).ok).toBe(true);
});
