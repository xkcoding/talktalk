use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::time::Duration;

use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::UnixListener;
use tokio::sync::mpsc;

use super::commands::ChannelBridgeState;
use super::frames::{CoreFrame, DownstreamEvent, MAX_OWNER_FRAME_BYTES};
use super::paths::ControlPaths;
use super::session::BackoffConfig;

static NEXT_CMD_TEST_DIR: AtomicU64 = AtomicU64::new(1);

struct TempDir {
    paths: ControlPaths,
}

impl TempDir {
    fn create(token: &str) -> Result<Self, Box<dyn std::error::Error>> {
        let id = NEXT_CMD_TEST_DIR.fetch_add(1, Ordering::Relaxed);
        let dir = PathBuf::from(format!("/tmp/tt-cmd-{}-{id}", std::process::id()));
        let paths = ControlPaths::from_control_dir(dir);
        if let Some(run_dir) = paths.socket_path.parent() {
            std::fs::create_dir_all(run_dir)?;
        }
        std::fs::write(&paths.token_path, token)?;
        Ok(Self { paths })
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.paths.control_dir);
    }
}

fn run_async<F, T>(fut: F) -> Result<T, Box<dyn std::error::Error>>
where
    F: std::future::Future<Output = Result<T, Box<dyn std::error::Error>>>,
{
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    rt.block_on(fut)
}

#[test]
fn rejects_unknown_malformed_and_oversize_frames_without_writing_socket()
-> Result<(), Box<dyn std::error::Error>> {
    run_async(async {
        let temp = TempDir::create("tok-cmd-validation")?;
        let listener = UnixListener::bind(&temp.paths.socket_path)?;
        let post_hello_bytes = Arc::new(AtomicUsize::new(0));
        let post_hello_srv = Arc::clone(&post_hello_bytes);

        let server = tokio::spawn(async move {
            if let Ok((stream, _)) = listener.accept().await {
                let (r, mut w) = stream.into_split();
                let mut reader = BufReader::new(r);
                let mut hello = String::new();
                let _ = reader.read_line(&mut hello).await;
                let welcome = json!({
                    "type": "welcome",
                    "coreVersion": "0.1.0",
                    "protocolVersion": { "major": 1, "minor": 0 },
                    "bootId": "boot_01J00000000000000000000001",
                    "serverTime": "2026-12-10T12:00:00.000Z"
                });
                let _ = w.write_all(format!("{welcome}\n").as_bytes()).await;
                let _ = w.flush().await;

                let mut extra = String::new();
                while let Ok(n) = reader.read_line(&mut extra).await {
                    if n == 0 {
                        break;
                    }
                    post_hello_srv.fetch_add(n, Ordering::SeqCst);
                    extra.clear();
                }
            }
        });

        let bridge = ChannelBridgeState::new("0.0.0".to_owned());
        let (ev_tx, mut ev_rx) = mpsc::unbounded_channel::<DownstreamEvent>();
        let sink = Arc::new(move |ev: DownstreamEvent| {
            let _ = ev_tx.send(ev);
        });
        bridge
            .connect_with_sink(
                temp.paths.clone(),
                BackoffConfig {
                    initial_ms: 15,
                    factor: 2,
                    cap_ms: 40,
                    failures_until_disconnected: 2,
                    ..BackoffConfig::default()
                },
                sink,
            )
            .await
            .map_err(|e| e.message)?;

        // Wait until welcome arrives (connection is live).
        let _ = tokio::time::timeout(Duration::from_secs(2), ev_rx.recv()).await?;
        let _ = tokio::time::timeout(Duration::from_secs(2), ev_rx.recv()).await?;

        // 1. Unknown command name.
        let unknown = bridge
            .send_command(&json!({
                "type": "command",
                "commandId": "cmd_01J00000000000000000000001",
                "name": "shell.exec",
                "args": {}
            }))
            .await;
        assert_eq!(
            unknown.err().map(|e| e.code),
            Some("unknown_command".to_owned())
        );

        // 2. Malformed frames: bad commandId, non-object args, hello from WebView, wrong endpoint.
        let bad_id = bridge
            .send_command(&json!({
                "type": "command",
                "commandId": "not-a-ulid",
                "name": "task.cancel",
                "args": {}
            }))
            .await;
        assert_eq!(
            bad_id.err().map(|e| e.code),
            Some("malformed_frame".to_owned())
        );

        let bad_args = bridge
            .send_command(&json!({
                "type": "command",
                "commandId": "cmd_01J00000000000000000000001",
                "name": "task.cancel",
                "args": "not-an-object"
            }))
            .await;
        assert_eq!(
            bad_args.err().map(|e| e.code),
            Some("malformed_frame".to_owned())
        );

        let hello_attempt = bridge
            .send_command(&json!({
                "type": "hello",
                "client": { "kind": "shell", "version": "0.0.0" },
                "mode": "full",
                "protocolVersion": { "major": 1, "minor": 0 },
                "token": "forged"
            }))
            .await;
        assert_eq!(
            hello_attempt.err().map(|e| e.code),
            Some("not_permitted".to_owned())
        );

        let bad_topic = bridge
            .send_subscribe(&json!({
                "type": "subscribe",
                "subscriptionId": "sub_01J00000000000000000000001",
                "topics": ["nonexistent_topic"]
            }))
            .await;
        assert_eq!(
            bad_topic.err().map(|e| e.code),
            Some("invalid_args".to_owned())
        );

        // 3. Oversize frame (> 1 MiB).
        let huge_note = "x".repeat(MAX_OWNER_FRAME_BYTES + 128);
        let oversize = bridge
            .send_command(&json!({
                "type": "command",
                "commandId": "cmd_01J00000000000000000000002",
                "name": "task.sendBack",
                "args": { "taskId": "task_01J00000000000000000000001", "note": huge_note }
            }))
            .await;
        assert_eq!(
            oversize.err().map(|e| e.code),
            Some("frame_too_large".to_owned())
        );

        tokio::time::sleep(Duration::from_millis(50)).await;
        bridge.close_session().await.map_err(|e| e.message)?;
        let _ = tokio::time::timeout(Duration::from_secs(2), server).await;

        assert_eq!(post_hello_bytes.load(Ordering::SeqCst), 0);
        Ok(())
    })
}

#[test]
fn inbound_malformed_core_frame_is_never_delivered_to_webview()
-> Result<(), Box<dyn std::error::Error>> {
    run_async(async {
        let temp = TempDir::create("tok-inbound-check")?;
        let listener = UnixListener::bind(&temp.paths.socket_path)?;

        tokio::spawn(async move {
            if let Ok((stream, _)) = listener.accept().await {
                let (r, mut w) = stream.into_split();
                let mut reader = BufReader::new(r);
                let mut hello = String::new();
                let _ = reader.read_line(&mut hello).await;
                let welcome = json!({
                    "type": "welcome",
                    "coreVersion": "0.1.0",
                    "protocolVersion": { "major": 1, "minor": 0 },
                    "bootId": "boot_01J00000000000000000000001",
                    "serverTime": "2026-12-10T12:00:00.000Z"
                });
                let _ = w.write_all(format!("{welcome}\n").as_bytes()).await;
                // Send malformed changed frame (row entity mismatches frame entity).
                let bad_changed = json!({
                    "type": "changed",
                    "subscriptionId": "sub_01J00000000000000000000001",
                    "seq": 2,
                    "entity": "task",
                    "id": "task_01J00000000000000000000001",
                    "row": { "entity": "approval", "id": "approval_01J00000000000000000000001" }
                });
                let _ = w.write_all(format!("{bad_changed}\n").as_bytes()).await;
                let _ = w.flush().await;
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        });

        let bridge = ChannelBridgeState::new("0.0.0".to_owned());
        let (ev_tx, mut ev_rx) = mpsc::unbounded_channel::<DownstreamEvent>();
        let sink = Arc::new(move |ev: DownstreamEvent| {
            let _ = ev_tx.send(ev);
        });
        bridge
            .connect_with_sink(
                temp.paths.clone(),
                BackoffConfig {
                    initial_ms: 25,
                    factor: 2,
                    cap_ms: 50,
                    failures_until_disconnected: 2,
                    ..BackoffConfig::default()
                },
                sink,
            )
            .await
            .map_err(|e| e.message)?;

        let mut saw_malformed_cause = false;
        let mut delivered_changed = false;
        let deadline = tokio::time::Instant::now() + Duration::from_secs(2);
        while tokio::time::Instant::now() < deadline && !saw_malformed_cause {
            let rem = deadline.saturating_duration_since(tokio::time::Instant::now());
            if let Ok(Some(ev)) = tokio::time::timeout(rem, ev_rx.recv()).await {
                match ev {
                    DownstreamEvent::Frame {
                        frame: CoreFrame::Changed { .. },
                    } => delivered_changed = true,
                    DownstreamEvent::State {
                        state,
                        cause: Some(cause),
                        ..
                    } if state == "reconnecting" && cause == "malformed_frame" => {
                        saw_malformed_cause = true;
                    }
                    _ => {}
                }
            }
        }
        bridge.close_session().await.map_err(|e| e.message)?;
        assert!(!delivered_changed);
        assert!(saw_malformed_cause);
        Ok(())
    })
}

#[test]
fn valid_subscribe_and_command_reach_socket() -> Result<(), Box<dyn std::error::Error>> {
    run_async(async {
        let temp = TempDir::create("tok-valid-send")?;
        let listener = UnixListener::bind(&temp.paths.socket_path)?;
        let (got_tx, mut got_rx) = mpsc::unbounded_channel::<Value>();

        tokio::spawn(async move {
            if let Ok((stream, _)) = listener.accept().await {
                let (r, mut w) = stream.into_split();
                let mut reader = BufReader::new(r);
                let mut line = String::new();
                let _ = reader.read_line(&mut line).await;
                let welcome = json!({
                    "type": "welcome",
                    "coreVersion": "0.1.0",
                    "protocolVersion": { "major": 1, "minor": 0 },
                    "bootId": "boot_01J00000000000000000000001",
                    "serverTime": "2026-12-10T12:00:00.000Z"
                });
                let _ = w.write_all(format!("{welcome}\n").as_bytes()).await;
                let _ = w.flush().await;
                line.clear();
                while let Ok(n) = reader.read_line(&mut line).await {
                    if n == 0 {
                        break;
                    }
                    if let Ok(v) = serde_json::from_str::<Value>(&line) {
                        let _ = got_tx.send(v);
                    }
                    line.clear();
                }
            }
        });

        let bridge = ChannelBridgeState::new("0.0.0".to_owned());
        let (ev_tx, mut ev_rx) = mpsc::unbounded_channel::<DownstreamEvent>();
        bridge
            .connect_with_sink(
                temp.paths.clone(),
                BackoffConfig::default(),
                Arc::new(move |ev| {
                    let _ = ev_tx.send(ev);
                }),
            )
            .await
            .map_err(|e| e.message)?;

        let _ = tokio::time::timeout(Duration::from_secs(2), ev_rx.recv()).await?;
        let _ = tokio::time::timeout(Duration::from_secs(2), ev_rx.recv()).await?;

        bridge
            .send_subscribe(&json!({
                "type": "subscribe",
                "subscriptionId": "sub_01J00000000000000000000001",
                "topics": ["tasks", "attention"]
            }))
            .await
            .map_err(|e| e.message)?;
        bridge
            .send_command(&json!({
                "type": "command",
                "commandId": "cmd_01J00000000000000000000001",
                "name": "task.cancel",
                "args": { "taskId": "task_01J00000000000000000000001" }
            }))
            .await
            .map_err(|e| e.message)?;

        let first = tokio::time::timeout(Duration::from_secs(2), got_rx.recv()).await?;
        let second = tokio::time::timeout(Duration::from_secs(2), got_rx.recv()).await?;
        bridge.close_session().await.map_err(|e| e.message)?;

        assert_eq!(
            first
                .as_ref()
                .and_then(|v| v.get("type"))
                .and_then(Value::as_str),
            Some("subscribe")
        );
        assert_eq!(
            second
                .as_ref()
                .and_then(|v| v.get("type"))
                .and_then(Value::as_str),
            Some("command")
        );
        Ok(())
    })
}
