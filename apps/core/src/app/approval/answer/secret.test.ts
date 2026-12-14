import { expect, test } from "bun:test";

import { Redactor, REDACTED } from "../../../secrets/redaction.ts";
import { SecretValue } from "../../../secrets/secret-value.ts";
import { questionAsked } from "../questions/intake.ts";
import { ask, effects } from "../testing/actions.ts";
import { fixture, apply, opened } from "../testing/fixture.ts";
import { items } from "../testing/owner.ts";
import { answer } from "./handle.ts";
test.each(["question", "note"])(
  "INV-CRED-003: secret in %s is withheld before persistence and leaves owner item open",
  async (kind) => {
    const h = await fixture(),
      s = h.store,
      redactor = new Redactor();
    const synthetic = ["fixture", "sensitive", "marker"].join("-");
    const value = SecretValue.fromText(synthetic);
    redactor.register(value);
    value.dispose();
    s.registry.registerPersistFilter((t) => redactor.spans(t).length > 0);
    if (kind === "note") await ask(s);
    else
      await apply(s, (ctx) =>
        questionAsked(ctx, {
          ...opened(),
          type: "question.asked",
          questions: [{ id: "q", text: "Which profile?", options: [] }],
        }),
      );
    const item = items(s)[0];
    if (!item) throw Error();
    const result = await answer(
      s,
      h.ports.ids.id("cmd"),
      "owner",
      { attentionId: item.id, answer: kind === "note" ? { decision: "deny", note: synthetic } : { text: synthetic } },
      redactor,
    );
    expect(result).toMatchObject({ ok: false, error: { message: expect.stringContaining("凭证引用") } });
    expect(items(s)[0]).toMatchObject({ state: "open", context: { text: expect.stringContaining("credential ref") } });
    expect(s.snapshot(["questions", "approvals"]).rows[0]?.fields["blockedAnswer"]).toBe(REDACTED);
    expect(effects(h)).toHaveLength(0);
    for (const path of [h.path, h.path + "-wal"]) {
      const file = Bun.file(path);
      if (await file.exists()) expect((await file.text()).includes(synthetic)).toBe(false);
    }
    s.close();
  },
);
