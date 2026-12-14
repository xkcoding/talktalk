//! Tauri IPC commands for the owner-channel bridge (fixed allowlisted command surface).

use std::sync::Arc;

use serde_json::Value;
use tauri::State;
use tauri::ipc::Channel;
use tokio::sync::Mutex;

use super::frames::{BridgeError, ClientFrame, DownstreamEvent};
use super::paths::ControlPaths;
use super::session::{BackoffConfig, EventSink, SessionConfig, SessionHandle, spawn_session};
use super::validate::validate_outbound_frame;

pub struct ChannelBridgeState {
    session: Mutex<Option<SessionHandle>>,
    client_version: String,
}

impl Default for ChannelBridgeState {
    fn default() -> Self {
        Self::new(env!("CARGO_PKG_VERSION").to_owned())
    }
}

impl ChannelBridgeState {
    pub fn new(client_version: String) -> Self {
        Self {
            session: Mutex::new(None),
            client_version,
        }
    }

    pub async fn connect_with_sink(
        &self,
        paths: ControlPaths,
        backoff: BackoffConfig,
        sink: EventSink,
    ) -> Result<(), BridgeError> {
        let mut guard = self.session.lock().await;
        if let Some(prev) = guard.take() {
            prev.close();
        }
        let handle = spawn_session(
            SessionConfig {
                paths,
                client_version: self.client_version.clone(),
                backoff,
            },
            sink,
        );
        *guard = Some(handle);
        Ok(())
    }

    pub async fn send_subscribe(&self, raw: &Value) -> Result<(), BridgeError> {
        let (frame, _line) = validate_outbound_frame(raw)?;
        if !matches!(
            frame,
            ClientFrame::Subscribe { .. } | ClientFrame::Unsubscribe { .. }
        ) {
            return Err(BridgeError::new(
                "malformed_frame",
                "channel_subscribe accepts only subscribe or unsubscribe frames",
                false,
            ));
        }
        let handle = self.active_handle().await?;
        handle.send_raw(raw).await
    }

    pub async fn send_command(&self, raw: &Value) -> Result<(), BridgeError> {
        let (frame, _line) = validate_outbound_frame(raw)?;
        if !matches!(
            frame,
            ClientFrame::Command { .. } | ClientFrame::Presence { .. }
        ) {
            return Err(BridgeError::new(
                "malformed_frame",
                "channel_command accepts only command or presence frames",
                false,
            ));
        }
        let handle = self.active_handle().await?;
        handle.send_raw(raw).await
    }

    pub async fn close_session(&self) -> Result<(), BridgeError> {
        let mut guard = self.session.lock().await;
        if let Some(handle) = guard.take() {
            handle.close();
        }
        Ok(())
    }

    async fn active_handle(&self) -> Result<SessionHandle, BridgeError> {
        let guard = self.session.lock().await;
        guard
            .as_ref()
            .cloned()
            .ok_or_else(|| BridgeError::new("unavailable", "owner channel is not connected", true))
    }
}

#[tauri::command]
pub async fn channel_connect(
    app: tauri::AppHandle,
    state: State<'_, ChannelBridgeState>,
    on_event: Channel<DownstreamEvent>,
) -> Result<(), BridgeError> {
    let paths = ControlPaths::resolve_default().ok_or_else(BridgeError::core_not_installed)?;
    let sink: EventSink = Arc::new(move |event: DownstreamEvent| {
        match daemon_event(&event) {
            Some(Ok(build)) => talktalk_shell::daemon::host::welcome(app.clone(), build),
            Some(Err(_)) => talktalk_shell::daemon::host::protocol_mismatch(&app),
            None => {}
        }
        let _ = on_event.send(event);
    });
    state
        .connect_with_sink(paths, BackoffConfig::default(), sink)
        .await
}

#[tauri::command]
pub async fn channel_subscribe(
    state: State<'_, ChannelBridgeState>,
    frame: Value,
) -> Result<(), BridgeError> {
    state.send_subscribe(&frame).await
}

#[tauri::command]
pub async fn channel_command(
    state: State<'_, ChannelBridgeState>,
    frame: Value,
) -> Result<(), BridgeError> {
    state.send_command(&frame).await
}

#[tauri::command]
pub async fn channel_close(state: State<'_, ChannelBridgeState>) -> Result<(), BridgeError> {
    state.close_session().await
}

pub(super) fn daemon_event(
    event: &DownstreamEvent,
) -> Option<Result<talktalk_shell::daemon::version::Build, &'static str>> {
    match event {
        DownstreamEvent::Frame {
            frame:
                super::frames::CoreFrame::Welcome {
                    core_version,
                    protocol_version,
                    ..
                },
        } => Some(Ok(talktalk_shell::daemon::version::Build {
            core_version: core_version.clone(),
            protocol_major: protocol_version.major,
        })),
        DownstreamEvent::State {
            state,
            cause: Some(cause),
            ..
        } if state == "disconnected" && cause == "protocol_mismatch" => {
            Some(Err("protocol_mismatch"))
        }
        _ => None,
    }
}
