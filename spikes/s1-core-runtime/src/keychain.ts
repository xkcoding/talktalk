// Check 5 — Keychain write/read/delete from the core.
// Primary: bun:ffi → Security.framework SecItem* API (modern, secret never leaves the process).
// Comparison: `security` CLI (simpler, but `add-generic-password -w <secret>` puts the secret on argv).
// Only service "talktalk-spike-s1" is touched. The dummy secret is random and never printed.
import { dlopen, FFIType, ptr, read, toArrayBuffer, type Pointer } from "bun:ffi";
import { randomBytes } from "node:crypto";
import { makeLogger, writeResult, type CheckResult } from "./util.ts";

const SERVICE = "talktalk-spike-s1";
const errSecSuccess = 0;
const errSecItemNotFound = -25300;
const RTLD_DEFAULT = -2n;
const kCFStringEncodingUTF8 = 0x08000100;

function loadSecurity() {
  const libc = dlopen("/usr/lib/libSystem.B.dylib", {
    dlsym: { args: [FFIType.i64, FFIType.cstring], returns: FFIType.ptr },
  });
  const cf = dlopen("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation", {
    CFStringCreateWithCString: { args: [FFIType.ptr, FFIType.cstring, FFIType.u32], returns: FFIType.ptr },
    CFDataCreate: { args: [FFIType.ptr, FFIType.ptr, FFIType.i64], returns: FFIType.ptr },
    CFDataGetLength: { args: [FFIType.ptr], returns: FFIType.i64 },
    CFDataGetBytePtr: { args: [FFIType.ptr], returns: FFIType.ptr },
    CFDictionaryCreate: {
      args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.i64, FFIType.ptr, FFIType.ptr],
      returns: FFIType.ptr,
    },
    CFRelease: { args: [FFIType.ptr], returns: FFIType.void },
  });
  const sec = dlopen("/System/Library/Frameworks/Security.framework/Security", {
    SecItemAdd: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    SecItemCopyMatching: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    SecItemDelete: { args: [FFIType.ptr], returns: FFIType.i32 },
  });
  const enc = (s: string) => Buffer.from(s + "\0", "utf8");
  // Exported data symbols (kSecClass, kCFBooleanTrue, ...) are resolved with dlsym and dereferenced.
  const addr = (name: string) => {
    const p = libc.symbols.dlsym(RTLD_DEFAULT, enc(name));
    if (!p) throw new Error(`dlsym failed: ${name}`);
    return p as Pointer;
  };
  const constant = (name: string) => read.ptr(addr(name)) as unknown as Pointer;
  const k = {
    kSecClass: constant("kSecClass"),
    kSecClassGenericPassword: constant("kSecClassGenericPassword"),
    kSecAttrService: constant("kSecAttrService"),
    kSecAttrAccount: constant("kSecAttrAccount"),
    kSecValueData: constant("kSecValueData"),
    kSecReturnData: constant("kSecReturnData"),
    kSecMatchLimit: constant("kSecMatchLimit"),
    kSecMatchLimitOne: constant("kSecMatchLimitOne"),
    kCFBooleanTrue: constant("kCFBooleanTrue"),
    keyCallBacks: addr("kCFTypeDictionaryKeyCallBacks"),
    valueCallBacks: addr("kCFTypeDictionaryValueCallBacks"),
  };
  const owned: Pointer[] = [];
  const cfstr = (s: string) => {
    const p = cf.symbols.CFStringCreateWithCString(null, enc(s), kCFStringEncodingUTF8) as Pointer;
    owned.push(p);
    return p;
  };
  const dict = (entries: [Pointer, Pointer][]) => {
    const keys = new BigUint64Array(entries.map(([kk]) => BigInt(kk)));
    const vals = new BigUint64Array(entries.map(([, v]) => BigInt(v)));
    const d = cf.symbols.CFDictionaryCreate(null, ptr(keys), ptr(vals), entries.length, k.keyCallBacks, k.valueCallBacks) as Pointer;
    owned.push(d);
    return d;
  };
  const release = () => {
    for (const p of owned.splice(0)) cf.symbols.CFRelease(p);
  };
  const base = (account: string): [Pointer, Pointer][] => [
    [k.kSecClass, k.kSecClassGenericPassword],
    [k.kSecAttrService, cfstr(SERVICE)],
    [k.kSecAttrAccount, cfstr(account)],
  ];
  return {
    add(account: string, secret: Uint8Array): number {
      try {
        const data = cf.symbols.CFDataCreate(null, ptr(secret), secret.byteLength) as Pointer;
        owned.push(data);
        return sec.symbols.SecItemAdd(dict([...base(account), [k.kSecValueData, data]]), null);
      } finally {
        release();
      }
    },
    get(account: string): { status: number; data?: Uint8Array } {
      try {
        const out = new BigUint64Array(1);
        const q = dict([...base(account), [k.kSecReturnData, k.kCFBooleanTrue], [k.kSecMatchLimit, k.kSecMatchLimitOne]]);
        const status = sec.symbols.SecItemCopyMatching(q, ptr(out));
        if (status !== errSecSuccess) return { status };
        const ref = Number(out[0]!) as unknown as Pointer;
        owned.push(ref);
        const len = Number(cf.symbols.CFDataGetLength(ref));
        const bytes = new Uint8Array(toArrayBuffer(cf.symbols.CFDataGetBytePtr(ref) as Pointer, 0, len)).slice();
        return { status, data: bytes };
      } finally {
        release();
      }
    },
    del(account: string): number {
      try {
        return sec.symbols.SecItemDelete(dict(base(account)));
      } finally {
        release();
      }
    },
  };
}

async function sh(args: string[]) {
  const p = Bun.spawn(args, { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { out, err, code };
}

export async function runKeychain(): Promise<CheckResult> {
  const log = makeLogger("keychain");
  const result: CheckResult = { check: "5-keychain", pass: false, steps: {}, notes: [] };
  const account = `dummy-${process.pid}`;
  try {
    // --- FFI path
    const t0 = performance.now();
    const kc = loadSecurity();
    const secret = new Uint8Array(randomBytes(24));
    const addStatus = kc.add(account, secret);
    const got = kc.get(account);
    const equal = !!got.data && Buffer.from(got.data).equals(Buffer.from(secret));
    const delStatus = kc.del(account);
    const after = kc.get(account);
    const ms = Math.round(performance.now() - t0);
    log("ffi", { service: SERVICE, account, addStatus, readStatus: got.status, readBytes: got.data?.byteLength, roundTripEqual: equal, delStatus, afterDeleteStatus: after.status, ms });
    result.steps.ffiWrite = addStatus === errSecSuccess;
    result.steps.ffiRead = got.status === errSecSuccess && equal;
    result.steps.ffiDelete = delStatus === errSecSuccess && after.status === errSecItemNotFound;

    // --- security CLI path (comparison)
    const cliAccount = `${account}-cli`;
    const cliSecret = randomBytes(18).toString("hex");
    const a = await sh(["/usr/bin/security", "add-generic-password", "-s", SERVICE, "-a", cliAccount, "-w", cliSecret]);
    const r = await sh(["/usr/bin/security", "find-generic-password", "-s", SERVICE, "-a", cliAccount, "-w"]);
    const d = await sh(["/usr/bin/security", "delete-generic-password", "-s", SERVICE, "-a", cliAccount]);
    const v = await sh(["/usr/bin/security", "find-generic-password", "-s", SERVICE, "-a", cliAccount]);
    log("cli", { addExit: a.code, readExit: r.code, roundTripEqual: r.out.trim() === cliSecret, deleteExit: d.code, verifyGoneExit: v.code });
    result.steps.cliWrite = a.code === 0;
    result.steps.cliRead = r.code === 0 && r.out.trim() === cliSecret;
    result.steps.cliDelete = d.code === 0 && v.code === 44;
    result.pass = !!result.steps.ffiWrite && !!result.steps.ffiRead && !!result.steps.ffiDelete;
    result.notes.push("FFI is the primary path; CLI recorded for comparison (secret on argv when using -w <value>).");
  } catch (e) {
    log("error", String(e));
    result.notes.push(`error: ${String(e)}`);
  }
  log("RESULT", result);
  writeResult(result);
  return result;
}
