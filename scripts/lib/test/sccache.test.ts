import { expect, test } from "bun:test";

import { CACHE_SIZE, sccacheDecision, type SccacheDeps } from "../sccache.ts";

const SCCACHE = "/opt/homebrew/bin/sccache";
const ROOT = "/repo";

const deps = (overrides: Partial<SccacheDeps> = {}): SccacheDeps => ({
  which: (name) => (name === "sccache" ? SCCACHE : null),
  probe: () => true,
  ...overrides,
});

test("sccache on PATH and usable: cargo gets the wrapper, client-side mode, a cache budget and the base dir", () => {
  const decision = sccacheDecision({ PATH: "/bin" }, ROOT, deps());
  expect(decision.env).toEqual({
    RUSTC_WRAPPER: SCCACHE,
    SCCACHE_CLIENT_SIDE: "1",
    SCCACHE_CACHE_SIZE: CACHE_SIZE,
    SCCACHE_BASEDIRS: ROOT,
    SCCACHE_BASEDIRS_VERBATIM_ENV_DEPS: "CARGO_MANIFEST_DIR,CARGO_MANIFEST_PATH",
  });
  expect(decision.note).toBe(`sccache on (${SCCACHE})`);
});

test.each([
  ["TT_NO_SCCACHE=1", { TT_NO_SCCACHE: "1" }, deps(), "TT_NO_SCCACHE=1"],
  ["the caller's RUSTC_WRAPPER (even empty)", { RUSTC_WRAPPER: "" }, deps(), "the caller set RUSTC_WRAPPER"],
  [
    "the caller's CARGO_BUILD_RUSTC_WRAPPER",
    { CARGO_BUILD_RUSTC_WRAPPER: "x" },
    deps(),
    "the caller set RUSTC_WRAPPER",
  ],
  ["CI", { CI: "true" }, deps(), "CI"],
  ["a Codex sandbox", { CODEX_SANDBOX: "seatbelt" }, deps(), "inside a Codex sandbox"],
  ["sccache not on PATH", {}, deps({ which: () => null }), "not on PATH"],
  ["a failing probe (sandbox denies its IPC)", {}, deps({ probe: () => false }), "probe failed"],
])("off for %s: cargo's environment is left alone", (_case, env, injected, reason) => {
  const decision = sccacheDecision(env, ROOT, injected);
  expect(decision.env).toEqual({});
  expect(decision.note).toContain(reason);
});

test("the caller's sccache settings win over the gate's defaults", () => {
  const env = { SCCACHE_CACHE_SIZE: "2G", SCCACHE_BASEDIRS: "", SCCACHE_CLIENT_SIDE: "0" };
  const decision = sccacheDecision(env, ROOT, deps());
  expect(decision.env).toMatchObject({ SCCACHE_CACHE_SIZE: "2G", SCCACHE_BASEDIRS: "", SCCACHE_CLIENT_SIDE: "0" });
});

test("CARGO_INCREMENTAL=1 lets incremental crates through instead of failing the build", () => {
  expect(sccacheDecision({ CARGO_INCREMENTAL: "1" }, ROOT, deps()).env).toMatchObject({
    SCCACHE_ALLOW_INCREMENTAL: "1",
  });
  expect(sccacheDecision({}, ROOT, deps()).env).not.toHaveProperty("SCCACHE_ALLOW_INCREMENTAL");
});

test("the probe sees the variables cargo will get", () => {
  let seen: Record<string, string | undefined> = {};
  sccacheDecision({ PATH: "/bin" }, ROOT, deps({ probe: (_path, env) => ((seen = { ...env }), true) }));
  expect(seen).toMatchObject({ PATH: "/bin", RUSTC_WRAPPER: SCCACHE, SCCACHE_CLIENT_SIDE: "1" });
});
