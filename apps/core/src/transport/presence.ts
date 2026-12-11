import type { Infer, Presence } from "@talktalk/protocol";

/** C16 registers the attention module's ephemeral sink; no store or receipt dependency. */
export interface PresenceSink {
  present(connectionId: string, frame: Infer<typeof Presence>): void;
  disconnected(connectionId: string): void;
}
