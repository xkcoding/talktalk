/* Counts and aggregates (states.md §3 Badge, §5 Counts, §6.1 Aggregation). */
import type { ReactNode } from "react";
import { Badge, Chip } from "@heroui/react";
import type { CounterId } from "../../../../system/status.ts";
import type { AnyStatusKey } from "./proposed";
import { StatusIndicator } from "./StatusIndicator";
import { aggregate } from "./registry";
import { badgeCount, counter } from "./format";
import "./status.css";

/** Count badge on an avatar or icon (unread). A count, not a state: ink, capped, hidden at 0. */
export function CountBadge({ counter: id, n, children }: { counter: CounterId; n: number; children: ReactNode }) {
  if (n <= 0) return <>{children}</>;
  return (
    <Badge.Anchor>
      {children}
      <Badge size="sm" placement="top-right" className="status-count" aria-hidden="true">
        {badgeCount(id, n)}
      </Badge>
    </Badge.Anchor>
  );
}

/** Title capsule: the count word plus the highest-priority child state (`2 个任务` + 等你审批). */
export function StatusCapsule({ statuses, counter: id }: { statuses: readonly AnyStatusKey[]; counter: CounterId }) {
  const top = aggregate(statuses);
  return (
    <Chip size="sm" variant="soft" className="status-capsule">
      {top && <StatusIndicator status={top} placement="dot" />}
      <Chip.Label>{counter(id, statuses.length)}</Chip.Label>
    </Chip>
  );
}
