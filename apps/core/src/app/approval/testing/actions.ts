import type { RequestEntry, RequestContext } from "../../../adapters/codex/request-state.ts";
import type { EventOf } from "../../../adapters/contract.ts";
import type { NormalizeContext } from "../../../authz/normalize/fs.ts";
import { WORKTREE } from "../../../authz/testing/builders.ts";
import type { Store } from "../../../store/store.ts";
import { query } from "../../../store/testing/fixture.ts";
import { receive } from "../decide/route.ts";
import { apply, opened } from "./fixture.ts";
export const env: NormalizeContext = {
  worktree: WORKTREE,
  home: "/home/test",
  env: { PATH: "/usr/bin:/bin", HOME: "/home/test" },
  fs: {
    realpath: (path) => path,
    stat: (path) => (path === WORKTREE ? "dir" : "file"),
    lstat: (path) => (path === WORKTREE ? "dir" : "file"),
    readFile: () => undefined,
  },
};
export function entryFor(event: EventOf<"request.opened">, command: string, context?: RequestContext): RequestEntry {
  return {
    ...event,
    threadId: "thread",
    turnId: "turn",
    method: "item/commandExecution/requestApproval",
    requestVersion: 1,
    state: "open",
    context: context ?? { request: { command, cwd: WORKTREE }, problems: [], redacted: false },
    decisionsValid: true,
    network: false,
    openedAt: event.source,
  };
}
export function ask(
  store: Store,
  command = "git push origin change/X",
  event = opened(),
  entry = entryFor(event, command),
) {
  return apply(store, (ctx) =>
    receive(
      ctx,
      event,
      env,
      entry,
      undefined,
      entry.context.request.network ? { ...entry.context.request.network, port: 443 } : undefined,
    ),
  );
}
export function effects(h: { store: Store; path: string }) {
  return query(h.path, "SELECT id FROM outbox ORDER BY created_seq").map((row) => {
    const effect = h.store.outbox.row(String(row["id"]));
    if (!effect) throw Error("missing effect");
    return effect;
  });
}
