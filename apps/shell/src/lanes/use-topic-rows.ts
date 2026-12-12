import type { Row, Topic } from "@talktalk/protocol";
import { useEffect, useState } from "react";

import type { CommandClient } from "../transport/command-client.ts";

/** The part of C4's `ShellChannelClient` the work surfaces use. */
export interface WorkSurfaceChannel {
  subscribeTopics(topics: readonly Topic[]): {
    getState(): { readonly rows: ReadonlyMap<string, Row> };
    subscribe(listener: () => void): () => void;
    unsubscribe(): void;
  };
  sendCommand: CommandClient["issue"];
  sendCommandOnce: CommandClient["issueOnce"];
}

/** Adapts the channel to the `CommandClient.issue` shape the submit helpers take. */
export function commandsOf(channel: WorkSurfaceChannel): Pick<CommandClient, "issue" | "issueOnce"> {
  return {
    issue: (name, args, options) => channel.sendCommand(name, args, options),
    issueOnce: (name, args, options) => channel.sendCommandOnce(name, args, options),
  };
}

export type RowOf<E extends Row["entity"]> = Extract<Row, { readonly entity: E }>;

export function rowsOf<E extends Row["entity"]>(rows: readonly Row[], entity: E): RowOf<E>[] {
  return rows.filter((row): row is RowOf<E> => row.entity === entity);
}

/**
 * Subscribe to `topics` while the calling screen is mounted and return the current rows. The
 * rows are the core's projection; nothing here derives a state the core did not send.
 */
export function useTopicRows(channel: WorkSurfaceChannel, topics: readonly Topic[]): readonly Row[] {
  // Re-subscribe only when the topic list changes, not when the caller passes a fresh array.
  const key = topics.join("|");
  const [subscribed, setSubscribed] = useState(() => ({ key, topics }));
  if (subscribed.key !== key) setSubscribed({ key, topics });
  const [rows, setRows] = useState<readonly Row[]>([]);
  useEffect(() => {
    const sub = channel.subscribeTopics(subscribed.topics);
    const update = () => setRows([...sub.getState().rows.values()]);
    const off = sub.subscribe(update);
    update();
    return () => {
      off();
      sub.unsubscribe();
    };
  }, [channel, subscribed]);
  return rows;
}
