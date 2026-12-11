use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::UnixListener;
use tokio::sync::mpsc;

use super::frames::{CoreFrame, DownstreamEvent, ProtocolVersion};
use super::paths::ControlPaths;
use super::session::{BackoffConfig, SessionConfig, backoff_delay_ms, spawn_session};

static NEXT_DIR_ID: AtomicU64 = AtomicU64::new(1);

struct TempControlDir {
    paths: ControlPaths,
}

impl TempControlDir {
    fn create(token: &str) -> Result<Self, Box<dyn std::error::Error>> {
        let id = NEXT_DIR_ID.fetch_add(1, Ordering::Relaxed);
        let dir = PathBuf::from(format!("/tmp/tt-c4-{}-{id}", std::process::id()));
        let paths = ControlPaths::from_control_dir(dir);
        if let Some(run_dir) = paths.socket_path.parent() {
            std::fs::create_dir_all(run_dir)?;
        }
        std::fs::write(&paths.token_path, token)?;
        Ok(Self { paths })
    }
}

impl Drop for TempControlDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.paths.control_dir);
    }
}

fn welcome_frame(major: u32) -> Value {
    json!({
        "type": "welcome",
        "coreVersion": "0.1.0",
        "protocolVersion": { "major": major, "minor": 0 },
        "bootId": "boot_01J00000000000000000000001",
        "serverTime": "2026-12-10T12:00:00.000Z"
    })
}

fn fast_backoff() -> BackoffConfig {
    BackoffConfig {
        initial_ms: 15,
        factor: 2,
        cap_ms: 40,
        failures_until_disconnected: 2,
        welcome_timeout_ms: 2_000,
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
fn backoff_matches_c0_schedule() {
    let cfg = BackoffConfig::default();
    assert_eq!(backoff_delay_ms(cfg, 0), 250);
    assert_eq!(backoff_delay_ms(cfg, 1), 500);
    assert_eq!(backoff_delay_ms(cfg, 2), 1_000);
    assert_eq!(backoff_delay_ms(cfg, 3), 2_000);
    assert_eq!(backoff_delay_ms(cfg, 4), 4_000);
    assert_eq!(backoff_delay_ms(cfg, 5), 5_000);
    assert_eq!(backoff_delay_ms(cfg, 9), 5_000);
}

#[test]
fn connects_handshakes_replays_transcript_and_rereads_rotated_token()
-> Result<(), Box<dyn std::error::Error>> {
    run_async(async {
        let temp = TempControlDir::create("tok-initial-secret")?;
        let listener = UnixListener::bind(&temp.paths.socket_path)?;
        let seen_tokens = Arc::new(Mutex::new(Vec::<String>::new()));
        let seen_tokens_srv = Arc::clone(&seen_tokens);
        let token_path = temp.paths.token_path.clone();

        let server = tokio::spawn(async move {
            // Connection 1: expect initial token, send welcome + snapshot + changed, then drop.
            if let Ok((stream, _)) = listener.accept().await {
                let (r, mut w) = stream.into_split();
                let mut reader = BufReader::new(r);
                let mut hello_line = String::new();
                if reader.read_line(&mut hello_line).await.is_ok()
                    && let Ok(val) = serde_json::from_str::<Value>(&hello_line)
                    && let Some(tok) = val.get("token").and_then(Value::as_str)
                    && let Ok(mut guard) = seen_tokens_srv.lock()
                {
                    guard.push(tok.to_owned());
                }
                let welcome = welcome_frame(1);
                let _ = w.write_all(format!("{welcome}\n").as_bytes()).await;

                // Read subscribe frame from client and reply with golden transcript frames.
                let mut sub_line = String::new();
                let _ = reader.read_line(&mut sub_line).await;
                let transcript = include_str!("../../tests/transcripts/basic.ndjson");
                for line in transcript.lines() {
                    if let Ok(v) = serde_json::from_str::<Value>(line)
                        && v.get("dir").and_then(Value::as_str) == Some("core")
                        && let Some(frame) = v.get("frame")
                        && frame.get("type").and_then(Value::as_str) != Some("welcome")
                    {
                        let _ = w.write_all(format!("{frame}\n").as_bytes()).await;
                    }
                }
                let _ = w.flush().await;
                let _ = std::fs::write(&token_path, "tok-rotated-secret");
            }

            // Connection 2: verify rotated token was re-read from disk.
            if let Ok((stream, _)) = listener.accept().await {
                let (r, mut w) = stream.into_split();
                let mut reader = BufReader::new(r);
                let mut hello_line = String::new();
                if reader.read_line(&mut hello_line).await.is_ok()
                    && let Ok(val) = serde_json::from_str::<Value>(&hello_line)
                    && let Some(tok) = val.get("token").and_then(Value::as_str)
                    && let Ok(mut guard) = seen_tokens_srv.lock()
                {
                    guard.push(tok.to_owned());
                }
                let welcome = welcome_frame(1);
                let _ = w.write_all(format!("{welcome}\n").as_bytes()).await;
                let _ = w.flush().await;
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
        });

        let (ev_tx, mut ev_rx) = mpsc::unbounded_channel::<DownstreamEvent>();
        let sink = Arc::new(move |ev: DownstreamEvent| {
            let _ = ev_tx.send(ev);
        });
        let handle = spawn_session(
            SessionConfig {
                paths: temp.paths.clone(),
                client_version: "0.0.0".to_owned(),
                backoff: fast_backoff(),
            },
            sink,
        );

        let first_state = tokio::time::timeout(Duration::from_secs(2), ev_rx.recv()).await?;
        assert_eq!(
            first_state,
            Some(DownstreamEvent::State {
                state: "connected".to_owned(),
                reason: None,
                cause: None,
            })
        );

        let first_frame = tokio::time::timeout(Duration::from_secs(2), ev_rx.recv()).await?;
        assert!(matches!(
            first_frame,
            Some(DownstreamEvent::Frame {
                frame: CoreFrame::Welcome {
                    protocol_version: ProtocolVersion { major: 1, minor: 0 },
                    ..
                }
            })
        ));

        handle
            .send_raw(&json!({
                "type": "subscribe",
                "subscriptionId": "sub_01J00000000000000000000001",
                "topics": ["tasks"]
            }))
            .await
            .map_err(|e| format!("send_raw failed: {}", e.message))?;

        let mut saw_snapshot = false;
        let mut saw_changed = false;
        let mut saw_reconnecting = false;
        let mut saw_second_connected = false;
        let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
        while tokio::time::Instant::now() < deadline && !saw_second_connected {
            let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
            if let Ok(Some(ev)) = tokio::time::timeout(remaining, ev_rx.recv()).await {
                match ev {
                    DownstreamEvent::Frame {
                        frame: CoreFrame::Snapshot { .. },
                    } => saw_snapshot = true,
                    DownstreamEvent::Frame {
                        frame: CoreFrame::Changed { .. },
                    } => saw_changed = true,
                    DownstreamEvent::State { ref state, .. } if state == "reconnecting" => {
                        saw_reconnecting = true;
                    }
                    DownstreamEvent::State { ref state, .. }
                        if state == "connected" && saw_reconnecting =>
                    {
                        saw_second_connected = true;
                    }
                    _ => {}
                }
            }
        }

        handle.close();
        let _ = tokio::time::timeout(Duration::from_secs(2), server).await;

        assert!(saw_snapshot);
        assert!(saw_changed);
        assert!(saw_reconnecting);
        assert!(saw_second_connected);
        let tokens = seen_tokens.lock().map_err(|_| "mutex poisoned")?.clone();
        assert_eq!(
            tokens,
            vec![
                "tok-initial-secret".to_owned(),
                "tok-rotated-secret".to_owned()
            ]
        );
        Ok(())
    })
}

#[test]
fn major_version_mismatch_disconnects_without_retry() -> Result<(), Box<dyn std::error::Error>> {
    run_async(async {
        let temp = TempControlDir::create("tok-version-test")?;
        let listener = UnixListener::bind(&temp.paths.socket_path)?;
        let accepts = Arc::new(AtomicU64::new(0));
        let accepts_srv = Arc::clone(&accepts);

        tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                accepts_srv.fetch_add(1, Ordering::Relaxed);
                let (r, mut w) = stream.into_split();
                let mut reader = BufReader::new(r);
                let mut hello_line = String::new();
                let _ = reader.read_line(&mut hello_line).await;
                let welcome = welcome_frame(2);
                let _ = w.write_all(format!("{welcome}\n").as_bytes()).await;
                let _ = w.flush().await;
            }
        });

        let (ev_tx, mut ev_rx) = mpsc::unbounded_channel::<DownstreamEvent>();
        let sink = Arc::new(move |ev: DownstreamEvent| {
            let _ = ev_tx.send(ev);
        });
        let handle = spawn_session(
            SessionConfig {
                paths: temp.paths.clone(),
                client_version: "0.0.0".to_owned(),
                backoff: fast_backoff(),
            },
            sink,
        );

        let ev = tokio::time::timeout(Duration::from_secs(2), ev_rx.recv()).await?;
        assert_eq!(
            ev,
            Some(DownstreamEvent::State {
                state: "disconnected".to_owned(),
                reason: Some("version_mismatch".to_owned()),
                cause: Some("protocol_mismatch".to_owned()),
            })
        );
        tokio::time::sleep(Duration::from_millis(80)).await;
        handle.close();
        assert_eq!(accepts.load(Ordering::Relaxed), 1);
        Ok(())
    })
}

#[test]
fn close_cancels_stalled_welcome_immediately() -> Result<(), Box<dyn std::error::Error>> {
    run_async(async {
        let temp = TempControlDir::create("tok-stall-close")?;
        let listener = UnixListener::bind(&temp.paths.socket_path)?;
        let (hello_tx, mut hello_rx) = mpsc::unbounded_channel::<()>();
        let (eof_tx, mut eof_rx) = mpsc::unbounded_channel::<()>();

        tokio::spawn(async move {
            if let Ok((stream, _)) = listener.accept().await {
                let (r, _w) = stream.into_split();
                let mut reader = BufReader::new(r);
                let mut hello_line = String::new();
                if reader.read_line(&mut hello_line).await.is_ok() {
                    let _ = hello_tx.send(());
                }
                // Deliberately never send welcome; wait for client to drop socket on close.
                let mut next = String::new();
                if let Ok(0) = reader.read_line(&mut next).await {
                    let _ = eof_tx.send(());
                }
            }
        });

        let (ev_tx, _ev_rx) = mpsc::unbounded_channel::<DownstreamEvent>();
        let sink = Arc::new(move |ev: DownstreamEvent| {
            let _ = ev_tx.send(ev);
        });
        let handle = spawn_session(
            SessionConfig {
                paths: temp.paths.clone(),
                client_version: "0.0.0".to_owned(),
                backoff: fast_backoff(),
            },
            sink,
        );

        tokio::time::timeout(Duration::from_secs(2), hello_rx.recv()).await?;
        handle.close();
        let eof = tokio::time::timeout(Duration::from_millis(400), eof_rx.recv()).await;
        assert!(
            eof.is_ok(),
            "expected channel_close to cancel stalled welcome wait and close socket"
        );
        Ok(())
    })
}

#[test]
fn stalled_welcome_times_out_and_retries() -> Result<(), Box<dyn std::error::Error>> {
    run_async(async {
        let temp = TempControlDir::create("tok-stall-timeout")?;
        let listener = UnixListener::bind(&temp.paths.socket_path)?;
        let accepts = Arc::new(AtomicU64::new(0));
        let accepts_srv = Arc::clone(&accepts);

        tokio::spawn(async move {
            // Connection 1: accept and read hello, then stall forever without sending welcome.
            let _held_conn = if let Ok((stream, _)) = listener.accept().await {
                accepts_srv.fetch_add(1, Ordering::Relaxed);
                let (r, w) = stream.into_split();
                let mut reader = BufReader::new(r);
                let mut hello_line = String::new();
                let _ = reader.read_line(&mut hello_line).await;
                Some((reader, w))
            } else {
                None
            };
            // Connection 2: respond normally with welcome.
            if let Ok((stream, _)) = listener.accept().await {
                accepts_srv.fetch_add(1, Ordering::Relaxed);
                let (r, mut w) = stream.into_split();
                let mut reader = BufReader::new(r);
                let mut hello_line = String::new();
                let _ = reader.read_line(&mut hello_line).await;
                let welcome = welcome_frame(1);
                let _ = w.write_all(format!("{welcome}\n").as_bytes()).await;
                let _ = w.flush().await;
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
        });

        let (ev_tx, mut ev_rx) = mpsc::unbounded_channel::<DownstreamEvent>();
        let handle = spawn_session(
            SessionConfig {
                paths: temp.paths.clone(),
                client_version: "0.0.0".to_owned(),
                backoff: BackoffConfig {
                    initial_ms: 15,
                    factor: 2,
                    cap_ms: 30,
                    failures_until_disconnected: 3,
                    welcome_timeout_ms: 80,
                },
            },
            Arc::new(move |ev| {
                let _ = ev_tx.send(ev);
            }),
        );

        let mut saw_timeout = false;
        let mut saw_connected = false;
        let deadline = tokio::time::Instant::now() + Duration::from_secs(2);
        while tokio::time::Instant::now() < deadline && !(saw_timeout && saw_connected) {
            if let Ok(Some(ev)) =
                tokio::time::timeout(Duration::from_millis(300), ev_rx.recv()).await
            {
                match ev {
                    DownstreamEvent::State { cause, .. }
                        if cause.as_deref() == Some("welcome_timeout") =>
                    {
                        saw_timeout = true;
                    }
                    DownstreamEvent::State { state, .. } if state == "connected" => {
                        saw_connected = true;
                    }
                    _ => {}
                }
            }
        }
        handle.close();
        assert!(saw_timeout, "expected welcome_timeout retry state");
        assert!(
            saw_connected,
            "expected reconnect to succeed on 2nd attempt"
        );
        assert_eq!(accepts.load(Ordering::Relaxed), 2);
        Ok(())
    })
}
