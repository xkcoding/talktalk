import { realpathSync } from "node:fs";
import { resolve } from "node:path";

import { s } from "@talktalk/protocol";

import type { GitRoot } from "../dispatch/git-identity.ts";
import { git } from "../dispatch/git.ts";
import type { Registry } from "../store/registry.ts";
import type { Store } from "../store/store.ts";
import type { ReadContext } from "../store/types.ts";

export async function lockName(root: GitRoot) {
  const dir = typeof root === "string" ? root : root.worktreePath;
  const common = (await git(root, ["rev-parse", "--git-common-dir"])).toString().trimEnd();
  return "final:" + realpathSync(resolve(dir, common));
}
export type Lock = { name: string; holder: string; epoch: number };
const kind = "verification.lock";
const key = s.object({ holder: s.string({ min: 1, max: 256 }), epoch: s.int({ min: 1 }) });
export function owns(ctx: ReadContext, { name, holder, epoch }: Lock) {
  const lease = ctx.lease(name);
  return lease?.holder === holder && lease.epoch === epoch && lease.until > ctx.nowMs;
}
export function registerLock(registry: Registry) {
  registry.registerPrecondition(kind, (ctx, name, value) => {
    const expected = key.decode(value);
    return expected.ok && owns(ctx, { name, ...expected.value })
      ? { ok: true }
      : { ok: false, detail: "stale finalize lease" };
  });
}
export function guard({ name, holder, epoch }: Lock) {
  return { kind, ref: name, expected: { holder, epoch } };
}
export function internal(store: Store, name: string) {
  return { commandId: store.ports.ids.id("cmd"), actor: "module:verification", name, args: {} };
}
export async function acquire(store: Store, name: string, holder: string, ttlMs = 60000): Promise<Lock | undefined> {
  const result = await store.commit<number>(internal(store, "finalize.acquire"), (ctx) => {
    const old = ctx.lease(name);
    if (old?.holder && old.until > ctx.nowMs)
      return {
        result: 0,
        audit: [{ entity: "lease", id: name, reason: "waiting", decider: "rule:verify.lock", refs: { holder } }],
      };
    return { result: (old?.epoch ?? 0) + 1, leases: [{ op: "acquire", name, holder, ttlMs }] };
  });
  if (!result.ok) throw Error(result.error.code);
  return result.value ? { name, holder, epoch: result.value } : undefined;
}
export async function renew(store: Store, lock: Lock, ttlMs = 60000) {
  return (
    await store.commit(internal(store, "finalize.renew"), () => ({
      result: {},
      leases: [{ op: "renew", ...lock, ttlMs }],
    }))
  ).ok;
}
export async function release(store: Store, { name, epoch }: Lock) {
  return (
    await store.commit(internal(store, "finalize.release"), () => ({
      result: {},
      leases: [{ op: "release", name, epoch }],
    }))
  ).ok;
}
