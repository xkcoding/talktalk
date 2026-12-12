import { expect, test } from "bun:test";
import os from "node:os";
import path from "node:path";

import { CACHE_SIZE, probeSccache, type ProbeRun, sccacheDecision, type SccacheDeps } from "../sccache.ts";

const SCCACHE = "/opt/homebrew/bin/sccache";
const ROOT = "/repo";
const HOME = "/Users/someone";
// The gate's own server (ADR 0004 §4): never a server someone else started.
const SOCKET = `${HOME}/Library/Caches/talktalk/sccache.sock`;

const deps = (overrides: Partial<SccacheDeps> = {}): SccacheDeps => ({
  which: (name) => (name === "sccache" ? SCCACHE : null),
  probe: () => true,
  ...overrides,
});

/** Deps whose probe records whether it ran. */
const counting = () => {
  const calls: Record<string, string | undefined>[] = [];
  return { calls, deps: deps({ probe: (_path, env) => (calls.push({ ...env }), true) }) };
};

test("sccache on PATH and usable: cargo gets the wrapper, a local-only cache on a dedicated server, and the fallback", () => {
  const decision = sccacheDecision({ PATH: "/bin", HOME }, ROOT, deps());
  expect(decision.env).toEqual({
    RUSTC_WRAPPER: SCCACHE,
    SCCACHE_CLIENT_SIDE: "1",
    SCCACHE_CACHE_SIZE: CACHE_SIZE,
    SCCACHE_BASEDIRS: ROOT,
    SCCACHE_BASEDIRS_VERBATIM_ENV_DEPS: "CARGO_MANIFEST_DIR,CARGO_MANIFEST_PATH",
    SCCACHE_CONF: "/dev/null",
    SCCACHE_SERVER_UDS: SOCKET,
    SCCACHE_IGNORE_SERVER_IO_ERROR: "1",
  });
  expect(decision.note).toBe(`sccache on (${SCCACHE})`);
});

test.each([
  ["TT_NO_SCCACHE=1", { TT_NO_SCCACHE: "1" }, "TT_NO_SCCACHE"],
  ["TT_NO_SCCACHE=true", { TT_NO_SCCACHE: "true" }, "TT_NO_SCCACHE"],
  ["TT_NO_SCCACHE=0 (any non-empty value disables)", { TT_NO_SCCACHE: "0" }, "TT_NO_SCCACHE"],
  ["the caller's RUSTC_WRAPPER (even empty)", { RUSTC_WRAPPER: "" }, "the caller set RUSTC_WRAPPER"],
  ["the caller's CARGO_BUILD_RUSTC_WRAPPER", { CARGO_BUILD_RUSTC_WRAPPER: "x" }, "the caller set RUSTC_WRAPPER"],
  ["CI", { CI: "true" }, "CI"],
  ["a Codex sandbox", { CODEX_SANDBOX: "seatbelt" }, "inside a Codex sandbox"],
  ["no HOME for the server socket", { HOME: undefined }, "HOME"],
  ["an S3 bucket", { SCCACHE_BUCKET: "b" }, "SCCACHE_BUCKET"],
  ["a Redis endpoint", { SCCACHE_REDIS_ENDPOINT: "tcp://h" }, "SCCACHE_REDIS_ENDPOINT"],
  ["a GCS bucket", { SCCACHE_GCS_BUCKET: "b" }, "SCCACHE_GCS_BUCKET"],
  ["an Azure connection string", { SCCACHE_AZURE_CONNECTION_STRING: "x" }, "SCCACHE_AZURE_CONNECTION_STRING"],
  ["a WebDAV endpoint", { SCCACHE_WEBDAV_ENDPOINT: "https://h" }, "SCCACHE_WEBDAV_ENDPOINT"],
  ["the GitHub Actions cache", { SCCACHE_GHA_ENABLED: "true" }, "SCCACHE_GHA_ENABLED"],
  ["memcached", { SCCACHE_MEMCACHED_ENDPOINT: "tcp://h" }, "SCCACHE_MEMCACHED_ENDPOINT"],
  ["a multi-level chain", { SCCACHE_MULTILEVEL_CHAIN: "disk,s3" }, "SCCACHE_MULTILEVEL_CHAIN"],
  ["a config file (even empty)", { SCCACHE_CONF: "" }, "SCCACHE_CONF"],
  ["an unknown SCCACHE_ variable", { SCCACHE_FUTURE_BACKEND: "x" }, "SCCACHE_FUTURE_BACKEND"],
])("off without probing for %s: cargo's environment is left alone", (_case, extra, reason) => {
  const { calls, deps: injected } = counting();
  const decision = sccacheDecision({ HOME, ...extra }, ROOT, injected);
  expect(decision.env).toEqual({});
  expect(decision.note).toContain(reason);
  expect(calls).toHaveLength(0);
});

test.each([
  ["sccache not on PATH", deps({ which: () => null }), "not on PATH"],
  ["a failing probe (sandbox denies its IPC)", deps({ probe: () => false }), "probe failed"],
  [
    "a probe that throws (binary gone between which and spawn)",
    deps({
      probe: () => {
        throw Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" });
      },
    }),
    "probe failed",
  ],
])("off for %s: plain rustc, never a crashed gate", (_case, injected, reason) => {
  const decision = sccacheDecision({ HOME }, ROOT, injected);
  expect(decision.env).toEqual({});
  expect(decision.note).toContain(reason);
});

test("local settings the caller chose win over the gate's defaults", () => {
  const env = { HOME, SCCACHE_CACHE_SIZE: "2G", SCCACHE_BASEDIRS: "", SCCACHE_CLIENT_SIDE: "0", SCCACHE_DIR: "/c" };
  const decision = sccacheDecision(env, ROOT, deps());
  expect(decision.env).toMatchObject({ SCCACHE_CACHE_SIZE: "2G", SCCACHE_BASEDIRS: "", SCCACHE_CLIENT_SIDE: "0" });
  expect(decision.note).toBe(`sccache on (${SCCACHE})`);
});

test("the gate never talks to a server the caller pointed at: its own socket wins", () => {
  const env = { HOME, SCCACHE_SERVER_UDS: "/tmp/other.sock", SCCACHE_SERVER_PORT: "4226" };
  expect(sccacheDecision(env, ROOT, deps()).env).toMatchObject({ SCCACHE_SERVER_UDS: SOCKET });
});

test("CARGO_INCREMENTAL=1 lets incremental crates through instead of failing the build", () => {
  expect(sccacheDecision({ HOME, CARGO_INCREMENTAL: "1" }, ROOT, deps()).env).toMatchObject({
    SCCACHE_ALLOW_INCREMENTAL: "1",
  });
  expect(sccacheDecision({ HOME }, ROOT, deps()).env).not.toHaveProperty("SCCACHE_ALLOW_INCREMENTAL");
});

test("the probe sees cargo's variables but must reach a real server: no silent local fallback", () => {
  const { calls, deps: injected } = counting();
  sccacheDecision({ PATH: "/bin", HOME, SCCACHE_IGNORE_SERVER_IO_ERROR: "1" }, ROOT, injected);
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({
    PATH: "/bin",
    RUSTC_WRAPPER: SCCACHE,
    SCCACHE_CLIENT_SIDE: "1",
    SCCACHE_SERVER_UDS: SOCKET,
    SCCACHE_CONF: "/dev/null",
    SCCACHE_IGNORE_SERVER_IO_ERROR: "0",
  });
});

// The real probe, with the spawn injected.
const throwing = (): ProbeRun => {
  throw Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" });
};
// The socket directory already exists, so the probe creates nothing.
const probeEnv = { SCCACHE_SERVER_UDS: path.join(os.tmpdir(), "s.sock") };
const GONE = "/nonexistent/sccache";

test.each([
  ["exits 0", (): ProbeRun => ({ exitCode: 0 }), true],
  ["cannot be spawned (ENOENT)", throwing, false],
  [
    "times out, even if the exit code reads 0",
    (): ProbeRun => ({ exitCode: 0, exitedDueToTimeout: true, signalCode: "SIGTERM" }),
    false,
  ],
  ["is killed by a signal", (): ProbeRun => ({ exitCode: null, signalCode: "SIGKILL" }), false],
  ["exits non-zero (sandbox denies the server)", (): ProbeRun => ({ exitCode: 2 }), false],
])("the real probe when sccache %s", (_case, spawn, usable) => {
  expect(probeSccache(ROOT, spawn)(GONE, probeEnv)).toBe(usable);
});
