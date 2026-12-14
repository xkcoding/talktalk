// Offline preflight cannot spawn Git. Read the requested SHA-1 commit from
// a v2 pack index. checkout.ts verifies the reconstructed object's hash.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { inflateSync } from "node:zlib";

const limit = 8 * 1024 * 1024;
function ensure(ok: boolean) {
  if (!ok) throw Error("Invalid packed commit");
}

function locate(index: Buffer, oid: Buffer) {
  ensure(index.readUInt32BE(0) === 0xff744f63 && index.readUInt32BE(4) === 2);
  const names = 8 + 256 * 4;
  const count = index.readUInt32BE(names - 4);
  const offsets = names + count * 24; // object names, then CRCs
  ensure(offsets + count * 4 + 40 <= index.length);
  let low = 0,
    high = count;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    const at = names + mid * 20;
    const order = oid.compare(index.subarray(at, at + 20));
    if (order < 0) high = mid;
    else if (order > 0) low = mid + 1;
    else {
      const entry = index.readUInt32BE(offsets + 4 * mid);
      if (entry < 0x80000000) return entry;
      return Number(index.readBigUInt64BE(offsets + count * 4 + (entry - 0x80000000) * 8));
    }
  }
  return undefined;
}

// Git delta opcodes either insert literal bytes or copy a range of the base.
function applyDelta(base: Buffer, delta: Buffer) {
  let at = 0;
  const byte = () => delta.readUInt8(at++);
  function length() {
    let value = 0;
    for (let factor = 1; factor <= limit; factor *= 128) {
      const b = byte();
      value += (b & 127) * factor;
      if (b < 128) return value;
    }
    throw Error("Invalid delta length");
  }
  ensure(length() === base.length);
  const size = length();
  ensure(size <= limit);
  const out = Buffer.alloc(size);
  let written = 0;
  while (at < delta.length) {
    const op = byte();
    const copy = !!(op & 128);
    const source = copy ? base : delta;
    let from = copy ? 0 : at,
      count = copy ? 0 : op;
    if (copy) {
      for (let i = 0; i < 4; i++) if (op & (1 << i)) from += byte() * 256 ** i;
      for (let i = 0; i < 3; i++) if (op & (16 << i)) count += byte() * 256 ** i;
      if (!count) count = 65536;
    } else at += count;
    ensure(count > 0 && from + count <= source.length && written + count <= size);
    source.copy(out, written, from, from + count);
    written += count;
  }
  ensure(written === size);
  return out;
}

function unpack(pack: Buffer, index: Buffer, offset: number, depth = 0): Buffer {
  ensure(depth <= 50 && offset >= 12 && offset < pack.length - 20);
  let at = offset;
  const byte = () => pack.readUInt8(at++);
  let b = byte();
  const type = (b >> 4) & 7;
  let size = b & 15;
  for (let factor = 16; b & 128; factor *= 128) {
    ensure(factor <= limit);
    b = byte();
    size += (b & 127) * factor;
  }
  ensure(size <= limit);
  let parent: number | undefined;
  if (type === 6) {
    b = byte();
    let distance = b & 127;
    while (b & 128) {
      b = byte();
      distance = (distance + 1) * 128 + (b & 127);
    }
    ensure(distance > 0);
    parent = offset - distance;
  } else if (type === 7) {
    parent = locate(index, pack.subarray(at, at + 20));
    at += 20;
    ensure(parent !== undefined);
  } else ensure(type === 1);
  const body = inflateSync(pack.subarray(at), { maxOutputLength: limit });
  ensure(body.length === size);
  return parent === undefined ? body : applyDelta(unpack(pack, index, parent, depth + 1), body);
}

export function packedCommit(common: string, id: string, read: (path: string) => Buffer) {
  const dir = join(common, "objects/pack");
  for (const name of readdirSync(dir)) {
    if (!/^pack-[0-9a-f]{40}\.idx$/.test(name)) continue;
    const index = read(join(dir, name));
    const offset = locate(index, Buffer.from(id, "hex"));
    if (offset === undefined) continue;
    const pack = read(join(dir, name.slice(0, -4) + ".pack"));
    ensure(pack.toString("ascii", 0, 4) === "PACK" && [2, 3].includes(pack.readUInt32BE(4)));
    const body = unpack(pack, index, offset);
    return Buffer.concat([Buffer.from("commit " + body.length + "\0"), body]);
  }
  throw Error("Missing commit");
}
