// Native imports are inert: dlopen and SecKeychainOpen occur only in openSecurity().
import { dlopen, FFIType, ptr, read, toArrayBuffer } from "bun:ffi";

import type { NativeApi, NativeOperation, NativeRef } from "./keychain-ffi.ts";

const pointer = (value: NativeRef): bigint => {
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error("native_pointer_invalid");
  return BigInt(value);
};
const enc = (text: string) => {
  if (text.includes("\0")) throw new Error("native_string_invalid");
  return Buffer.from(`${text}\0`, "utf8");
};

/** An explicit path restricts every operation to that keychain; never changes the search list. */
export function openSecurity(keychainPath?: string): NativeApi {
  if (process.platform !== "darwin" || process.arch !== "arm64") throw new Error("native_platform_unavailable");
  const closers: (() => void)[] = [];
  const scopeOwned: bigint[] = [];
  let releaseScope: (() => void) | undefined;
  try {
    const libc = dlopen("/usr/lib/libSystem.B.dylib", {
      dlsym: { args: [FFIType.i64, FFIType.cstring], returns: FFIType.ptr },
    });
    closers.push(() => libc.close());
    const cf = dlopen("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation", {
      CFStringCreateWithCString: { args: [FFIType.ptr, FFIType.cstring, FFIType.u32], returns: FFIType.ptr },
      CFDataCreate: { args: [FFIType.ptr, FFIType.ptr, FFIType.i64], returns: FFIType.ptr },
      CFDataGetLength: { args: [FFIType.ptr], returns: FFIType.i64 },
      CFDataGetBytePtr: { args: [FFIType.ptr], returns: FFIType.ptr },
      CFDictionaryCreate: {
        args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.i64, FFIType.ptr, FFIType.ptr],
        returns: FFIType.ptr,
      },
      CFArrayCreate: { args: [FFIType.ptr, FFIType.ptr, FFIType.i64, FFIType.ptr], returns: FFIType.ptr },
      CFRelease: { args: [FFIType.ptr], returns: FFIType.void },
    });
    closers.push(() => cf.close());
    releaseScope = () => {
      for (const item of scopeOwned.splice(0).toReversed()) cf.symbols.CFRelease(item);
    };
    const sec = dlopen("/System/Library/Frameworks/Security.framework/Security", {
      SecItemAdd: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
      SecItemUpdate: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
      SecItemCopyMatching: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
      SecItemDelete: { args: [FFIType.ptr], returns: FFIType.i32 },
      SecKeychainOpen: { args: [FFIType.cstring, FFIType.ptr], returns: FFIType.i32 },
    });
    closers.push(() => sec.close());
    const address = (name: string): bigint => {
      const p = libc.symbols.dlsym(-2n, enc(name));
      if (!p) throw new Error("native_symbol_unavailable");
      return BigInt(p);
    };
    const constant = (name: string): NativeRef => {
      const p = read.ptr(address(name));
      if (!p) throw new Error("native_constant_unavailable");
      return p;
    };
    let keychain: bigint | undefined;
    let searchList: bigint | undefined;
    if (keychainPath !== undefined) {
      if (!keychainPath.startsWith("/")) throw new Error("native_path_invalid");
      const out = new BigUint64Array(1);
      const status = sec.symbols.SecKeychainOpen(enc(keychainPath), ptr(out));
      const found = Number(out[0]);
      if (found) scopeOwned.push(pointer(found));
      if (status !== 0 || !found) throw new Error("test_keychain_unavailable");
      keychain = pointer(found);
      const items = new BigUint64Array([keychain]);
      const array = cf.symbols.CFArrayCreate(null, ptr(items), 1, address("kCFTypeArrayCallBacks"));
      if (!array) throw new Error("native_allocation_failed");
      searchList = BigInt(array);
      scopeOwned.push(BigInt(array));
    }
    let closed = false;
    return {
      constant,
      string: (text) => Number(cf.symbols.CFStringCreateWithCString(null, enc(text), 0x08000100) ?? 0),
      data: (bytes) => Number(cf.symbols.CFDataCreate(null, ptr(bytes), bytes.byteLength) ?? 0),
      dictionary(entries) {
        const keys = new BigUint64Array(entries.map(([key]) => BigInt(key)));
        const values = new BigUint64Array(entries.map(([, value]) => BigInt(value)));
        return Number(
          cf.symbols.CFDictionaryCreate(
            null,
            ptr(keys),
            ptr(values),
            entries.length,
            address("kCFTypeDictionaryKeyCallBacks"),
            address("kCFTypeDictionaryValueCallBacks"),
          ) ?? 0,
        );
      },
      scope(operation: NativeOperation) {
        if (!keychain || !searchList) return [];
        return operation === "create"
          ? [[constant("kSecUseKeychain"), Number(keychain)]]
          : [[constant("kSecMatchSearchList"), Number(searchList)]];
      },
      add: (query) => sec.symbols.SecItemAdd(pointer(query), null),
      update: (query, attributes) => sec.symbols.SecItemUpdate(pointer(query), pointer(attributes)),
      copy(query) {
        const out = new BigUint64Array(1);
        const status = sec.symbols.SecItemCopyMatching(pointer(query), ptr(out));
        return { status, ref: Number(out[0]) };
      },
      delete: (query) => sec.symbols.SecItemDelete(pointer(query)),
      bytes(data) {
        const length = Number(cf.symbols.CFDataGetLength(pointer(data)));
        if (!Number.isSafeInteger(length) || length < 1 || length > 65_536) throw new Error("native_data_size");
        const bytes = cf.symbols.CFDataGetBytePtr(pointer(data));
        if (!bytes) throw new Error("native_data_missing");
        return new Uint8Array(toArrayBuffer(bytes, 0, length)).slice();
      },
      release: (ref) => cf.symbols.CFRelease(pointer(ref)),
      close() {
        if (closed) return;
        closed = true;
        releaseScope?.();
        for (const close of closers.toReversed()) close();
      },
    };
  } catch {
    releaseScope?.();
    for (const close of closers.toReversed()) close();
    throw new Error("native_load_unavailable");
  }
}
