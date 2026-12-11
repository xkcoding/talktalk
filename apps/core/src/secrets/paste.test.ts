import { expect, test } from "bun:test";

import { MemoryKeychain } from "./keychain-fake.ts";
import { credentialRef, ScopedKeychain, type Authorize } from "./keychain-port.ts";
import { OFFER_LIFETIME_MS, PasteOffers } from "./paste.ts";
import { Redactor } from "./redaction.ts";
import { SecretValue } from "./secret-value.ts";

const ref = credentialRef("cred_00000000000000000000000001");
function fixture(authorize: Authorize = () => true) {
  const backend = new MemoryKeychain();
  const port = new ScopedKeychain(backend, authorize);
  let time = 0;
  let sequence = 0;
  const timers = new Set<() => void>();
  const messages: string[] = [];
  const offers = new PasteOffers({
    keychain: port,
    redactor: new Redactor(),
    now: () => time,
    scheduler: {
      after: (_ms, callback) => {
        timers.add(callback);
        return () => {
          timers.delete(callback);
        };
      },
    },
    nextId: () => `offer_${++sequence}`,
    isOwner: (connection) => connection === "owner",
    persistMessage: (text) => {
      messages.push(text);
    },
  });
  return {
    offers,
    backend,
    port,
    timers,
    messages,
    advance: () => {
      time += OFFER_LIFETIME_MS;
    },
  };
}
function submit(offers: PasteOffers): string {
  const result = offers.submit("owner", "api_key=synthetic-paste-value");
  expect(result.ok).toBe(true);
  if (!result.ok || !result.value.offerIds[0]) throw new Error("missing_offer");
  return result.value.offerIds[0];
}

test("INV-CRED-001 paste persists redacted and saves only an explicitly confirmed ref operation", () => {
  const f = fixture();
  const id = submit(f.offers);
  expect(f.backend.calls).toHaveLength(0);
  expect(
    f.offers.save({
      connection: "owner",
      offerId: id,
      confirmationId: "synthetic-paste-confirmation",
      confirmed: false,
      operation: "create",
      ref,
    }).ok,
  ).toBe(false);
  expect(f.messages).toEqual(["api_key=[redacted]"]);
  expect(
    f.offers.save({
      connection: "stranger",
      offerId: id,
      confirmationId: "synthetic-paste-confirmation",
      confirmed: true,
      operation: "create",
      ref,
    }).ok,
  ).toBe(false);
  expect(f.backend.calls).toHaveLength(0);
  expect(
    f.offers.save({
      connection: "owner",
      offerId: id,
      confirmationId: "synthetic-paste-confirmation",
      confirmed: true,
      operation: "create",
      ref,
    }).ok,
  ).toBe(true);
  const read = f.port.read(ref, { kind: "owner", confirmationId: "synthetic-owner-confirmation" });
  expect(read.ok).toBe(true);
  if (read.ok) {
    expect(read.value.use((bytes) => new TextDecoder().decode(bytes) === "synthetic-paste-value")).toBe(true);
    read.value.dispose();
  }
  expect(
    f.offers.save({
      connection: "owner",
      offerId: id,
      confirmationId: "synthetic-paste-confirmation",
      confirmed: true,
      operation: "create",
      ref,
    }).ok,
  ).toBe(false);
  expect(f.timers.size).toBe(0);
  f.offers.dispose();
  f.backend.dispose();
});

test.each(["cancel", "timeout", "clock", "disconnect", "dispose"])("pending input is destroyed on %s", (event) => {
  const f = fixture();
  const id = submit(f.offers);
  if (event === "cancel") f.offers.cancel("owner", id);
  if (event === "timeout") for (const timer of f.timers) timer();
  if (event === "clock") f.advance();
  if (event === "disconnect") f.offers.disconnect("owner");
  if (event === "dispose") f.offers.dispose();
  expect(
    f.offers.inspectLocal("owner", id, () => {
      throw new Error("must_not_reveal");
    }).ok,
  ).toBe(false);
  expect(
    f.offers.save({
      connection: "owner",
      offerId: id,
      confirmationId: "synthetic-paste-confirmation",
      confirmed: true,
      operation: "create",
      ref,
    }).ok,
  ).toBe(false);
  expect(f.messages).toEqual(["api_key=[redacted]"]);
  expect(f.backend.calls).toHaveLength(0);
  expect(f.timers.size).toBe(0);
  f.offers.dispose();
  f.backend.dispose();
});

test("false-positive inspection is local and cannot unredact persisted text", () => {
  const f = fixture();
  const id = submit(f.offers);
  let temporary: Uint8Array | undefined;
  expect(
    f.offers.inspectLocal("owner", id, (bytes) => {
      temporary = bytes;
      expect(bytes.length > 0).toBe(true);
    }).ok,
  ).toBe(true);
  expect(temporary?.every((byte) => byte === 0)).toBe(true);
  expect(f.messages).toEqual(["api_key=[redacted]"]);
  const restarted = fixture();
  expect(restarted.offers.inspectLocal("owner", id, () => {}).ok).toBe(false);
  f.offers.dispose();
  f.backend.dispose();
  restarted.offers.dispose();
  restarted.backend.dispose();
});

test("uncertain or denied save destroys the offer and never auto-replays", () => {
  const f = fixture();
  const id = submit(f.offers);
  f.backend.failNext("uncertain", true);
  expect(
    f.offers.save({
      connection: "owner",
      offerId: id,
      confirmationId: "synthetic-paste-confirmation",
      confirmed: true,
      operation: "create",
      ref,
    }),
  ).toEqual({
    ok: false,
    reason: "uncertain",
  });
  expect(
    f.offers.save({
      connection: "owner",
      offerId: id,
      confirmationId: "synthetic-paste-confirmation",
      confirmed: true,
      operation: "create",
      ref,
    }).ok,
  ).toBe(false);
  expect(f.backend.calls).toHaveLength(1);
  expect(f.port.reconcile(ref)).toEqual({ ok: true, value: "present" });
  f.offers.dispose();
  f.backend.dispose();
});

test.each(["create", "replace"] as const)(
  "round 2: paste %s passes the owner confirmation to the independent gate",
  (operation) => {
    let allowed = true;
    const f = fixture(
      (op, stable, context) =>
        allowed &&
        op === operation &&
        stable.account === ref.account &&
        context?.kind === "owner" &&
        context.confirmationId === "synthetic-paste-confirmation",
    );
    if (operation === "replace") {
      const seed = SecretValue.fromText("synthetic-initial-value");
      f.backend.create(ref, seed);
      seed.dispose();
    }
    f.backend.calls.length = 0;
    const confirmation = {
      connection: "owner",
      confirmed: true,
      operation,
      ref,
      confirmationId: "synthetic-paste-confirmation",
    } as const;
    expect(f.offers.save({ ...confirmation, offerId: submit(f.offers) }).ok).toBe(true);
    allowed = false;
    f.backend.calls.length = 0;
    const id = submit(f.offers);
    expect(f.offers.save({ ...confirmation, offerId: id })).toEqual({ ok: false, reason: "not_permitted" });
    expect(f.backend.calls).toHaveLength(0);
    expect(f.offers.inspectLocal("owner", id, () => {}).ok).toBe(false);
    f.offers.dispose();
    f.backend.dispose();
  },
);
