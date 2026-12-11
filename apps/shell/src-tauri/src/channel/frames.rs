//! C0 owner-channel wire frame types.
//! Mirrors `packages/protocol/src/owner/messages.ts` and `errors.ts`.

use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const PROTOCOL_MAJOR: u32 = 1;
pub const PROTOCOL_MINOR: u32 = 0;
pub const MAX_OWNER_FRAME_BYTES: usize = 1024 * 1024;
pub const UNIX_PATH_MAX: usize = 104;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProtocolVersion {
    pub major: u32,
    pub minor: u32,
}

impl ProtocolVersion {
    pub const CURRENT: Self = Self {
        major: PROTOCOL_MAJOR,
        minor: PROTOCOL_MINOR,
    };

    pub fn is_compatible(&self) -> bool {
        self.major == PROTOCOL_MAJOR
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientInfo {
    pub kind: String,
    pub version: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WireError {
    pub code: String,
    pub message: String,
    pub retryable: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub details: Option<Value>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeError {
    pub code: String,
    pub message: String,
    pub retryable: bool,
}

impl BridgeError {
    pub fn new(code: impl Into<String>, message: impl Into<String>, retryable: bool) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            retryable,
        }
    }

    pub fn socket_path_too_long() -> Self {
        Self::new(
            "socket_path_too_long",
            "owner socket path exceeds macOS 104-byte Unix socket limit",
            false,
        )
    }

    pub fn core_not_installed() -> Self {
        Self::new(
            "core_not_installed",
            "control directory or owner token is missing",
            false,
        )
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VisibleSubject {
    pub entity: String,
    pub id: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ClientFrame {
    Hello {
        client: ClientInfo,
        mode: String,
        #[serde(rename = "protocolVersion")]
        protocol_version: ProtocolVersion,
        token: Option<String>,
    },
    Subscribe {
        #[serde(rename = "subscriptionId")]
        subscription_id: String,
        topics: Vec<String>,
    },
    Unsubscribe {
        #[serde(rename = "subscriptionId")]
        subscription_id: String,
    },
    Command {
        #[serde(rename = "commandId")]
        command_id: String,
        name: String,
        args: Value,
    },
    Ping {
        nonce: i64,
    },
    Presence {
        focused: bool,
        visible: Vec<VisibleSubject>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChunkInfo {
    pub index: u64,
    pub last: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Receipt {
    pub command_id: String,
    pub seq: u64,
    pub at: String,
    pub duplicate: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ErrorRef {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub subscription_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub command_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum CoreFrame {
    Welcome {
        #[serde(rename = "coreVersion")]
        core_version: String,
        #[serde(rename = "protocolVersion")]
        protocol_version: ProtocolVersion,
        #[serde(rename = "bootId")]
        boot_id: String,
        #[serde(rename = "serverTime")]
        server_time: String,
    },
    Snapshot {
        #[serde(rename = "subscriptionId")]
        subscription_id: String,
        #[serde(rename = "asOf")]
        as_of: String,
        seq: u64,
        chunk: ChunkInfo,
        rows: Vec<Value>,
    },
    Changed {
        #[serde(rename = "subscriptionId")]
        subscription_id: String,
        seq: u64,
        entity: String,
        id: String,
        row: Option<Value>,
    },
    Result {
        #[serde(rename = "commandId")]
        command_id: String,
        ok: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        receipt: Option<Receipt>,
        #[serde(skip_serializing_if = "Option::is_none")]
        value: Option<Value>,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<WireError>,
    },
    Error {
        error: WireError,
        fatal: bool,
        #[serde(rename = "ref", skip_serializing_if = "Option::is_none")]
        error_ref: Option<ErrorRef>,
    },
    Pong {
        nonce: i64,
    },
}

/// Events pushed from the Rust host to the WebView over the Tauri downstream `Channel`.
/// Never carries the owner token, token file path, or Unix socket path (INV-SHELL-001).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DownstreamEvent {
    State {
        state: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        cause: Option<String>,
    },
    Frame {
        frame: CoreFrame,
    },
}
