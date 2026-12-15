import { expect, test } from "bun:test";

import { tid } from "../authz/testing/builders.ts";
import { defaultsFor } from "../verify/default-checks.ts";
import { commandPolicy } from "../verify/policy.ts";
import { confirmChecks, checkCommand } from "./confirm-checks.ts";
import { setup } from "./testing.ts";

async function fixture() {
  const { store, commands, run, add, rows } = setup();
  commands.register("repo.confirmChecks", confirmChecks);
  const { id, defaultChecks } = await add();
  const confirm = (checks: unknown, repoId = id) => run("repo.confirmChecks", { repoId, checks });
  const saved = () => defaultsFor(store.snapshot(["verification"]).records, id, "example", []);
  return { store, confirm, saved, rows, defaultChecks };
}
test("confirmation updates owner and verifier together including an empty list", async () => {
  const { store, confirm, saved, rows, defaultChecks } = await fixture();
  expect(await confirm(defaultChecks)).toMatchObject({ ok: true });
  expect(rows()).toMatchObject([{ checksConfirmed: true, defaultChecks }]);
  expect(saved()).toMatchObject({
    defaultChecks: "confirmed",
    checks: [{ command: "openspec validate example --strict", source: "detected" }],
  });
  expect(await confirm([])).toMatchObject({ ok: true });
  expect(rows()).toMatchObject([{ checksConfirmed: true, defaultChecks: [] }]);
  expect(saved()).toEqual({ defaultChecks: "confirmed", none: true, checks: [] });
  store.close();
});
const check = { id: "test", argv: ["bun", "run", "a;curl x"], source: "owner", sideEffects: "none" };
test("quotes preserve shell words and prevent a separate external command", async () => {
  const { store, confirm, saved } = await fixture();
  const words = ["two words", "a'b", "a;curl x", 'a"b', "$HOME", "*"];
  expect(await confirm([{ ...check, id: "words", argv: ["printf", "%s\\0", ...words] }])).toMatchObject({
    ok: true,
  });
  const [printf] = saved().checks;
  if (!printf) throw Error("missing check");
  const command = checkCommand(check.argv);
  expect(command).toBe("bun run 'a;curl x'");
  expect(commandPolicy(command)).toMatchObject({ reason: "unclassified_program" });
  const echo = Bun.spawnSync(["/bin/sh", "-c", printf.command]);
  expect(echo.exitCode).toBe(0);
  expect(echo.stdout.toString().split("\0")).toEqual([...words, ""]);
  store.close();
});
test("unknown repo, duplicate ids and external checks leave both records intact", async () => {
  const { store, confirm, defaultChecks } = await fixture();
  await confirm(defaultChecks);
  const records = () => store.snapshot(["repos", "verification"]).records;
  const before = records();
  expect(await confirm([], tid("repo", 99))).toMatchObject({ ok: false, error: { code: "not_found" } });
  for (const [second, field] of [
    [check, "id"],
    [{ ...check, id: "other", sideEffects: "external" }, "sideEffects"],
  ] as const) {
    expect(await confirm([check, second])).toMatchObject({
      ok: false,
      error: { code: "invalid_args", details: { field: `checks[1].${field}` } },
    });
    expect(records()).toEqual(before);
  }
  store.close();
});
test.each([
  ["direct", ["curl", "https://example.invalid"]],
  ["shell", ["sh", "-c", "curl x"]],
  ["unclassified script", check.argv],
] as const)("refuse %s even with sideEffects none", async (_name, argv) => {
  const { store, confirm, defaultChecks } = await fixture();
  expect(await confirm(defaultChecks)).toMatchObject({ ok: true });
  const records = () => store.snapshot(["repos", "verification"]).records;
  const before = records();
  expect(await confirm([...defaultChecks, { ...check, argv }])).toMatchObject({
    ok: false,
    error: { code: "invalid_args", details: { field: "checks[1].argv" } },
  });
  expect(records()).toEqual(before);
  store.close();
});
