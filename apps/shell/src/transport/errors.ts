import type { ErrorCode, ProtocolError } from "@talktalk/protocol";

export interface FormattedCommandError {
  readonly code: ErrorCode;
  readonly message: string;
  readonly retryable: boolean;
}

const ERROR_COPY: Readonly<Record<ErrorCode, string>> = {
  hello_required: "连接尚未完成握手，请等待重新建立连接后再操作。",
  unauthorized: "核心拒绝了本次会话令牌，请重新启动核心。",
  protocol_mismatch: "界面与核心协议主版本不一致，请更新到同一版本。",
  frame_too_large: "发送内容超过通道上限，请精简输入后再试。",
  malformed_frame: "请求格式不符合协议要求，请刷新当前视图后再试。",
  unknown_message_type: "收到未知协议消息，请检查界面与核心版本。",
  unavailable: "核心当前不可达，请等待连接恢复后再试。",
  unknown_command: "核心不支持该操作，请升级核心版本。",
  invalid_args: "提交的参数不符合要求，请核对输入后重新提交。",
  not_found: "目标记录已不存在，请返回列表查看最新状态。",
  invalid_transition: "当前状态不允许执行此操作，请以最新快照为准。",
  precondition_failed: "前置条件已变化，请确认最新状态后再试。",
  stale_origin: "该请求已被更新的事件替代，无需再次提交。",
  gate_refused: "前置检查未通过，请先处理检查项后再试。",
  not_permitted: "当前模式不允许此操作，请在桌面主窗口中执行。",
  conflict: "存在冲突操作正在进行，请等待当前操作结束。",
  read_only: "核心当前处于只读保护中，请稍后再试。",
  internal: "核心处理时遇到内部异常，请稍后再试。",
  stale_generation: "当前会话已切换到新一轮，请在新一轮中操作。",
  lane_mismatch: "操作目标与工作区不匹配，请重新选择目标。",
  stale_epoch: "操作序号已落后，请以最新状态为准。",
  timeout: "等待响应超时，请稍后再试。",
  lane_closed: "工作区会话已结束，请重新发起。",
};

/**
 * Map a typed C0 protocol error to concise Simplified Chinese copy (cause + next step,
 * 1-2 sentences, no apology, no internal terms).
 */
export function formatCommandError(error: ProtocolError): FormattedCommandError {
  return {
    code: error.code,
    message: ERROR_COPY[error.code],
    retryable: error.retryable,
  };
}
