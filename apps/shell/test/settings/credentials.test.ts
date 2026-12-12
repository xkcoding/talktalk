import { describe, expect, spyOn, test } from "bun:test";

import { newId } from "@talktalk/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  CREDENTIALS_EMPTY_POEM,
  CREDENTIALS_EMPTY_SOURCE,
  CredentialsPage,
  readAndClearSecretInput,
  submitCredentialRemove,
  submitCredentialSet,
  type CredentialProjectionRow,
} from "../../src/settings/index.ts";
import { labelOf, StatusNowProvider } from "../../src/status/index.ts";
import { createCommandClient, type OutboundCommandFrame } from "../../src/transport/command-client.ts";

const NOW_ISO = "2026-12-10T14:30:00.000Z";
const NOW_MS = Date.parse(NOW_ISO);
const TEMPLATE_ID = newId("template", { next: () => "01ARZ3NDEKTSV4RRFFQ69G6T01" });

// Non-real fixture canary (not a real token format so gitleaks stays clean).
const CANARY_SECRET = "talktalk-fixture-canary-secret-9f8e7d6c";

function makeCredential(
  idBody: string,
  state: CredentialProjectionRow["state"],
  service: string,
  account: string,
): CredentialProjectionRow {
  return {
    entity: "credential",
    id: newId("cred", { next: () => idBody }),
    version: 1,
    asOf: NOW_ISO,
    state,
    since: NOW_ISO,
    service,
    account,
    kind: "token",
    usedBy: [TEMPLATE_ID],
  };
}

function makeClient() {
  const sent: OutboundCommandFrame[] = [];
  let seq = 0;
  const client = createCommandClient({
    sender: {
      sendCommand: (frame) => {
        sent.push(frame);
      },
    },
    clock: { now: () => NOW_ISO },
    ids: {
      next: () => {
        seq += 1;
        return `01ARZ3NDEKTSV4RRFFQ69G6C${String(seq).padStart(2, "0")}`;
      },
    },
  });
  client.onConnected(1);
  return { client, sent };
}

describe("INV-SURFACE-005 settings: credentials page", () => {
  test("renders all five registry states, never shows reveal/copy controls, and shows keychain-denied block with no button", () => {
    const rows: readonly CredentialProjectionRow[] = [
      makeCredential("01ARZ3NDEKTSV4RRFFQ69G7001", "not_set", "github", "owner"),
      makeCredential("01ARZ3NDEKTSV4RRFFQ69G7002", "checking", "sentry", "upload"),
      makeCredential("01ARZ3NDEKTSV4RRFFQ69G7003", "valid", "npm", "xkcoding"),
      makeCredential("01ARZ3NDEKTSV4RRFFQ69G7004", "invalid", "vercel", "deploy"),
    ];

    const html = renderToStaticMarkup(
      createElement(
        StatusNowProvider,
        { value: () => NOW_MS },
        createElement(CredentialsPage, {
          credentials: rows,
          templateNames: { [TEMPLATE_ID]: "talktalk" },
          onSetCredential: () => undefined,
          onRemoveCredential: () => undefined,
        }),
      ),
    );

    expect(html).toContain(labelOf("credential.not_set"));
    expect(html).toContain(labelOf("credential.checking"));
    expect(html).toContain(labelOf("credential.valid"));
    expect(html).toContain(labelOf("credential.invalid"));
    expect(html).toContain("值不显示");
    expect(html).not.toContain("显示值");
    expect(html).not.toContain("复制值");
    expect(html).not.toContain("查看明文");

    const deniedRows: readonly CredentialProjectionRow[] = [
      makeCredential("01ARZ3NDEKTSV4RRFFQ69G7005", "keychain_denied", "npm", "xkcoding"),
    ];
    const deniedHtml = renderToStaticMarkup(
      createElement(
        StatusNowProvider,
        { value: () => NOW_MS },
        createElement(CredentialsPage, {
          credentials: deniedRows,
          templateNames: { [TEMPLATE_ID]: "talktalk" },
          onSetCredential: () => undefined,
          onRemoveCredential: () => undefined,
        }),
      ),
    );
    expect(deniedHtml).toContain(labelOf("credential.keychain_denied"));
    const blockMatch = /data-slot="keychain-denied-block"[\s\S]*?<\/div>/.exec(deniedHtml);
    expect(blockMatch).not.toBeNull();
    const blockHtml = blockMatch?.[0] ?? "";
    expect(blockHtml).toContain("钥匙串访问");
    expect(blockHtml).toContain("躬行核心");
    expect(blockHtml).not.toContain("<button");
  });

  test("INV-SURFACE-005: canary credential is sent once, cleared synchronously, and absent from DOM, console, storage, and CommandClient pending map", async () => {
    const row = makeCredential("01ARZ3NDEKTSV4RRFFQ69G7003", "valid", "npm", "xkcoding");
    const { client, sent } = makeClient();
    const logSpy = spyOn(console, "log");
    const warnSpy = spyOn(console, "warn");
    const errSpy = spyOn(console, "error");
    const infoSpy = spyOn(console, "info");

    try {
      const enterHtml = renderToStaticMarkup(
        createElement(
          StatusNowProvider,
          { value: () => NOW_MS },
          createElement(CredentialsPage, {
            credentials: [row],
            templateNames: { [TEMPLATE_ID]: "talktalk" },
            initialEnterId: row.id,
            onSetCredential: () => undefined,
            onRemoveCredential: () => undefined,
          }),
        ),
      );
      expect(enterHtml).toContain('type="password"');
      expect(enterHtml).toContain('autoComplete="off"');
      expect(enterHtml).not.toContain(CANARY_SECRET);

      // Simulate uncontrolled password input submission: value read once and wiped synchronously.
      const fakeInput = { value: CANARY_SECRET };
      const captured = readAndClearSecretInput(fakeInput);
      expect(fakeInput.value).toBe("");
      expect(captured).toBe(CANARY_SECRET);

      const promise = submitCredentialSet(client, {
        credentialId: row.id,
        service: row.service,
        account: row.account,
        kind: row.kind,
        value: captured,
      });
      expect(sent).toHaveLength(1);
      expect(sent[0]?.name).toBe("credential.set");

      const cmdId = sent[0]?.commandId ?? newId("cmd", { next: () => "01ARZ3NDEKTSV4RRFFQ69G6C01" });
      client.handleResult({
        type: "result",
        commandId: cmdId,
        ok: true,
        receipt: { commandId: cmdId, at: NOW_ISO, seq: 1, duplicate: false },
        value: { credentialId: row.id },
      });
      const outcome = await promise;
      expect(outcome.ok).toBe(true);

      // After submit settles: CommandClient pending map holds 0 entries and no canary.
      expect(client.pendingCount()).toBe(0);
      expect(client.pendingIds()).toEqual([]);

      // Rendered DOM after update shows only state, never the canary.
      const afterHtml = renderToStaticMarkup(
        createElement(
          StatusNowProvider,
          { value: () => NOW_MS },
          createElement(CredentialsPage, {
            credentials: [{ ...row, state: "checking" }],
            templateNames: { [TEMPLATE_ID]: "talktalk" },
            onSetCredential: () => undefined,
            onRemoveCredential: () => undefined,
          }),
        ),
      );
      expect(afterHtml).toContain(labelOf("credential.checking"));
      expect(afterHtml).not.toContain(CANARY_SECRET);

      // Console spies hold no canary.
      for (const spy of [logSpy, warnSpy, errSpy, infoSpy]) {
        const dumped = JSON.stringify(spy.mock.calls);
        expect(dumped).not.toContain(CANARY_SECRET);
      }

      // Global storage (if present in runtime) holds no canary.
      if (typeof globalThis.localStorage !== "undefined") {
        for (let i = 0; i < globalThis.localStorage.length; i += 1) {
          const key = globalThis.localStorage.key(i);
          if (key !== null) {
            expect(globalThis.localStorage.getItem(key) ?? "").not.toContain(CANARY_SECRET);
          }
        }
      }
      if (typeof globalThis.sessionStorage !== "undefined") {
        for (let i = 0; i < globalThis.sessionStorage.length; i += 1) {
          const key = globalThis.sessionStorage.key(i);
          if (key !== null) {
            expect(globalThis.sessionStorage.getItem(key) ?? "").not.toContain(CANARY_SECRET);
          }
        }
      }
    } finally {
      logSpy.mockRestore();
      warnSpy.mockRestore();
      errSpy.mockRestore();
      infoSpy.mockRestore();
    }
  });

  test("remove dialog restates reference and dependents with Cancel default/leading and 删除 button; empty state shows poem", async () => {
    const row = makeCredential("01ARZ3NDEKTSV4RRFFQ69G7003", "valid", "npm", "xkcoding");
    const { client, sent } = makeClient();

    const removeHtml = renderToStaticMarkup(
      createElement(
        StatusNowProvider,
        { value: () => NOW_MS },
        createElement(CredentialsPage, {
          credentials: [row],
          templateNames: { [TEMPLATE_ID]: "talktalk" },
          initialRemoveId: row.id,
          onSetCredential: () => undefined,
          onRemoveCredential: () => undefined,
        }),
      ),
    );

    expect(removeHtml).toContain('data-slot="credential-remove-dialog"');
    expect(removeHtml).toContain("npm · xkcoding");
    expect(removeHtml).toContain("talktalk");
    const dialogMatch = /data-slot="credential-remove-dialog"[\s\S]*$/.exec(removeHtml);
    const dialogHtml = dialogMatch?.[0] ?? "";
    const cancelIdx = dialogHtml.indexOf(">取消<");
    const removeIdx = dialogHtml.indexOf(">删除<");
    expect(cancelIdx).toBeGreaterThan(-1);
    expect(removeIdx).toBeGreaterThan(cancelIdx);
    expect(dialogHtml).toContain('data-default-action="true"');
    expect(sent).toHaveLength(0);

    const removePromise = submitCredentialRemove(client, { credentialId: row.id });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.name).toBe("credential.remove");
    const cmdId = sent[0]?.commandId ?? newId("cmd", { next: () => "01ARZ3NDEKTSV4RRFFQ69G6C01" });
    client.handleResult({
      type: "result",
      commandId: cmdId,
      ok: true,
      receipt: { commandId: cmdId, at: NOW_ISO, seq: 1, duplicate: false },
      value: {},
    });
    expect((await removePromise).ok).toBe(true);

    const emptyHtml = renderToStaticMarkup(
      createElement(CredentialsPage, {
        credentials: [],
        onAddCredential: () => undefined,
        onSetCredential: () => undefined,
        onRemoveCredential: () => undefined,
      }),
    );
    expect(emptyHtml).toContain(CREDENTIALS_EMPTY_POEM);
    expect(emptyHtml).toContain(CREDENTIALS_EMPTY_SOURCE);
  });
});
