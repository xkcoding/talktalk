import { Presence, type EntityId, type Infer } from "@talktalk/protocol";

type PresenceFrame = Infer<typeof Presence>;
export interface PresenceSink {
  connected(connectionId: string): void;
  presence(connectionId: string, frame: PresenceFrame): void;
  disconnected(connectionId: string): void;
}
/** Only authenticated live shell connections feed this sink (C5); no remembered presence on restart. */
export class ShellPresence implements PresenceSink {
  readonly #shells = new Map<string, PresenceFrame>();
  connected(connectionId: string): void {
    this.#shells.set(connectionId, { type: "presence", focused: false, visible: [] });
  }
  presence(connectionId: string, frame: PresenceFrame): void {
    if (!this.#shells.has(connectionId)) return;
    const parsed = Presence.decode(frame);
    if (!parsed.ok) {
      this.disconnected(connectionId);
      return;
    }
    this.#shells.set(connectionId, parsed.value);
  }
  disconnected(connectionId: string): void {
    this.#shells.delete(connectionId);
  }
  isVisible(subject: { readonly entity: EntityId; readonly id: string }): boolean {
    return [...this.#shells.values()].some(
      (frame) =>
        frame.focused && frame.visible.some((item) => item.entity === subject.entity && item.id === subject.id),
    );
  }
}
