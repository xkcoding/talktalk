use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use tokio::sync::mpsc;

use super::frames::DownstreamEvent;
use super::paths::{ControlPaths, validate_unix_socket_path};
use super::session::{BackoffConfig, SessionConfig, spawn_session};

static NEXT_PATHS_ID: AtomicU64 = AtomicU64::new(1);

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
fn socket_path_length_boundary_103_ok_104_rejected() {
    let ok_path = PathBuf::from(format!("/tmp/{}", "a".repeat(103 - 5)));
    assert_eq!(ok_path.as_os_str().as_encoded_bytes().len(), 103);
    assert!(validate_unix_socket_path(&ok_path).is_ok());

    let bad_path = PathBuf::from(format!("/tmp/{}", "a".repeat(104 - 5)));
    assert_eq!(bad_path.as_os_str().as_encoded_bytes().len(), 104);
    let err = validate_unix_socket_path(&bad_path).err();
    assert_eq!(err.map(|e| e.code), Some("socket_path_too_long".to_owned()));
}

#[test]
fn session_reports_socket_path_too_long_once_without_creating_files()
-> Result<(), Box<dyn std::error::Error>> {
    run_async(async {
        let id = NEXT_PATHS_ID.fetch_add(1, Ordering::Relaxed);
        // Construct a control dir whose `<dir>/run/core.sock` is exactly 104 bytes.
        let prefix = format!("/tmp/tt-long-{}-{id}-", std::process::id());
        let suffix = "/run/core.sock";
        let pad_len = 104usize.saturating_sub(prefix.len() + suffix.len());
        let control_dir = PathBuf::from(format!("{prefix}{}", "x".repeat(pad_len)));
        let paths = ControlPaths::from_control_dir(control_dir.clone());
        assert_eq!(paths.socket_path.as_os_str().as_encoded_bytes().len(), 104);
        assert!(!control_dir.exists());

        let (ev_tx, mut ev_rx) = mpsc::unbounded_channel::<DownstreamEvent>();
        let handle = spawn_session(
            SessionConfig {
                paths,
                client_version: "0.0.0".to_owned(),
                backoff: BackoffConfig {
                    initial_ms: 10,
                    factor: 2,
                    cap_ms: 20,
                    failures_until_disconnected: 1,
                    ..BackoffConfig::default()
                },
            },
            Arc::new(move |ev| {
                let _ = ev_tx.send(ev);
            }),
        );

        let first = tokio::time::timeout(Duration::from_secs(2), ev_rx.recv()).await?;
        assert_eq!(
            first,
            Some(DownstreamEvent::State {
                state: "disconnected".to_owned(),
                reason: None,
                cause: Some("socket_path_too_long".to_owned()),
            })
        );
        // Session loop exits immediately after reporting once (channel closes with None).
        let second = tokio::time::timeout(Duration::from_millis(60), ev_rx.recv()).await;
        assert_eq!(second, Ok(None));
        handle.close();

        assert!(!control_dir.exists());
        Ok(())
    })
}

#[test]
fn missing_control_directory_reports_core_not_installed_and_creates_nothing()
-> Result<(), Box<dyn std::error::Error>> {
    run_async(async {
        let id = NEXT_PATHS_ID.fetch_add(1, Ordering::Relaxed);
        let control_dir = PathBuf::from(format!("/tmp/tt-missing-{}-{id}", std::process::id()));
        let paths = ControlPaths::from_control_dir(control_dir.clone());
        assert!(!control_dir.exists());

        let direct = paths.read_token_for_connect().err();
        assert_eq!(
            direct.map(|e| e.code),
            Some("core_not_installed".to_owned())
        );
        assert!(!control_dir.exists());

        let (ev_tx, mut ev_rx) = mpsc::unbounded_channel::<DownstreamEvent>();
        let handle = spawn_session(
            SessionConfig {
                paths: paths.clone(),
                client_version: "0.0.0".to_owned(),
                backoff: BackoffConfig {
                    initial_ms: 15,
                    factor: 2,
                    cap_ms: 30,
                    failures_until_disconnected: 1,
                    ..BackoffConfig::default()
                },
            },
            Arc::new(move |ev| {
                let _ = ev_tx.send(ev);
            }),
        );

        let first = tokio::time::timeout(Duration::from_secs(2), ev_rx.recv()).await?;
        assert_eq!(
            first,
            Some(DownstreamEvent::State {
                state: "disconnected".to_owned(),
                reason: None,
                cause: Some("core_not_installed".to_owned()),
            })
        );
        handle.close();

        assert!(!control_dir.exists());
        assert!(!paths.token_path.exists());
        assert!(!paths.socket_path.exists());
        Ok(())
    })
}
