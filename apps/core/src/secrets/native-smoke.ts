/** Local manual runner. No Keychain/library/process access occurs without explicit --run. */
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

interface ProbeResult {
  readonly ok: boolean;
  readonly equal?: boolean;
  readonly reason?: string;
}
interface SmokeReport {
  readonly nativeSmoke: "passed" | "failed";
  readonly checks: Readonly<Record<string, boolean>>;
  readonly cleanup: boolean;
}
const ROOT = path.resolve(import.meta.dir, "../../../..");
const RESOURCE_ROOT = path.join(ROOT, "node_modules/.cache/c3-native-smoke-resources");
const EVIDENCE = path.join(ROOT, "apps/core/src/secrets/native-smoke-evidence.json");
const ENTITLEMENTS =
  '<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>com.apple.security.cs.allow-jit</key><true/></dict></plist>';

function inside(file: string, root: string): string {
  const resolved = realpathSync(file);
  if (!resolved.startsWith(`${realpathSync(root)}${path.sep}`)) throw new Error("resource_outside_scope");
  return resolved;
}
function execute(argv: string[], cwd: string, input?: Uint8Array): Uint8Array {
  const result = Bun.spawnSync(argv, {
    cwd,
    env: { PATH: "/usr/bin:/bin", TMPDIR: cwd },
    stdin: input ?? "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) throw new Error("smoke_subprocess_failed");
  // No stderr or child exception text is forwarded; it may include input or native diagnostics.
  return result.stdout;
}
function decode(bytes: Uint8Array): ProbeResult {
  const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
  if (!value || typeof value !== "object" || !("ok" in value) || typeof value.ok !== "boolean")
    throw new Error("probe_result_invalid");
  const equal = "equal" in value && value.equal === true;
  const reason = "reason" in value && typeof value.reason === "string" ? value.reason : undefined;
  return reason === undefined ? { ok: value.ok, equal } : { ok: value.ok, equal, reason };
}

async function run(identity: string): Promise<SmokeReport> {
  if (process.platform !== "darwin" || process.arch !== "arm64" || !/^[A-Fa-f0-9]{40}$/.test(identity))
    throw new Error("smoke_arguments_invalid");
  inside(RESOURCE_ROOT, ROOT); // Reject a symlinked resource directory outside this lane.
  // Both must be owner-provisioned throwaway keychains in this exact dedicated directory.
  const items = inside(path.join(RESOURCE_ROOT, "items.keychain-db"), RESOURCE_ROOT);
  const signing = inside(path.join(RESOURCE_ROOT, "signing.keychain-db"), RESOURCE_ROOT);
  const work = mkdtempSync(path.join(RESOURCE_ROOT, "run-"));
  chmodSync(work, 0o700);
  const first = randomBytes(32).toString("hex");
  const replacement = randomBytes(32).toString("hex");
  const checks: Record<string, boolean> = {};
  let cleanup = false;
  let original: string | undefined;
  const probe = (binary: string, action: string, value: string) => {
    const bytes = Buffer.from(JSON.stringify({ keychain: items, action, value }));
    try {
      return decode(execute([binary], work, bytes));
    } finally {
      bytes.fill(0);
    }
  };
  const build = (tag: string, signer: string) => {
    const entry = path.join(work, `${tag}.ts`);
    const binary = path.join(work, tag);
    writeFileSync(
      entry,
      `import { nativeSmokeProbe } from ${JSON.stringify(path.join(import.meta.dir, "native-smoke-probe.ts"))};\nawait nativeSmokeProbe(${JSON.stringify(tag)});\n`,
      { mode: 0o600 },
    );
    execute([process.execPath, "build", "--compile", "--no-env-file", entry, "--outfile", binary], work);
    const entitlements = path.join(work, "jit.plist");
    writeFileSync(entitlements, ENTITLEMENTS, { mode: 0o600 });
    execute(
      [
        "/usr/bin/codesign",
        "--force",
        "--sign",
        signer,
        "--keychain",
        signing,
        "--identifier",
        "dev.talktalk.credentials-smoke",
        "--options",
        "runtime",
        "--entitlements",
        entitlements,
        binary,
      ],
      work,
    );
    execute(["/usr/bin/codesign", "--verify", "--strict", binary], work);
    return binary;
  };
  try {
    original = build("first", identity);
    checks["create"] = probe(original, "create", first).ok;
    // Independent metadata-only CLI queries catch a broken FFI scope implementation.
    // No -w/-g: neither query requests the secret. Keep diagnostics out of evidence.
    const locate = (keychain?: string) =>
      Bun.spawnSync(
        [
          "/usr/bin/security",
          "find-generic-password",
          "-s",
          "dev.talktalk.credentials",
          "-a",
          "cred_00000000000000000000000C30",
          ...(keychain ? [keychain] : []),
        ],
        {
          cwd: work,
          env: { PATH: "/usr/bin:/bin", TMPDIR: work },
          stdin: "ignore",
          stdout: "ignore",
          stderr: "ignore",
        },
      ).exitCode;
    checks["presentInItemsKeychain"] = locate(items) === 0;
    // security's item-not-found exit status. Other failures do not prove absence.
    checks["absentFromDefaultSearchList"] = locate() === 44;
    const read = probe(original, "read", first);
    checks["read"] = read.ok && read.equal === true;
    checks["replace"] = probe(original, "replace", replacement).ok;
    const replaced = probe(original, "read", replacement);
    checks["replacementRead"] = replaced.ok && replaced.equal === true;
    const rebuilt = build("rebuilt", identity);
    const stable = probe(rebuilt, "read", replacement);
    checks["sameIdentityRebuild"] = stable.ok && stable.equal === true;
    const changed = build("changed", "-");
    const denied = probe(changed, "read", replacement);
    checks["changedIdentityDenied"] = !denied.ok && denied.reason === "keychain_denied";
    checks["delete"] = probe(original, "remove", replacement).ok;
    const absent = probe(original, "read", replacement);
    checks["absentAfterDelete"] = !absent.ok && absent.reason === "not_set";
  } catch {
    checks["runner"] = false;
  } finally {
    if (original) {
      try {
        const result = probe(original, "remove", replacement);
        cleanup = result.ok || result.reason === "not_set";
      } catch {
        cleanup = false;
      }
    }
    // Delete only the explicitly designated throwaway keychains. Never alter the search list/default.
    try {
      const { dlopen, FFIType, ptr } = await import("bun:ffi");
      const sec = dlopen("/System/Library/Frameworks/Security.framework/Security", {
        SecKeychainOpen: { args: [FFIType.cstring, FFIType.ptr], returns: FFIType.i32 },
        SecKeychainDelete: { args: [FFIType.ptr], returns: FFIType.i32 },
      });
      const cf = dlopen("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation", {
        CFRelease: { args: [FFIType.ptr], returns: FFIType.void },
      });
      try {
        let deleted = true;
        for (const keychain of [items, signing]) {
          const out = new BigUint64Array(1);
          const status = sec.symbols.SecKeychainOpen(Buffer.from(`${keychain}\0`), ptr(out));
          const handle = out[0];
          if (status !== 0 || !handle) {
            deleted = false;
            continue;
          }
          try {
            if (sec.symbols.SecKeychainDelete(handle) !== 0) deleted = false;
          } finally {
            cf.symbols.CFRelease(handle);
          }
        }
        cleanup = deleted && !existsSync(items) && !existsSync(signing);
      } finally {
        sec.close();
        cf.close();
      }
    } catch {
      cleanup = false;
    }
    rmSync(work, { recursive: true, force: true });
  }
  return {
    nativeSmoke:
      Object.keys(checks).length === 10 && Object.values(checks).every(Boolean) && cleanup ? "passed" : "failed",
    checks,
    cleanup,
  };
}

if (import.meta.main) {
  const identity = process.argv.find((arg) => arg.startsWith("--identity="))?.slice("--identity=".length);
  if (!process.argv.includes("--run") || !process.argv.includes("--dedicated-test-resources") || !identity) {
    console.log(
      "Native smoke is opt-in. Read NATIVE-SMOKE.md; explicit owner permission and two dedicated throwaway keychains are required.",
    );
    process.exitCode = 2;
  } else {
    let report: SmokeReport;
    try {
      report = await run(identity);
    } catch {
      report = { nativeSmoke: "failed", checks: { setup: false }, cleanup: false };
    }
    mkdirSync(path.dirname(EVIDENCE), { recursive: true });
    writeFileSync(EVIDENCE, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
    console.log(JSON.stringify(report));
    process.exitCode = report.nativeSmoke === "passed" ? 0 : 1;
  }
}
