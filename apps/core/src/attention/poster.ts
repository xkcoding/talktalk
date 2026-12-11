import type { Row } from "@talktalk/protocol";

export type PostResult =
  | "posted"
  | "permission_denied"
  | "permission_not_determined"
  | "poster_unavailable"
  | "poster_timeout"
  | "failed";
export interface NotificationPoster {
  post(content: { readonly identifier: string; readonly title: string; readonly body: string }): Promise<PostResult>;
}
export type NotificationPermission = Extract<Row, { entity: "settings" }>["notificationPermission"];
export interface PermissionSource {
  /** Revision advances on an authoritative settings observation, even if its value is unchanged. */
  get(): { readonly value: NotificationPermission; readonly revision: number };
  subscribe(listener: () => void): () => void;
}
export class FakeNotificationPoster implements NotificationPoster {
  readonly calls: { readonly identifier: string; readonly title: string; readonly body: string }[] = [];
  result: PostResult = "posted";
  async post(content: {
    readonly identifier: string;
    readonly title: string;
    readonly body: string;
  }): Promise<PostResult> {
    this.calls.push(content);
    return this.result;
  }
}
