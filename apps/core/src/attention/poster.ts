import type { Row } from "@talktalk/protocol";

export type PostResult =
  | "posted"
  | "invalid_content"
  | "permission_denied"
  | "permission_not_determined"
  | "poster_unavailable"
  | "poster_timeout"
  | "failed";
export interface NotificationPoster {
  /** C15 signals installation/recovery; this explicitly resumes unavailable candidates. */
  subscribeAvailable?(listener: () => void): () => void;
  post(content: { readonly identifier: string; readonly title: string; readonly body: string }): Promise<PostResult>;
}
export type NotificationPermission = Extract<Row, { entity: "settings" }>["notificationPermission"];
export interface PermissionSource {
  /** Epoch uniquely identifies this source lifetime, shared by its workers; restart changes it.
   * Revision advances on authoritative observations within that epoch, including unchanged values. */
  get(): { readonly value: NotificationPermission; readonly revision: number; readonly epoch: string };
  subscribe(listener: () => void): () => void;
}
export class FakeNotificationPoster implements NotificationPoster {
  readonly calls: { readonly identifier: string; readonly title: string; readonly body: string }[] = [];
  result: PostResult = "posted";
  readonly #available = new Set<() => void>();
  subscribeAvailable(listener: () => void): () => void {
    this.#available.add(listener);
    return () => {
      this.#available.delete(listener);
    };
  }
  available(): void {
    for (const listener of this.#available) listener();
  }
  async post(content: {
    readonly identifier: string;
    readonly title: string;
    readonly body: string;
  }): Promise<PostResult> {
    this.calls.push(content);
    return this.result;
  }
}
