// Keychain ACL probe for spike S3.
//
// Uses the file-based keychain API on a *temporary* keychain passed by path (never the login keychain).
// The login keychain is also file-based, so its per-item ACL ("trusted applications" = the creator's
// designated requirement) and partition list behave the same way. User interaction is disabled for the
// process, so an ACL mismatch returns errSecInteractionNotAllowed (-25308) instead of a GUI prompt.
// The dummy secret is random and never printed; only its length and a short SHA-256 prefix are.
import { dlopen, FFIType, ptr, toArrayBuffer, type Pointer } from "bun:ffi";
import { createHash, randomBytes } from "node:crypto";

const SERVICE = "talktalk-spike-s3";
const ACCOUNT = "acl-probe";
const errSecDuplicateItem = -25299;

const sec = dlopen("/System/Library/Frameworks/Security.framework/Security", {
  SecKeychainOpen: { args: [FFIType.cstring, FFIType.ptr], returns: FFIType.i32 },
  SecKeychainSetUserInteractionAllowed: { args: [FFIType.bool], returns: FFIType.i32 },
  SecKeychainAddGenericPassword: {
    args: [FFIType.ptr, FFIType.u32, FFIType.cstring, FFIType.u32, FFIType.cstring, FFIType.u32, FFIType.ptr, FFIType.ptr],
    returns: FFIType.i32,
  },
  SecKeychainFindGenericPassword: {
    args: [FFIType.ptr, FFIType.u32, FFIType.cstring, FFIType.u32, FFIType.cstring, FFIType.ptr, FFIType.ptr, FFIType.ptr],
    returns: FFIType.i32,
  },
  SecKeychainItemDelete: { args: [FFIType.ptr], returns: FFIType.i32 },
  SecKeychainItemFreeContent: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
});
const cf = dlopen("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation", {
  CFRelease: { args: [FFIType.ptr], returns: FFIType.void },
});

const cstr = (s: string) => Buffer.from(s + "\0", "utf8");
const fingerprint = (b: Uint8Array) => createHash("sha256").update(b).digest("hex").slice(0, 12);

function open(path: string): Pointer {
  sec.symbols.SecKeychainSetUserInteractionAllowed(false);
  const out = new BigUint64Array(1);
  const st = sec.symbols.SecKeychainOpen(cstr(path), ptr(out));
  if (st !== 0 || !out[0]) throw new Error(`SecKeychainOpen ${st}`);
  return Number(out[0]) as unknown as Pointer;
}

type Find = { status: number; bytes?: Uint8Array; item?: Pointer };

function find(kc: Pointer, wantData: boolean): Find {
  const len = new Uint32Array(1);
  const data = new BigUint64Array(1);
  const item = new BigUint64Array(1);
  const st = sec.symbols.SecKeychainFindGenericPassword(
    kc,
    SERVICE.length,
    cstr(SERVICE),
    ACCOUNT.length,
    cstr(ACCOUNT),
    wantData ? ptr(len) : null,
    wantData ? ptr(data) : null,
    ptr(item),
  );
  if (st !== 0) return { status: st };
  const r: Find = { status: st, item: Number(item[0]) as unknown as Pointer };
  if (wantData && data[0]) {
    const p = Number(data[0]) as unknown as Pointer;
    r.bytes = new Uint8Array(toArrayBuffer(p, 0, len[0]!)).slice();
    sec.symbols.SecKeychainItemFreeContent(null, p);
  }
  return r;
}

export function kcWrite(path: string) {
  const kc = open(path);
  try {
    const existing = find(kc, false);
    let deleted: number | undefined;
    if (existing.status === 0 && existing.item) {
      deleted = sec.symbols.SecKeychainItemDelete(existing.item);
      cf.symbols.CFRelease(existing.item);
    }
    const secret = new Uint8Array(randomBytes(24));
    let status = sec.symbols.SecKeychainAddGenericPassword(kc, SERVICE.length, cstr(SERVICE), ACCOUNT.length, cstr(ACCOUNT), secret.byteLength, ptr(secret), null);
    if (status === errSecDuplicateItem) status = -1;
    return { op: "kc-write", status, deletedPrevious: deleted, length: secret.byteLength, sha256: fingerprint(secret) };
  } finally {
    cf.symbols.CFRelease(kc);
  }
}

export function kcRead(path: string) {
  const kc = open(path);
  try {
    const r = find(kc, true);
    if (r.item) cf.symbols.CFRelease(r.item);
    return { op: "kc-read", status: r.status, length: r.bytes?.byteLength, sha256: r.bytes ? fingerprint(r.bytes) : undefined };
  } finally {
    cf.symbols.CFRelease(kc);
  }
}
