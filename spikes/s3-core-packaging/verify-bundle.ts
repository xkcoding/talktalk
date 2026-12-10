// Bundle verifier for spike S3 (ADR 0003 §2.8: "signatures, entitlements per binary, LaunchAgent plist
// and BundleProgram"). Exits non-zero on any mismatch.
//
//   bun verify-bundle.ts [path/to/App.app] [--bundle-id id] [--signature adhoc|certificate] [--json]
//
// The agent label and the core's signing identifier are expected to be "<bundle id>.core".
//
// Checks:
//   1. codesign --verify --strict --deep passes for the whole bundle
//   2. every Mach-O under Contents/MacOS is expected (shell executable + core only)
//   3. core: identifier, hardened runtime, re-signed (not linker-signed), entitlements == {allow-jit}
//   4. shell executable and app: identifier == CFBundleIdentifier, hardened runtime, no cs.* entitlements
//   5. core and app signed by the same signer (both ad-hoc, or the same leaf certificate)
//   6. LaunchAgent plist: location, Label, BundleProgram → existing executable, AssociatedBundleIdentifiers,
//      no absolute Program
//   7. Info.plist: CFBundleIdentifier, LSMinimumSystemVersion >= 13 (SMAppService)
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const bundleId = flag("--bundle-id") ?? "dev.talktalk.spike.s3";
const EXPECT = {
  bundleId,
  coreId: `${bundleId}.core`,
  coreRel: "Contents/MacOS/talktalk-core",
  label: `${bundleId}.core`,
  coreEntitlements: { "com.apple.security.cs.allow-jit": true } as Record<string, unknown>,
};
const app = args.find((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--")) ?? "shell/target/release/bundle/macos/TalkTalkS3.app";
const wantSignature = flag("--signature"); // adhoc | certificate
const asJson = args.includes("--json");

type Check = { name: string; pass: boolean; detail: string };
const checks: Check[] = [];
const check = (name: string, pass: boolean, detail: string) => checks.push({ name, pass, detail });

function run(cmd: string[], stdin?: string) {
  const p = Bun.spawnSync(cmd, { stdin: stdin === undefined ? "ignore" : Buffer.from(stdin), stdout: "pipe", stderr: "pipe" });
  return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
}
function plistJson(path: string): Record<string, unknown> {
  const r = run(["/usr/bin/plutil", "-convert", "json", "-o", "-", path]);
  if (r.code !== 0) throw new Error(`plutil ${path}: ${r.err.trim()}`);
  return JSON.parse(r.out) as Record<string, unknown>;
}
function entitlements(path: string): Record<string, unknown> {
  const r = run(["/usr/bin/codesign", "-d", "--entitlements", "-", "--xml", path]);
  if (r.code !== 0) throw new Error(`codesign entitlements ${path}: ${r.err.trim()}`);
  if (!r.out.trim()) return {};
  const j = run(["/usr/bin/plutil", "-convert", "json", "-o", "-", "-"], r.out);
  return JSON.parse(j.out) as Record<string, unknown>;
}
type SigInfo = { identifier?: string; flags: string; adhoc: boolean; runtime: boolean; linkerSigned: boolean; authorities: string[]; team?: string; cdhash?: string };
function signature(path: string): SigInfo {
  const r = run(["/usr/bin/codesign", "-dvvv", path]); // codesign prints details on stderr
  const t = r.err;
  const m = (re: RegExp) => re.exec(t)?.[1];
  const flags = m(/flags=0x[0-9a-f]+\(([^)]*)\)/) ?? "";
  return {
    identifier: m(/^Identifier=(.+)$/m),
    flags,
    adhoc: /\badhoc\b/.test(flags),
    runtime: /\bruntime\b/.test(flags),
    linkerSigned: /linker-signed/.test(flags),
    authorities: [...t.matchAll(/^Authority=(.+)$/gm)].map((x) => x[1]!),
    team: m(/^TeamIdentifier=(.+)$/m),
    cdhash: m(/^CDHash=([0-9a-f]+)$/m),
  };
}
const isMachO = (p: string) => run(["/usr/bin/file", "-b", p]).out.includes("Mach-O");
const csKeys = (e: Record<string, unknown>) => Object.keys(e).filter((k) => k.startsWith("com.apple.security.cs."));
const eq = (a: Record<string, unknown>, b: Record<string, unknown>) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

function main(): number {
  if (!existsSync(join(app, "Contents/Info.plist"))) {
    console.error(`not an app bundle: ${app}`);
    return 2;
  }
  // 7. Info.plist
  const info = plistJson(join(app, "Contents/Info.plist"));
  const exe = String(info.CFBundleExecutable ?? "");
  check("info.bundleId", info.CFBundleIdentifier === EXPECT.bundleId, `CFBundleIdentifier=${String(info.CFBundleIdentifier)}`);
  const minOs = Number.parseFloat(String(info.LSMinimumSystemVersion ?? "0"));
  check("info.minimumSystemVersion>=13", minOs >= 13, `LSMinimumSystemVersion=${String(info.LSMinimumSystemVersion)}`);

  // 1. whole-bundle signature
  const v = run(["/usr/bin/codesign", "--verify", "--strict", "--deep", "--verbose=2", app]);
  check("codesign.verify.strict.deep", v.code === 0, v.err.trim().split("\n").slice(-2).join(" | "));

  // 2. Mach-O inventory
  const macos = join(app, "Contents/MacOS");
  const machos = readdirSync(macos).filter((f) => isMachO(join(macos, f))).sort();
  const expected = [exe, EXPECT.coreRel.split("/").pop()!].sort();
  check("macho.inventory", JSON.stringify(machos) === JSON.stringify(expected), `found=${machos.join(",")} expected=${expected.join(",")}`);

  // 3. core
  const corePath = join(app, EXPECT.coreRel);
  const core = signature(corePath);
  const coreEnt = entitlements(corePath);
  check("core.identifier", core.identifier === EXPECT.coreId, `Identifier=${core.identifier}`);
  check("core.hardenedRuntime", core.runtime, `flags=${core.flags}`);
  check("core.notLinkerSigned", !core.linkerSigned, `flags=${core.flags}`);
  check("core.entitlements==allow-jit", eq(coreEnt, EXPECT.coreEntitlements), JSON.stringify(coreEnt));

  // 4. shell executable + app
  const shellPath = join(macos, exe);
  const shell = signature(shellPath);
  const appSig = signature(app);
  const shellEnt = entitlements(shellPath);
  const appEnt = entitlements(app);
  check("shell.identifier", shell.identifier === EXPECT.bundleId && appSig.identifier === EXPECT.bundleId, `exe=${shell.identifier} app=${appSig.identifier}`);
  check("shell.hardenedRuntime", shell.runtime && appSig.runtime, `exe=${shell.flags} app=${appSig.flags}`);
  check("shell.noCodeSigningExceptions", csKeys(shellEnt).length === 0 && csKeys(appEnt).length === 0, `exe=${JSON.stringify(shellEnt)} app=${JSON.stringify(appEnt)}`);

  // 5. same signer
  const signerOf = (s: SigInfo) => (s.adhoc ? "adhoc" : `cert:${s.authorities[0] ?? "?"}|team:${s.team ?? "?"}`);
  check("signer.same(core,app)", signerOf(core) === signerOf(appSig), `core=${signerOf(core)} app=${signerOf(appSig)}`);
  if (wantSignature) {
    const kind = appSig.adhoc ? "adhoc" : "certificate";
    check(`signer.kind==${wantSignature}`, kind === wantSignature && (core.adhoc ? "adhoc" : "certificate") === wantSignature, `app=${kind}`);
  }

  // 6. LaunchAgent plist
  const plistPath = join(app, "Contents/Library/LaunchAgents", `${EXPECT.label}.plist`);
  if (!existsSync(plistPath)) {
    check("agent.plist.exists", false, plistPath);
  } else {
    const agent = plistJson(plistPath);
    const bp = String(agent.BundleProgram ?? "");
    const bpPath = join(app, bp);
    const assoc = Array.isArray(agent.AssociatedBundleIdentifiers) ? agent.AssociatedBundleIdentifiers : [];
    check("agent.plist.exists", true, `Contents/Library/LaunchAgents/${EXPECT.label}.plist`);
    check("agent.label", agent.Label === EXPECT.label, `Label=${String(agent.Label)}`);
    check("agent.bundleProgram", bp === EXPECT.coreRel && existsSync(bpPath) && (statSync(bpPath).mode & 0o111) !== 0, `BundleProgram=${bp}`);
    check("agent.noAbsoluteProgram", agent.Program === undefined, `Program=${String(agent.Program)}`);
    check("agent.associatedBundleIds", assoc.includes(EXPECT.bundleId), `AssociatedBundleIdentifiers=${JSON.stringify(assoc)}`);
  }

  const failed = checks.filter((c) => !c.pass);
  if (asJson) {
    console.log(JSON.stringify({ app, pass: failed.length === 0, coreCdhash: core.cdhash, appCdhash: appSig.cdhash, checks }, null, 2));
  } else {
    for (const c of checks) console.log(`${c.pass ? "PASS" : "FAIL"}  ${c.name.padEnd(34)} ${c.detail}`);
    console.log(`${failed.length === 0 ? "OK" : "FAILED"}: ${checks.length - failed.length}/${checks.length} checks passed (core cdhash ${core.cdhash}, app cdhash ${appSig.cdhash})`);
  }
  return failed.length === 0 ? 0 : 1;
}

try {
  process.exit(main());
} catch (e) {
  console.error(`verify-bundle error: ${String(e)}`);
  process.exit(2);
}
