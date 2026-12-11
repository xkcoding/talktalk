use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::UnixListener;
use tokio::sync::mpsc;

use super::frames::DownstreamEvent;
use super::paths::ControlPaths;
use super::session::{BackoffConfig, SessionConfig, spawn_session};

static NEXT_HANDSHAKE_DIR_ID: AtomicU64 = AtomicU64::new(1);

struct TempDir {
    paths: ControlPaths,
}

impl TempDir {
    fn create(token: &str) -> Result<Self, Box<dyn std::error::Error>> {
        let id = NEXT_HANDSHAKE_DIR_ID.fetch_add(1, Ordering::Relaxed);
        let dir = PathBuf::from(format!("/tmp/tt-hs-{}-{id}", std::process::id()));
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

fn welcome_frame(major: u32) -> Value {
    json!({
        "type": "welcome",
        "coreVersion": "0.1.0",
        "protocolVersion": { "major": major, "minor": 0 },
        "bootId": "boot_01J00000000000000000000001",
        "serverTime": "2026-12-10T12:00:00.000Z"
    })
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
fn close_cancels_stalled_welcome_immediately() -> Result<(), Box<dyn std::error::Error>> {
    run_async(async {
        let temp = TempDir::create("tok-stall-close")?;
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
                let mut next = String::new();
                if let Ok(0) = reader.read_line(&mut next).await {
                    let _ = eof_tx.send(());
                }
            }
        });

        let (ev_tx, _ev_rx) = mpsc::unbounded_channel::<DownstreamEvent>();
        let handle = spawn_session(
            SessionConfig {
                paths: temp.paths.clone(),
                client_version: "0.0.0".to_owned(),
                backoff: BackoffConfig {
                    initial_ms: 15,
                    factor: 2,
                    cap_ms: 40,
                    failures_until_disconnected: 2,
                    welcome_timeout_ms: 2_000,
                },
            },
            Arc::new(move |ev| {
                let _ = ev_tx.send(ev);
            }),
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
        let temp = TempDir::create("tok-stall-timeout")?;
        let listener = UnixListener::bind(&temp.paths.socket_path)?;
        let accepts = Arc::new(AtomicU64::new(0));
        let accepts_srv = Arc::clone(&accepts);

        tokio::spawn(async move {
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
