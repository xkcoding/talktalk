import { expect, test } from "bun:test";

import { checkDrift, readGenerated } from "./check-drift.ts";
import type { ClientRequest } from "./generated/ClientRequest.ts";
import type { CommandExecutionRequestApprovalParams } from "./generated/v2/CommandExecutionRequestApprovalParams.ts";
import type { NetworkApprovalContext } from "./generated/v2/NetworkApprovalContext.ts";
import type { PermissionsRequestApprovalResponse } from "./generated/v2/PermissionsRequestApprovalResponse.ts";
import type { SandboxPolicy } from "./generated/v2/SandboxPolicy.ts";
import type { ThreadResumeParams } from "./generated/v2/ThreadResumeParams.ts";
import type { ThreadStartParams } from "./generated/v2/ThreadStartParams.ts";
import type { TurnStartParams } from "./generated/v2/TurnStartParams.ts";
import { readFileSet } from "./read-file-set.ts";
import {
  checkSchema,
  compareGenerated,
  digest,
  fingerprint,
  GENERATOR_ARGUMENTS,
  readManifest,
  verifyVersion,
  type GeneratedFiles,
} from "./schema.ts";

const pin = "codex-cli 0.177.3";
const files = (entries: Record<string, string>): GeneratedFiles =>
  new Map(Object.entries(entries).map(([name, text]) => [name, new TextEncoder().encode(text)]));
const captured = files({ "RequestId.ts": "export type RequestId = string | number;\n" });
const manifest = {
  version: pin,
  arguments: GENERATOR_ARGUMENTS,
  binarySha256: digest(new TextEncoder().encode("synthetic-generator")),
  generatedSha256: fingerprint(captured),
  canonicalization: "none" as const,
};

test.each([{ args: [] }, { args: ["--check", "--binary", ""] }, { args: ["--check", "--binary", "codex"] }])(
  "CLI refuses missing or implicit binary before filesystem/process access",
  async ({ args }) => {
    const result = await checkDrift(args).then(
      () => "unexpected success",
      (error: unknown) => (error instanceof Error ? error.message : "unknown"),
    );
    expect(result).toBe("schema_explicit_binary_required");
  },
);

test("exact pin and complete capture pass using an offline generator", async () => {
  expect(readManifest(manifest, pin)).toEqual(manifest);
  expect(
    await checkSchema(pin, manifest, captured, {
      version: () => Promise.resolve(`${pin}\n`),
      binaryDigest: () => Promise.resolve(manifest.binarySha256),
      generate: () => Promise.resolve(captured),
    }),
  ).toEqual([]);
});

test.each([
  ["added", { "RequestId.ts": "export type RequestId = string | number;\n", "New.ts": "" }, "New.ts"],
  ["deleted", {}, "RequestId.ts"],
  ["changed", { "RequestId.ts": "export type RequestId = string;\n" }, "RequestId.ts"],
] as const)("complete-set comparison detects %s files", (kind, actual, path) => {
  expect(compareGenerated(captured, files(actual))).toEqual([{ path, kind }]);
});

test("headers and formatting changes are drift until a canonicalization is certified", () => {
  expect(compareGenerated(captured, files({ "RequestId.ts": "// header\n" }))[0]?.kind).toBe("changed");
  expect(fingerprint(files({ a: "bc" }))).not.toBe(fingerprint(files({ ab: "c" })));
  expect(fingerprint(files({ a: "1", b: "2" }))).toBe(fingerprint(files({ b: "2", a: "1" })));
});

test.each(["codex-cli 0.174.0", "", "0.177.3", `${pin}\nextra`])("rejects version %j", (reported) => {
  expect(() => verifyVersion(pin, reported)).toThrow("schema_version_mismatch");
});

test.each([null, {}, { ...manifest, canonicalization: "strip-all-comments" }, { ...manifest, binarySha256: "" }])(
  "rejects malformed manifest",
  (value) => expect(() => readManifest(value, pin)).toThrow("schema_manifest_invalid"),
);

test.each(["version", "binary", "capture"] as const)("%s mismatch refuses generation", async (mismatch) => {
  let generations = 0;
  const result = await checkSchema(pin, manifest, mismatch === "capture" ? files({}) : captured, {
    version: () => Promise.resolve(mismatch === "version" ? "codex-cli 0.174.0" : pin),
    binaryDigest: () => Promise.resolve(mismatch === "binary" ? "changed" : manifest.binarySha256),
    generate: () => {
      generations += 1;
      return Promise.resolve(captured);
    },
  }).then(
    () => "unexpected success",
    (error: unknown) => (error instanceof Error ? error.message : "unknown"),
  );
  expect(result).toMatch(/^schema_/);
  expect(generations).toBe(0);
});

test("captured pin and manifest cover the complete generated file set", async () => {
  const version = (await Bun.file(`${import.meta.dir}/CODEX_VERSION`).text()).trim();
  verifyVersion(pin, version);
  const actualManifest = readManifest(await Bun.file(`${import.meta.dir}/generator-manifest.json`).json(), version);
  const actualFiles = await readGenerated(`${import.meta.dir}/generated`);
  expect(actualFiles.size).toBeGreaterThan(0);
  expect(fingerprint(actualFiles)).toBe(actualManifest.generatedSha256);
  expect(actualManifest.arguments).toContain("--experimental");
});

test("pinned generated types preserve supported policy fields and reject invented fields", async () => {
  type HasKey<T, K extends PropertyKey> = K extends keyof T ? true : false;
  type ThreadMode = NonNullable<ThreadStartParams["sandbox"]>;
  type Workspace = Extract<SandboxPolicy, { type: "workspaceWrite" }>;
  const facts: {
    threadSandbox: HasKey<ThreadStartParams, "sandbox">;
    threadSandboxPolicy: HasKey<ThreadStartParams, "sandboxPolicy">;
    resumeSandbox: HasKey<ThreadResumeParams, "sandbox">;
    turnPolicy: HasKey<TurnStartParams, "sandboxPolicy">;
    threadExternal: "externalSandbox" extends ThreadMode ? true : false;
    readableRoots: HasKey<Workspace, "readableRoots">;
    readOnlyAccess: HasKey<Workspace, "readOnlyAccess">;
    networkPort: HasKey<NetworkApprovalContext, "port">;
    experimentalDecisions: HasKey<CommandExecutionRequestApprovalParams, "availableDecisions">;
    requiredPermissionScope: {} extends Pick<PermissionsRequestApprovalResponse, "scope"> ? false : true;
    cleanup: "thread/backgroundTerminals/clean" extends ClientRequest["method"] ? true : false;
  } = {
    threadSandbox: true,
    threadSandboxPolicy: false,
    resumeSandbox: true,
    turnPolicy: true,
    threadExternal: false,
    readableRoots: false,
    readOnlyAccess: false,
    networkPort: false,
    experimentalDecisions: true,
    requiredPermissionScope: true,
    cleanup: true,
  };
  const checks: readonly [keyof typeof facts, string, RegExp][] = [
    ["threadSandbox", "v2/ThreadStartParams.ts", /\bsandbox\??:/],
    ["threadSandboxPolicy", "v2/ThreadStartParams.ts", /\bsandboxPolicy\??:/],
    ["resumeSandbox", "v2/ThreadResumeParams.ts", /\bsandbox\??:/],
    ["turnPolicy", "v2/TurnStartParams.ts", /\bsandboxPolicy\??:/],
    ["threadExternal", "v2/SandboxMode.ts", /"externalSandbox"/],
    ["readableRoots", "v2/SandboxPolicy.ts", /\breadableRoots\??:/],
    ["readOnlyAccess", "v2/SandboxPolicy.ts", /\breadOnlyAccess\??:/],
    ["networkPort", "v2/NetworkApprovalContext.ts", /\bport\??:/],
    ["experimentalDecisions", "v2/CommandExecutionRequestApprovalParams.ts", /\bavailableDecisions\??:/],
    ["requiredPermissionScope", "v2/PermissionsRequestApprovalResponse.ts", /\bscope:/],
    ["cleanup", "ClientRequest.ts", /"thread\/backgroundTerminals\/clean"/],
  ];
  for (const [key, file, pattern] of checks) {
    const source = await Bun.file(`${import.meta.dir}/generated/${file}`).text();
    expect(pattern.test(source)).toBe(facts[key]);
  }
  const mode: ThreadMode = "read-only";
  const turn: SandboxPolicy = { type: "externalSandbox", networkAccess: "restricted" };
  expect(mode).toBe("read-only");
  expect(turn.type).toBe("externalSandbox");
});

test("complete captured-file reads overlap within a fixed bound without dropping bytes", async () => {
  const names = Array.from({ length: 40 }, (_, index) => `file-${index}.ts`);
  const held = Promise.withResolvers<void>();
  let active = 0,
    peak = 0;
  const visited: string[] = [];
  const result = readFileSet(names, async (name) => {
    active += 1;
    peak = Math.max(peak, active);
    visited.push(name);
    await held.promise;
    active -= 1;
    return new TextEncoder().encode(name);
  });
  expect(visited).toHaveLength(16);
  held.resolve();
  const capturedFiles = await result;
  expect(peak).toBe(16);
  expect(visited.toSorted()).toEqual(names.toSorted());
  expect(capturedFiles.size).toBe(40);
  for (const name of names) expect(new TextDecoder().decode(capturedFiles.get(name))).toBe(name);
});

test("a file-read error rejects the full capture rather than accepting a partial fingerprint", async () => {
  const attempted: string[] = [];
  const read = (name: string) => {
    attempted.push(name);
    return name === "bad.ts"
      ? Promise.reject(new Error("synthetic-read-failure"))
      : Promise.resolve(new Uint8Array([1]));
  };
  const failure = await readFileSet(["ok.ts", "bad.ts", "last.ts"], read).catch((error: unknown) => error);
  expect(failure).toEqual(new Error("synthetic-read-failure"));
  const duplicate = await readFileSet(["same.ts", "same.ts"], read).catch((error: unknown) => error);
  expect(duplicate).toEqual(new Error("schema_read_plan_invalid"));
  expect(attempted).toEqual(["ok.ts", "bad.ts", "last.ts"]);
});

test("owner-installed 0.177.3 is the sole schema pin", () => {
  expect(() => verifyVersion("codex-cli 0.177.3", "codex-cli 0.177.3")).not.toThrow();
  expect(() => verifyVersion("codex-cli 0.173.0", "codex-cli 0.173.0")).toThrow("schema_version_mismatch");
});
