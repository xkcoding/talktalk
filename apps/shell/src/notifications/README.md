# Shell notifications

C16 creates one `createNotifications` controller with the owner-channel client, C4's visible-subjects
registry, `createTauriNotificationBridge`, and C15's `NotifierRequestPort`. Mount
`NotificationPermissionBanner` in the banner host and `NotificationOnboarding` in onboarding; dispose
the controller with the shell session. C16 supplies the native URL opener for System Settings and
enables the native window focus, event and badge permissions. This module does not post notifications.

The controller subscribes to `attention` and `settings`. The core publishes `counter/needs_you` in the
attention topic. Disconnect preserves the last badge; reconnect sends current presence. The bridge
uses the existing `channel_command` native entry point, which accepts presence frames. A badge label
supports the specified `99+` cap on macOS. Permission prompting runs only after the onboarding action.

Verification: `bun test apps/shell/src/notifications`. The fake bridge checks native command routing,
focus, visibility, reconnect, permission actions and disconnect badge retention. The local WebKit
preview of both Chinese components rendered without page errors; native permissions and the real
notifier remain C16/C15 integration responsibilities.

C14 approval cards register both subject ids with `registerVisibleItems`: the task from
`origin.taskId`, and the explicit approval from `subject.id` once its entity is `approval`.
Before that row arrives, register the task alone. Replace the registration when the subject changes
and release it on unmount. This preserves suppression across task-first, approval-first and atomic
arrivals. Attention item ids are not accepted by the presence frame's state-entity enum.
