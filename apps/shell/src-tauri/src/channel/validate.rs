//! Strict validation of outbound (WebView -> core) and inbound (core -> WebView) frames.

use serde_json::Value;

use super::frames::{BridgeError, ClientFrame, CoreFrame, MAX_OWNER_FRAME_BYTES};

const CROCKFORD_ULID_LEN: usize = 26;

const STATIC_TOPICS: &[&str] = &[
    "tasks",
    "approvals",
    "questions",
    "attention",
    "agents",
    "credentials",
    "settings",
    "repos",
    "templates",
];

const COMMAND_NAMES: &[&str] = &[
    "task.dispatch",
    "task.cancel",
    "task.retry",
    "task.sendBack",
    "task.accept",
    "task.discard",
    "task.resolveUnknown",
    "task.openLane",
    "task.openPr",
    "task.refreshMerge",
    "attention.answer",
    "approval.resend",
    "question.resend",
    "agent.configure",
    "agent.recheck",
    "agent.optIn",
    "credential.set",
    "credential.check",
    "credential.remove",
    "settings.update",
    "repo.add",
    "repo.remove",
    "repo.confirmChecks",
    "template.save",
    "template.remove",
];

const ENTITY_IDS: &[&str] = &[
    "bot",
    "conversation",
    "task",
    "step",
    "approval",
    "question",
    "job",
    "source",
    "file",
    "credential",
    "agent",
    "core",
];

pub fn is_ulid(body: &str) -> bool {
    body.len() == CROCKFORD_ULID_LEN
        && body.bytes().all(|b| {
            matches!(
                b,
                b'0'..=b'9'
                    | b'A'..=b'H'
                    | b'J'..=b'K'
                    | b'M'..=b'N'
                    | b'P'..=b'T'
                    | b'V'..=b'Z'
            )
        })
}

pub fn is_id_of(prefix: &str, value: &str) -> bool {
    value
        .strip_prefix(prefix)
        .and_then(|rest| rest.strip_prefix('_'))
        .is_some_and(is_ulid)
}

pub fn is_known_command(name: &str) -> bool {
    COMMAND_NAMES.contains(&name)
}

pub fn is_valid_topic(topic: &str) -> bool {
    if STATIC_TOPICS.contains(&topic) {
        return true;
    }
    let mut parts = topic.split(':');
    match (parts.next(), parts.next(), parts.next()) {
        (Some("steps" | "evidence"), Some(task_id), None) => is_id_of("task", task_id),
        _ => false,
    }
}

pub fn validate_outbound_frame(raw: &Value) -> Result<(ClientFrame, String), BridgeError> {
    let encoded = serde_json::to_string(raw)
        .map_err(|_| BridgeError::new("malformed_frame", "frame could not be serialized", false))?;
    if encoded.len() > MAX_OWNER_FRAME_BYTES {
        return Err(BridgeError::new(
            "frame_too_large",
            "outbound frame exceeds owner channel limit",
            false,
        ));
    }
    let obj = raw
        .as_object()
        .ok_or_else(|| BridgeError::new("malformed_frame", "frame must be a JSON object", false))?;
    let frame_type = obj.get("type").and_then(Value::as_str).ok_or_else(|| {
        BridgeError::new("malformed_frame", "frame is missing a string type", false)
    })?;
    if frame_type == "hello" {
        return Err(BridgeError::new(
            "not_permitted",
            "hello is owned by the Rust host",
            false,
        ));
    }
    let frame: ClientFrame = serde_json::from_value(raw.clone()).map_err(|err| {
        BridgeError::new("malformed_frame", format!("invalid frame: {err}"), false)
    })?;
    validate_client_frame(&frame)?;
    let line = serde_json::to_string(&frame)
        .map_err(|_| BridgeError::new("malformed_frame", "frame serialization failed", false))?;
    if line.len() > MAX_OWNER_FRAME_BYTES {
        return Err(BridgeError::new(
            "frame_too_large",
            "outbound frame exceeds owner channel limit",
            false,
        ));
    }
    Ok((frame, line))
}

fn validate_client_frame(frame: &ClientFrame) -> Result<(), BridgeError> {
    match frame {
        ClientFrame::Hello { .. } => Err(BridgeError::new(
            "not_permitted",
            "hello is owned by the Rust host",
            false,
        )),
        ClientFrame::Subscribe {
            subscription_id,
            topics,
        } => {
            if !is_id_of("sub", subscription_id) || topics.is_empty() || topics.len() > 16 {
                return Err(BridgeError::new(
                    "malformed_frame",
                    "subscribe requires sub_<ULID> and 1..=16 topics",
                    false,
                ));
            }
            for topic in topics {
                if !is_valid_topic(topic) {
                    return Err(BridgeError::new(
                        "invalid_args",
                        format!("unknown subscription topic: {topic}"),
                        false,
                    ));
                }
            }
            Ok(())
        }
        ClientFrame::Unsubscribe { subscription_id } => {
            if !is_id_of("sub", subscription_id) {
                return Err(BridgeError::new(
                    "malformed_frame",
                    "unsubscribe requires sub_<ULID>",
                    false,
                ));
            }
            Ok(())
        }
        ClientFrame::Command {
            command_id,
            name,
            args,
        } => {
            if !is_id_of("cmd", command_id) {
                return Err(BridgeError::new(
                    "malformed_frame",
                    "command.commandId must be cmd_<ULID>",
                    false,
                ));
            }
            if !is_known_command(name) {
                return Err(BridgeError::new(
                    "unknown_command",
                    format!("unknown command: {name}"),
                    false,
                ));
            }
            if !args.is_object() {
                return Err(BridgeError::new(
                    "malformed_frame",
                    "command.args must be a JSON object",
                    false,
                ));
            }
            Ok(())
        }
        ClientFrame::Ping { .. } => Ok(()),
        ClientFrame::Presence { visible, .. } => {
            if visible.len() > 64 {
                return Err(BridgeError::new(
                    "malformed_frame",
                    "presence.visible exceeds 64 items",
                    false,
                ));
            }
            for item in visible {
                if !ENTITY_IDS.contains(&item.entity.as_str())
                    || item.id.is_empty()
                    || item.id.len() > 64
                {
                    return Err(BridgeError::new(
                        "malformed_frame",
                        "presence.visible entry has invalid entity or id",
                        false,
                    ));
                }
            }
            Ok(())
        }
    }
}

pub fn validate_inbound_frame(line: &str) -> Result<CoreFrame, BridgeError> {
    if line.len() > MAX_OWNER_FRAME_BYTES {
        return Err(BridgeError::new(
            "frame_too_large",
            "inbound frame exceeds owner channel limit",
            false,
        ));
    }
    let raw: Value = serde_json::from_str(line).map_err(|_| {
        BridgeError::new("malformed_frame", "inbound frame is not valid JSON", false)
    })?;
    let obj = raw.as_object().ok_or_else(|| {
        BridgeError::new("malformed_frame", "inbound frame must be an object", false)
    })?;
    let frame_type = obj.get("type").and_then(Value::as_str).ok_or_else(|| {
        BridgeError::new("malformed_frame", "inbound frame has no string type", false)
    })?;
    if !matches!(
        frame_type,
        "welcome" | "snapshot" | "changed" | "result" | "error" | "pong"
    ) {
        return Err(BridgeError::new(
            "unknown_message_type",
            format!("unknown inbound message type: {frame_type}"),
            false,
        ));
    }
    let frame: CoreFrame = serde_json::from_value(raw).map_err(|err| {
        BridgeError::new(
            "malformed_frame",
            format!("invalid core frame: {err}"),
            false,
        )
    })?;
    validate_core_frame(&frame)?;
    Ok(frame)
}

fn validate_core_frame(frame: &CoreFrame) -> Result<(), BridgeError> {
    match frame {
        CoreFrame::Welcome {
            core_version,
            boot_id,
            server_time,
            ..
        } => {
            if core_version.is_empty()
                || core_version.len() > 64
                || !is_id_of("boot", boot_id)
                || server_time.is_empty()
            {
                return Err(BridgeError::new(
                    "malformed_frame",
                    "invalid welcome frame",
                    false,
                ));
            }
            Ok(())
        }
        CoreFrame::Snapshot {
            subscription_id,
            as_of,
            rows,
            ..
        } => {
            if !is_id_of("sub", subscription_id) || as_of.is_empty() || rows.len() > 100_000 {
                return Err(BridgeError::new(
                    "malformed_frame",
                    "invalid snapshot frame",
                    false,
                ));
            }
            Ok(())
        }
        CoreFrame::Changed {
            subscription_id,
            entity,
            id,
            row,
            ..
        } => {
            if !is_id_of("sub", subscription_id) || entity.is_empty() || id.is_empty() {
                return Err(BridgeError::new(
                    "malformed_frame",
                    "invalid changed header",
                    false,
                ));
            }
            if let Some(row_val) = row {
                let same_entity =
                    row_val.get("entity").and_then(Value::as_str) == Some(entity.as_str());
                let same_id = row_val.get("id").and_then(Value::as_str) == Some(id.as_str());
                if !same_entity || !same_id {
                    return Err(BridgeError::new(
                        "malformed_frame",
                        "changed row entity/id mismatch",
                        false,
                    ));
                }
            }
            Ok(())
        }
        CoreFrame::Result {
            command_id,
            ok,
            receipt,
            error,
            ..
        } => {
            let valid = is_id_of("cmd", command_id)
                && if *ok {
                    receipt.is_some() && error.is_none()
                } else {
                    error.is_some() && receipt.is_none()
                };
            if !valid {
                return Err(BridgeError::new(
                    "malformed_frame",
                    "invalid result frame",
                    false,
                ));
            }
            Ok(())
        }
        CoreFrame::Error { .. } | CoreFrame::Pong { .. } => Ok(()),
    }
}
