use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::UnixListener;
use tokio::sync::mpsc;

use super::commands::ChannelBridgeState;
use super::frames::DownstreamEvent;
use super::paths::ControlPaths;
use super::session::BackoffConfig;

const CANARY_TOKEN: &str = "canary-marker-alpha-bravo";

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
fn inv_shell_001_ipc_payloads_never_leak_token_or_paths() -> Result<(), Box<dyn std::error::Error>>
{
    run_async(async {
        let dir = PathBuf::from(format!("/tmp/tt-iso-{}", std::process::id()));
        let paths = ControlPaths::from_control_dir(dir.clone());
        if let Some(run_dir) = paths.socket_path.parent() {
            std::fs::create_dir_all(run_dir)?;
        }
        std::fs::write(&paths.token_path, CANARY_TOKEN)?;
        let listener = UnixListener::bind(&paths.socket_path)?;

        let server = tokio::spawn(async move {
            if let Ok((stream, _)) = listener.accept().await {
                let (r, mut w) = stream.into_split();
                let mut reader = BufReader::new(r);
                let mut hello = String::new();
                let _ = reader.read_line(&mut hello).await;
                let transcript = include_str!("../../tests/transcripts/basic.ndjson");
                for line in transcript.lines() {
                    if let Ok(v) = serde_json::from_str::<Value>(line)
                        && v.get("dir").and_then(Value::as_str) == Some("core")
                        && let Some(frame) = v.get("frame")
                    {
                        let _ = w.write_all(format!("{frame}\n").as_bytes()).await;
                    }
                }
                let _ = w.flush().await;
                tokio::time::sleep(Duration::from_millis(80)).await;
            }
        });

        let captured = Arc::new(Mutex::new(Vec::<Value>::new()));
        let captured_sink = Arc::clone(&captured);
        let (ev_tx, mut ev_rx) = mpsc::unbounded_channel::<DownstreamEvent>();

        let bridge = ChannelBridgeState::new("0.0.0".to_owned());
        bridge
            .connect_with_sink(
                paths.clone(),
                BackoffConfig {
                    initial_ms: 20,
                    factor: 2,
                    cap_ms: 40,
                    failures_until_disconnected: 2,
                    ..BackoffConfig::default()
                },
                Arc::new(move |ev| {
                    if let Ok(val) = serde_json::to_value(&ev)
                        && let Ok(mut guard) = captured_sink.lock()
                    {
                        guard.push(val);
                    }
                    let _ = ev_tx.send(ev);
                }),
            )
            .await
            .map_err(|e| e.message)?;

        let mut received = 0usize;
        let deadline = tokio::time::Instant::now() + Duration::from_secs(2);
        while received < 5 && tokio::time::Instant::now() < deadline {
            let rem = deadline.saturating_duration_since(tokio::time::Instant::now());
            if matches!(tokio::time::timeout(rem, ev_rx.recv()).await, Ok(Some(_))) {
                received += 1;
            }
        }

        // Also capture error payloads from validation & path errors.
        let mut errors = Vec::<Value>::new();
        if let Err(err) = bridge
            .send_command(&json!({
                "type": "command",
                "commandId": "cmd_01J00000000000000000000001",
                "name": "not.a.command",
                "args": {}
            }))
            .await
        {
            errors.push(serde_json::to_value(err)?);
        }
        let missing_paths = ControlPaths::from_control_dir(PathBuf::from("/tmp/tt-iso-missing"));
        if let Err(err) = missing_paths.read_token_for_connect() {
            errors.push(serde_json::to_value(err)?);
        }
        let long_paths = ControlPaths::from_control_dir(PathBuf::from(format!(
            "/tmp/tt-iso-{}",
            "x".repeat(96)
        )));
        if let Err(err) = long_paths.validate_socket_path_len() {
            errors.push(serde_json::to_value(err)?);
        }

        bridge.close_session().await.map_err(|e| e.message)?;
        let _ = tokio::time::timeout(Duration::from_secs(2), server).await;
        let _ = std::fs::remove_dir_all(&dir);

        let payloads = captured.lock().map_err(|_| "mutex poisoned")?.clone();
        assert!(payloads.len() >= 5);

        let token_path_str = paths.token_path.to_string_lossy().to_string();
        let socket_path_str = paths.socket_path.to_string_lossy().to_string();
        let bundle = json!({
            "canaryToken": CANARY_TOKEN,
            "forbiddenSubstrings": [
                CANARY_TOKEN,
                "owner.token",
                "core.sock",
                token_path_str,
                socket_path_str
            ],
            "downstreamEvents": payloads,
            "bridgeErrors": errors
        });

        let events_json = serde_json::to_string(&bundle["downstreamEvents"])?;
        let errors_json = serde_json::to_string(&bundle["bridgeErrors"])?;
        for forbidden in [
            CANARY_TOKEN,
            "owner.token",
            "core.sock",
            &token_path_str,
            &socket_path_str,
        ] {
            assert!(!events_json.contains(forbidden));
            assert!(!errors_json.contains(forbidden));
        }

        // Write captured IPC payload file for `apps/shell/test/token-isolation.test.ts`.
        let out_path =
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/ipc-capture.json");
        if let Some(parent) = out_path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let normalized = json!({
            "canaryToken": CANARY_TOKEN,
            "forbiddenSubstrings": [
                CANARY_TOKEN,
                "owner.token",
                "core.sock",
                "/run/owner.token",
                "/run/core.sock"
            ],
            "downstreamEvents": bundle["downstreamEvents"],
            "bridgeErrors": bundle["bridgeErrors"]
        });
        std::fs::write(
            &out_path,
            format!("{}\n", serde_json::to_string_pretty(&normalized)?),
        )?;
        Ok(())
    })
}
