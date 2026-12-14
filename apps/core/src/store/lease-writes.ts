import type { WriteScope } from "./audit.ts";
import type { LeaseOp } from "./types.ts";
export function applyLeases(scope: WriteScope, leases: readonly LeaseOp[]): void {
  for (const op of leases) {
    if (op.op === "acquire") {
      scope.sql.write(
        "lease.acquire",
        `INSERT INTO leases (name, holder, epoch, until_ms, boot_id) VALUES (?, ?, 1, ?, ?)
         ON CONFLICT (name) DO UPDATE SET holder = excluded.holder, epoch = epoch + 1, until_ms = excluded.until_ms,
           boot_id = excluded.boot_id`,
        op.name,
        op.holder,
        scope.nowMs + op.ttlMs,
        scope.bootId,
      );
    } else if (op.op === "renew") {
      scope.sql.write(
        "lease.renew",
        "UPDATE leases SET until_ms = ? WHERE name = ? AND holder = ? AND epoch = ?",
        scope.nowMs + op.ttlMs,
        op.name,
        op.holder,
        op.epoch,
      );
    } else {
      scope.sql.write(
        "lease.release",
        "UPDATE leases SET holder = NULL, until_ms = 0 WHERE name = ? AND epoch = ?",
        op.name,
        op.epoch,
      );
    }
  }
}
