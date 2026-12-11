import { Badge, Chip } from "@heroui/react";
import type { ReactNode } from "react";

import { badgeCount, counter } from "./format.ts";
import { aggregate, type CounterId, type StatusKey } from "./registry.ts";
import { StatusIndicator } from "./StatusIndicator.tsx";

import "./status.css";

export interface CountBadgeProps {
  readonly counter: CounterId;
  readonly n: number;
  readonly children: ReactNode;
}

export function CountBadge({ counter: id, n, children }: CountBadgeProps) {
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

export interface StatusCapsuleProps {
  readonly statuses: readonly StatusKey[];
  readonly counter: CounterId;
}

export function StatusCapsule({ statuses, counter: id }: StatusCapsuleProps) {
  const top = aggregate(statuses);
  return (
    <Chip size="sm" variant="soft" className="status-capsule">
      {top !== null && <StatusIndicator status={top} placement="dot" />}
      <Chip.Label>{counter(id, statuses.length)}</Chip.Label>
    </Chip>
  );
}
