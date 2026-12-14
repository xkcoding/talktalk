// Generated from status.json by `bun run status:build`. Do not edit.
// Glyph IconNodes (lucide@1.89.0) are in icons.ts NODES, the one icon table (`bun run icons:build`).

export type KindId = "needs_owner" | "unknown" | "error" | "warning" | "active" | "queued" | "success" | "ended" | "idle";
export type Where = "R" | "H" | "W" | "I" | "B";
export type MotionId = "into-active" | "morph-settle" | "enter-needs-owner" | "crossfade" | "none";
export type GlyphName = "arrow-up-right" | "calendar-clock" | "circle-check" | "circle-dashed" | "circle-pause" | "circle-question-mark" | "circle-slash" | "circle-x" | "clock" | "clock-exclamation-point" | "cloud-off" | "file-question-mark" | "flask-conical" | "git-merge" | "hand" | "key-round" | "loader-circle" | "lock" | "log-in" | "message-circle-question-mark" | "octagon-pause" | "package-x" | "replace" | "scan-eye" | "shield-check" | "shield-cog" | "square" | "square-dashed" | "trash" | "triangle-exclamation-point" | "unplug";
export type Glyph = GlyphName | "@typing";
export type EntityId = "bot" | "conversation" | "task" | "step" | "approval" | "question" | "job" | "source" | "file" | "credential" | "agent" | "core";
export type StatusKey =
  | "bot.idle"
  | "bot.working"
  | "bot.needs_owner"
  | "bot.error"
  | "bot.model_unavailable"
  | "conversation.idle"
  | "conversation.streaming"
  | "conversation.stopped"
  | "conversation.failed"
  | "conversation.reconnecting"
  | "task.queued"
  | "task.running"
  | "task.waiting_approval"
  | "task.blocked"
  | "task.verifying"
  | "task.awaiting_review"
  | "task.finalizing"
  | "task.awaiting_merge"
  | "task.done"
  | "task.failed"
  | "task.cancelled"
  | "task.outcome_unknown"
  | "step.running"
  | "step.done"
  | "step.failed"
  | "step.fixed"
  | "approval.pending"
  | "approval.sending"
  | "approval.allowed_once"
  | "approval.allowed_for_task"
  | "approval.denied"
  | "approval.expired"
  | "approval.superseded"
  | "approval.delivery_failed"
  | "question.pending"
  | "question.sending"
  | "question.answered"
  | "question.superseded"
  | "question.delivery_failed"
  | "job.scheduled"
  | "job.running"
  | "job.delivered"
  | "job.late"
  | "job.failed"
  | "job.paused"
  | "job.needs_owner"
  | "source.ready"
  | "source.auth_expired"
  | "source.unreachable"
  | "file.reading"
  | "file.ready"
  | "file.too_large"
  | "file.unsupported"
  | "file.missing"
  | "credential.not_set"
  | "credential.checking"
  | "credential.valid"
  | "credential.invalid"
  | "credential.keychain_denied"
  | "agent.ready"
  | "agent.not_installed"
  | "agent.not_logged_in"
  | "agent.untested"
  | "core.connected"
  | "core.reconnecting"
  | "core.disconnected";
export type ReasonCode = "bot.model_unavailable.quota" | "bot.model_unavailable.provider" | "conversation.stopped.kept" | "conversation.failed.network" | "conversation.failed.provider" | "task.blocked.dependency" | "task.blocked.owner_input" | "task.blocked.merge_conflict" | "task.blocked.remote_diverged" | "task.awaiting_merge.ci_failed" | "task.failed.tests" | "task.failed.agent_exit" | "task.failed.agent_start" | "task.failed.pr_closed" | "task.failed.timeout" | "task.outcome_unknown.lost_contact" | "task.outcome_unknown.lane_host_lost" | "task.outcome_unknown.verify_unclear" | "task.outcome_unknown.archive_unconfirmed" | "task.outcome_unknown.setup_unconfirmed" | "approval.expired.timeout" | "approval.superseded.newer" | "approval.superseded.task_ended" | "approval.superseded.cleared" | "approval.delivery_failed.agent_disconnected" | "question.superseded.task_ended" | "question.superseded.cleared" | "question.delivery_failed.agent_disconnected" | "job.late.asleep" | "job.late.core_down" | "job.failed.source" | "job.needs_owner.captcha" | "core.disconnected.version_mismatch";
/** Reason codes valid for one status key. */
export type ReasonOf<K extends StatusKey> = Extract<ReasonCode, `${K}.${string}`>;
export type RiskId = "scope" | "external" | "irreversible" | "credential" | "trust_config";
export type CounterId = "unread" | "tasks";

export type Kind = { role: string; token: string; cssVar: string; glyph: GlyphName | null; motion: MotionId; priority: number };
export type Spec = {
  entity: EntityId;
  state: string;
  /** null: the state shows no indicator. */
  label: string | null;
  glyph: Glyph | null;
  kind: KindId;
  where: readonly Where[];
  notify: boolean;
  notifyWhen?: string;
  to: readonly StatusKey[];
  reasons: readonly ReasonCode[];
  defaultReason?: ReasonCode;
  /** Active states whose label changes after a wait (approval.sending → 等待对方确认). */
  after?: { readonly ms: number; readonly label: string };
  /** Not rendered before this long since `since` (states.md §4: nothing under 1 s). */
  showAfterMs?: number;
};

/** Status kinds in priority order (1 = shown first when aggregating). cssVar is the theme alias (palettes.ts → themes.css). */
export const KINDS = {
  "needs_owner": {"role":"强调色文字（珊瑚色，不用作填充）","token":"--accent-soft-foreground","cssVar":"--status-needs-owner-fg","glyph":"hand","motion":"enter-needs-owner","priority":1},
  unknown: {"role":"警示色文字","token":"--warning-soft-foreground","cssVar":"--status-unknown-fg","glyph":"circle-question-mark","motion":"crossfade","priority":2},
  error: {"role":"危险色文字（酒红）","token":"--danger-soft-foreground","cssVar":"--status-error-fg","glyph":"circle-x","motion":"crossfade","priority":3},
  warning: {"role":"警示色文字（橄榄）","token":"--warning-soft-foreground","cssVar":"--status-warning-fg","glyph":"triangle-exclamation-point","motion":"crossfade","priority":4},
  active: {"role":"前景墨色","token":"--foreground","cssVar":"--status-active-fg","glyph":"loader-circle","motion":"into-active","priority":5},
  queued: {"role":"次要文字","token":"--muted","cssVar":"--status-queued-fg","glyph":"circle-dashed","motion":"crossfade","priority":6},
  success: {"role":"成功色文字（叶绿）","token":"--success-soft-foreground","cssVar":"--status-success-fg","glyph":"circle-check","motion":"morph-settle","priority":7},
  ended: {"role":"次要文字","token":"--muted","cssVar":"--status-ended-fg","glyph":"circle-slash","motion":"morph-settle","priority":8},
  idle: {"role":"次要文字","token":"--muted","cssVar":"--status-idle-fg","glyph":null,"motion":"none","priority":9},
} as const satisfies Record<KindId, Kind>;

export const MOTIONS = {"into-active":{"motion":"spinner fades in (--ease-standard · --motion-fast); rotates (--motion-spin, --ease-linear) only while visible and under 60 s since `since`, then freezes upright and shows elapsed time","reduced":"spinner breathes (opacity), same 60 s limit"},"morph-settle":{"motion":"morphicons loader-circle → outcome glyph (iconMorph spring, ≤ 400 ms); rotation settles upright on --spring-enter","reduced":"jump"},"enter-needs-owner":{"motion":"one-shot scale .9 → 1 on --spring-enter + opacity; no looping pulse","reduced":"fade (--ease-standard · --motion-fast)"},"crossfade":{"motion":"crossfade (--ease-standard · --motion-fast); no shake, no flash","reduced":"same"},"none":{"motion":"no indicator","reduced":"same"}} as const satisfies Record<MotionId, { motion: string; reduced: string }>;

export const ENTITIES = {
  bot: {"label":"Bot","owner":"core","states":["bot.idle","bot.working","bot.needs_owner","bot.error","bot.model_unavailable"]},
  conversation: {"label":"对话","owner":"core","states":["conversation.idle","conversation.streaming","conversation.stopped","conversation.failed","conversation.reconnecting"]},
  task: {"label":"任务","owner":"core","states":["task.queued","task.running","task.waiting_approval","task.blocked","task.verifying","task.awaiting_review","task.finalizing","task.awaiting_merge","task.done","task.failed","task.cancelled","task.outcome_unknown"]},
  step: {"label":"步骤","owner":"core","states":["step.running","step.done","step.failed","step.fixed"]},
  approval: {"label":"审批","owner":"core","states":["approval.pending","approval.sending","approval.allowed_once","approval.allowed_for_task","approval.denied","approval.expired","approval.superseded","approval.delivery_failed"]},
  question: {"label":"问题","owner":"core","states":["question.pending","question.sending","question.answered","question.superseded","question.delivery_failed"]},
  job: {"label":"定时任务","owner":"core","states":["job.scheduled","job.running","job.delivered","job.late","job.failed","job.paused","job.needs_owner"]},
  source: {"label":"信息来源","owner":"core","states":["source.ready","source.auth_expired","source.unreachable"]},
  file: {"label":"文件","owner":"core","states":["file.reading","file.ready","file.too_large","file.unsupported","file.missing"]},
  credential: {"label":"凭据","owner":"core","states":["credential.not_set","credential.checking","credential.valid","credential.invalid","credential.keychain_denied"]},
  agent: {"label":"编码代理","owner":"core","states":["agent.ready","agent.not_installed","agent.not_logged_in","agent.untested"]},
  core: {"label":"核心连接","owner":"shell","states":["core.connected","core.reconnecting","core.disconnected"]},
} as const satisfies Record<EntityId, { label: string; owner: "core" | "shell"; states: readonly StatusKey[] }>;

export const STATUS = {
  "bot.idle": {"entity":"bot","state":"idle","label":"空闲","glyph":null,"kind":"idle","where":["H"],"notify":false,"to":["bot.working","bot.needs_owner","bot.error","bot.model_unavailable"],"reasons":[]},
  "bot.working": {"entity":"bot","state":"working","label":"工作中","glyph":"loader-circle","kind":"active","where":["R","H","W"],"notify":false,"to":["bot.idle","bot.needs_owner","bot.error","bot.model_unavailable"],"reasons":[]},
  "bot.needs_owner": {"entity":"bot","state":"needs_owner","label":"等你处理","glyph":"hand","kind":"needs_owner","where":["R","H","W"],"notify":true,"to":["bot.working","bot.idle","bot.error"],"reasons":[]},
  "bot.error": {"entity":"bot","state":"error","label":"出错","glyph":"circle-x","kind":"error","where":["R","H","W"],"notify":true,"to":["bot.working","bot.idle"],"reasons":[]},
  "bot.model_unavailable": {"entity":"bot","state":"model_unavailable","label":"模型不可用","glyph":"cloud-off","kind":"warning","where":["R","H","W","B"],"notify":false,"to":["bot.idle","bot.working"],"reasons":["bot.model_unavailable.quota","bot.model_unavailable.provider"]},
  "conversation.idle": {"entity":"conversation","state":"idle","label":null,"glyph":null,"kind":"idle","where":[],"notify":false,"to":["conversation.streaming"],"reasons":[]},
  "conversation.streaming": {"entity":"conversation","state":"streaming","label":"正在回复","glyph":"@typing","kind":"active","where":["I","R"],"notify":false,"to":["conversation.idle","conversation.stopped","conversation.failed","conversation.reconnecting"],"reasons":[]},
  "conversation.stopped": {"entity":"conversation","state":"stopped","label":"已停止","glyph":"square","kind":"ended","where":["I"],"notify":false,"to":["conversation.streaming"],"reasons":["conversation.stopped.kept"],"defaultReason":"conversation.stopped.kept"},
  "conversation.failed": {"entity":"conversation","state":"failed","label":"回复中断","glyph":"circle-x","kind":"error","where":["I","R"],"notify":false,"to":["conversation.streaming"],"reasons":["conversation.failed.network","conversation.failed.provider"]},
  "conversation.reconnecting": {"entity":"conversation","state":"reconnecting","label":"正在重新连接","glyph":"loader-circle","kind":"active","where":["B"],"notify":false,"to":["conversation.streaming","conversation.failed"],"reasons":[],"showAfterMs":1000},
  "task.queued": {"entity":"task","state":"queued","label":"排队中","glyph":"circle-dashed","kind":"queued","where":["W","H"],"notify":false,"to":["task.running","task.cancelled","task.failed","task.outcome_unknown"],"reasons":[]},
  "task.running": {"entity":"task","state":"running","label":"运行中","glyph":"loader-circle","kind":"active","where":["W","H","R"],"notify":false,"to":["task.waiting_approval","task.blocked","task.verifying","task.failed","task.cancelled","task.outcome_unknown"],"reasons":[]},
  "task.waiting_approval": {"entity":"task","state":"waiting_approval","label":"等你审批","glyph":"hand","kind":"needs_owner","where":["W","H","R"],"notify":true,"to":["task.running","task.failed","task.cancelled","task.outcome_unknown"],"reasons":[]},
  "task.blocked": {"entity":"task","state":"blocked","label":"受阻","glyph":"octagon-pause","kind":"warning","where":["W","H"],"notify":true,"notifyWhen":"only the owner can unblock","to":["task.running","task.failed","task.cancelled","task.outcome_unknown"],"reasons":["task.blocked.dependency","task.blocked.owner_input","task.blocked.merge_conflict","task.blocked.remote_diverged"]},
  "task.verifying": {"entity":"task","state":"verifying","label":"验证中","glyph":"loader-circle","kind":"active","where":["W","H"],"notify":false,"to":["task.awaiting_review","task.done","task.failed","task.outcome_unknown","task.running","task.cancelled"],"reasons":[]},
  "task.awaiting_review": {"entity":"task","state":"awaiting_review","label":"待你验收","glyph":"scan-eye","kind":"needs_owner","where":["W","H","R"],"notify":true,"to":["task.done","task.running","task.failed","task.finalizing","task.cancelled","task.verifying"],"reasons":[]},
  "task.finalizing": {"entity":"task","state":"finalizing","label":"收尾中","glyph":"loader-circle","kind":"active","where":["W","H"],"notify":false,"to":["task.awaiting_merge","task.done","task.blocked","task.verifying","task.failed","task.outcome_unknown","task.awaiting_review"],"reasons":[]},
  "task.awaiting_merge": {"entity":"task","state":"awaiting_merge","label":"待合并","glyph":"git-merge","kind":"needs_owner","where":["W","H","R"],"notify":true,"notifyWhen":"when the pull request's CI is green, or CI failed (reason ci_failed)","to":["task.finalizing","task.failed","task.running","task.cancelled"],"reasons":["task.awaiting_merge.ci_failed"]},
  "task.done": {"entity":"task","state":"done","label":"已完成","glyph":"circle-check","kind":"success","where":["W","H"],"notify":true,"to":[],"reasons":[]},
  "task.failed": {"entity":"task","state":"failed","label":"失败","glyph":"circle-x","kind":"error","where":["W","H"],"notify":true,"to":["task.queued"],"reasons":["task.failed.tests","task.failed.agent_exit","task.failed.agent_start","task.failed.pr_closed","task.failed.timeout"]},
  "task.cancelled": {"entity":"task","state":"cancelled","label":"已取消","glyph":"circle-slash","kind":"ended","where":["W"],"notify":false,"to":[],"reasons":[]},
  "task.outcome_unknown": {"entity":"task","state":"outcome_unknown","label":"结果未知","glyph":"circle-question-mark","kind":"unknown","where":["W","H","R"],"notify":true,"to":["task.done","task.failed","task.queued","task.awaiting_review"],"reasons":["task.outcome_unknown.lost_contact","task.outcome_unknown.lane_host_lost","task.outcome_unknown.verify_unclear","task.outcome_unknown.archive_unconfirmed","task.outcome_unknown.setup_unconfirmed"]},
  "step.running": {"entity":"step","state":"running","label":"运行中","glyph":"loader-circle","kind":"active","where":["W","I"],"notify":false,"to":["step.done","step.failed"],"reasons":[]},
  "step.done": {"entity":"step","state":"done","label":"已完成","glyph":"circle-check","kind":"success","where":["W","I"],"notify":false,"to":[],"reasons":[]},
  "step.failed": {"entity":"step","state":"failed","label":"失败","glyph":"circle-x","kind":"error","where":["W","I"],"notify":false,"to":["step.running","step.fixed"],"reasons":[]},
  "step.fixed": {"entity":"step","state":"fixed","label":"已修复","glyph":"circle-check","kind":"success","where":["W","I"],"notify":false,"to":[],"reasons":[]},
  "approval.pending": {"entity":"approval","state":"pending","label":"待审批","glyph":"hand","kind":"needs_owner","where":["I","W","R"],"notify":true,"to":["approval.sending","approval.expired","approval.superseded"],"reasons":[]},
  "approval.sending": {"entity":"approval","state":"sending","label":"正在发送","glyph":"loader-circle","kind":"active","where":["I"],"notify":false,"to":["approval.allowed_once","approval.allowed_for_task","approval.denied","approval.delivery_failed","approval.superseded"],"reasons":[],"after":{"ms":15000,"label":"等待对方确认"}},
  "approval.allowed_once": {"entity":"approval","state":"allowed_once","label":"已允许一次","glyph":"circle-check","kind":"success","where":["I","W"],"notify":false,"to":[],"reasons":[]},
  "approval.allowed_for_task": {"entity":"approval","state":"allowed_for_task","label":"本任务已允许","glyph":"shield-check","kind":"success","where":["I","W"],"notify":false,"to":[],"reasons":[]},
  "approval.denied": {"entity":"approval","state":"denied","label":"已拒绝","glyph":"circle-slash","kind":"ended","where":["I","W"],"notify":false,"to":[],"reasons":[]},
  "approval.expired": {"entity":"approval","state":"expired","label":"已过期","glyph":"clock","kind":"ended","where":["I","W"],"notify":false,"to":[],"reasons":["approval.expired.timeout"]},
  "approval.superseded": {"entity":"approval","state":"superseded","label":"已失效","glyph":"replace","kind":"ended","where":["I","W"],"notify":false,"to":[],"reasons":["approval.superseded.newer","approval.superseded.task_ended","approval.superseded.cleared"]},
  "approval.delivery_failed": {"entity":"approval","state":"delivery_failed","label":"未送达","glyph":"triangle-exclamation-point","kind":"error","where":["I","W"],"notify":true,"to":["approval.sending","approval.allowed_once","approval.allowed_for_task","approval.denied","approval.superseded"],"reasons":["approval.delivery_failed.agent_disconnected"]},
  "question.pending": {"entity":"question","state":"pending","label":"待回答","glyph":"message-circle-question-mark","kind":"needs_owner","where":["I","W","R"],"notify":true,"to":["question.sending","question.superseded"],"reasons":[]},
  "question.sending": {"entity":"question","state":"sending","label":"正在发送","glyph":"loader-circle","kind":"active","where":["I"],"notify":false,"to":["question.answered","question.delivery_failed","question.superseded"],"reasons":[],"after":{"ms":15000,"label":"等待对方确认"}},
  "question.answered": {"entity":"question","state":"answered","label":"已回答","glyph":"circle-check","kind":"success","where":["I","W"],"notify":false,"to":[],"reasons":[]},
  "question.superseded": {"entity":"question","state":"superseded","label":"已失效","glyph":"replace","kind":"ended","where":["I","W"],"notify":false,"to":[],"reasons":["question.superseded.task_ended","question.superseded.cleared"]},
  "question.delivery_failed": {"entity":"question","state":"delivery_failed","label":"未送达","glyph":"triangle-exclamation-point","kind":"error","where":["I","W"],"notify":true,"to":["question.sending","question.answered","question.superseded"],"reasons":["question.delivery_failed.agent_disconnected"]},
  "job.scheduled": {"entity":"job","state":"scheduled","label":"已排期","glyph":"calendar-clock","kind":"queued","where":["W"],"notify":false,"to":["job.running","job.paused"],"reasons":[]},
  "job.running": {"entity":"job","state":"running","label":"运行中","glyph":"loader-circle","kind":"active","where":["W","H"],"notify":false,"to":["job.delivered","job.late","job.failed","job.needs_owner"],"reasons":[]},
  "job.delivered": {"entity":"job","state":"delivered","label":"已送达","glyph":"circle-check","kind":"success","where":["W"],"notify":true,"to":["job.scheduled"],"reasons":[]},
  "job.late": {"entity":"job","state":"late","label":"已延迟","glyph":"clock-exclamation-point","kind":"warning","where":["W"],"notify":true,"to":["job.delivered","job.failed"],"reasons":["job.late.asleep","job.late.core_down"]},
  "job.failed": {"entity":"job","state":"failed","label":"失败","glyph":"circle-x","kind":"error","where":["W"],"notify":true,"to":["job.scheduled","job.running"],"reasons":["job.failed.source"]},
  "job.paused": {"entity":"job","state":"paused","label":"已暂停","glyph":"circle-pause","kind":"ended","where":["W"],"notify":false,"to":["job.scheduled"],"reasons":[]},
  "job.needs_owner": {"entity":"job","state":"needs_owner","label":"等你处理","glyph":"hand","kind":"needs_owner","where":["W","R"],"notify":true,"to":["job.running","job.failed"],"reasons":["job.needs_owner.captcha"]},
  "source.ready": {"entity":"source","state":"ready","label":null,"glyph":null,"kind":"idle","where":[],"notify":false,"to":["source.auth_expired","source.unreachable"],"reasons":[]},
  "source.auth_expired": {"entity":"source","state":"auth_expired","label":"授权已失效","glyph":"hand","kind":"needs_owner","where":["W"],"notify":true,"to":["source.ready"],"reasons":[]},
  "source.unreachable": {"entity":"source","state":"unreachable","label":"无法访问","glyph":"cloud-off","kind":"warning","where":["W"],"notify":false,"to":["source.ready","source.auth_expired"],"reasons":[]},
  "file.reading": {"entity":"file","state":"reading","label":"读取中","glyph":"loader-circle","kind":"active","where":["W","I"],"notify":false,"to":["file.ready","file.too_large","file.unsupported","file.missing"],"reasons":[]},
  "file.ready": {"entity":"file","state":"ready","label":null,"glyph":null,"kind":"idle","where":[],"notify":false,"to":["file.missing","file.reading"],"reasons":[]},
  "file.too_large": {"entity":"file","state":"too_large","label":"文件过大","glyph":"circle-x","kind":"error","where":["W","I"],"notify":false,"to":[],"reasons":[]},
  "file.unsupported": {"entity":"file","state":"unsupported","label":"格式不支持","glyph":"circle-x","kind":"error","where":["W","I"],"notify":false,"to":[],"reasons":[]},
  "file.missing": {"entity":"file","state":"missing","label":"已移动或删除","glyph":"file-question-mark","kind":"warning","where":["W","I"],"notify":false,"to":["file.reading"],"reasons":[]},
  "credential.not_set": {"entity":"credential","state":"not_set","label":"未设置","glyph":"circle-dashed","kind":"queued","where":["W"],"notify":false,"to":["credential.checking"],"reasons":[]},
  "credential.checking": {"entity":"credential","state":"checking","label":"检查中","glyph":"loader-circle","kind":"active","where":["W"],"notify":false,"to":["credential.valid","credential.invalid","credential.keychain_denied"],"reasons":[]},
  "credential.valid": {"entity":"credential","state":"valid","label":"可用","glyph":"circle-check","kind":"success","where":["W"],"notify":false,"to":["credential.checking","credential.invalid"],"reasons":[]},
  "credential.invalid": {"entity":"credential","state":"invalid","label":"已失效","glyph":"circle-x","kind":"error","where":["W"],"notify":true,"to":["credential.checking"],"reasons":[]},
  "credential.keychain_denied": {"entity":"credential","state":"keychain_denied","label":"钥匙串已拒绝","glyph":"lock","kind":"warning","where":["W"],"notify":false,"to":["credential.checking"],"reasons":[]},
  "agent.ready": {"entity":"agent","state":"ready","label":"就绪","glyph":"circle-check","kind":"success","where":["W"],"notify":false,"to":["agent.not_installed","agent.not_logged_in","agent.untested"],"reasons":[]},
  "agent.not_installed": {"entity":"agent","state":"not_installed","label":"未安装","glyph":"package-x","kind":"warning","where":["W"],"notify":false,"to":["agent.ready","agent.not_logged_in","agent.untested"],"reasons":[]},
  "agent.not_logged_in": {"entity":"agent","state":"not_logged_in","label":"未登录","glyph":"log-in","kind":"warning","where":["W"],"notify":false,"to":["agent.ready","agent.not_installed","agent.untested"],"reasons":[]},
  "agent.untested": {"entity":"agent","state":"untested","label":"版本未验证","glyph":"flask-conical","kind":"warning","where":["W"],"notify":false,"to":["agent.ready","agent.not_installed","agent.not_logged_in"],"reasons":[]},
  "core.connected": {"entity":"core","state":"connected","label":null,"glyph":null,"kind":"idle","where":[],"notify":false,"to":["core.reconnecting"],"reasons":[]},
  "core.reconnecting": {"entity":"core","state":"reconnecting","label":"正在重新连接","glyph":"loader-circle","kind":"active","where":["B"],"notify":false,"to":["core.connected","core.disconnected"],"reasons":[],"showAfterMs":1000},
  "core.disconnected": {"entity":"core","state":"disconnected","label":"核心未运行","glyph":"unplug","kind":"warning","where":["B"],"notify":false,"to":["core.reconnecting","core.connected"],"reasons":["core.disconnected.version_mismatch"]},
} as const satisfies Record<StatusKey, Spec>;

export const REASONS = {"bot.model_unavailable.quota":"模型额度已用完","bot.model_unavailable.provider":"模型服务无法访问","conversation.stopped.kept":"回复已保留","conversation.failed.network":"网络已断开","conversation.failed.provider":"模型服务没有响应","task.blocked.dependency":"在等前置任务完成","task.blocked.owner_input":"需要你补充信息","task.blocked.merge_conflict":"目标分支已更新，合并有冲突","task.blocked.remote_diverged":"远端分支已被改动","task.awaiting_merge.ci_failed":"PR 上的 CI 没有通过","task.failed.tests":"测试未通过","task.failed.agent_exit":"编码代理意外退出","task.failed.agent_start":"编码代理没有启动","task.failed.pr_closed":"PR 已关闭，没有合并","task.failed.timeout":"超过截止时间","task.outcome_unknown.lost_contact":"与编码代理失去联系，无法确认是否已执行","task.outcome_unknown.lane_host_lost":"编码代理进程中断时有一步正在执行","task.outcome_unknown.verify_unclear":"外部检查的结果不明确","task.outcome_unknown.archive_unconfirmed":"无法确认 OpenSpec 归档是否完整","task.outcome_unknown.setup_unconfirmed":"无法确认工作区和车道是否已建好","approval.expired.timeout":"对方已停止等待","approval.superseded.newer":"已被新请求取代","approval.superseded.task_ended":"任务已结束","approval.superseded.cleared":"对方已撤回请求","approval.delivery_failed.agent_disconnected":"编码代理已断开，决定没有送到","question.superseded.task_ended":"任务已结束","question.superseded.cleared":"对方已撤回请求","question.delivery_failed.agent_disconnected":"编码代理已断开，决定没有送到","job.late.asleep":"Mac 在计划时间处于睡眠","job.late.core_down":"计划时间核心未运行","job.failed.source":"信息来源无法访问","job.needs_owner.captcha":"需要验证码","core.disconnected.version_mismatch":"核心版本不匹配，需要更新"} as const satisfies Record<ReasonCode, string>;

export const COUNTERS = {"unread":{"template":"{n} 条未读","cap":99},"tasks":{"template":"{n} 个任务"}} as const satisfies Record<CounterId, { template: string; cap?: number }>;

export const RISKS = {"scope":{"label":"超出范围","glyph":"square-dashed","tone":"default","tier":1},"external":{"label":"外部","glyph":"arrow-up-right","tone":"warning","tier":2},"irreversible":{"label":"不可逆","glyph":"trash","tone":"danger","tier":3},"credential":{"label":"凭据","glyph":"key-round","tone":"danger","tier":3},"trust_config":{"label":"信任配置","glyph":"shield-cog","tone":"danger","tier":3}} as const satisfies Record<RiskId, { label: string; glyph: GlyphName; tone: "default" | "warning" | "danger"; tier: 1 | 2 | 3 }>;
