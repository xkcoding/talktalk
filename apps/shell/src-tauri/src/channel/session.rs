//! Owner-channel host state machine: connect, hello/welcome, backoff reconnect, token re-read.

use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;
use tokio::io::BufReader;
use tokio::net::UnixStream;
use tokio::sync::{Mutex, mpsc, watch};

use super::frames::{
    BridgeError, ClientFrame, ClientInfo, CoreFrame, DownstreamEvent, ProtocolVersion,
};
use super::io::{read_capped_line, write_line};
use super::paths::ControlPaths;
use super::validate::{validate_inbound_frame, validate_outbound_frame};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BackoffConfig {
    pub initial_ms: u64,
    pub factor: u32,
    pub cap_ms: u64,
    pub failures_until_disconnected: u32,
    pub welcome_timeout_ms: u64,
}

impl Default for BackoffConfig {
    fn default() -> Self {
        Self {
            initial_ms: 250,
            factor: 2,
            cap_ms: 5_000,
            failures_until_disconnected: 3,
            welcome_timeout_ms: 5_000,
        }
    }
}

pub fn backoff_delay_ms(config: BackoffConfig, attempt: u32) -> u64 {
    let mult = u64::from(config.factor).saturating_pow(attempt.min(16));
    config.initial_ms.saturating_mul(mult).min(config.cap_ms)
}

pub type EventSink = Arc<dyn Fn(DownstreamEvent) + Send + Sync>;

#[derive(Debug, Clone)]
pub struct SessionHandle {
    outbound_tx: mpsc::Sender<String>,
    close_tx: watch::Sender<bool>,
}

impl SessionHandle {
    pub async fn send_raw(&self, raw: &Value) -> Result<(), BridgeError> {
        let (_frame, line) = validate_outbound_frame(raw)?;
        self.outbound_tx
            .send(line)
            .await
            .map_err(|_| BridgeError::new("unavailable", "owner channel is closed", true))
    }

    pub fn close(&self) {
        let _ = self.close_tx.send(true);
    }
}

#[derive(Debug, Clone)]
pub struct SessionConfig {
    pub paths: ControlPaths,
    pub client_version: String,
    pub backoff: BackoffConfig,
}

pub fn spawn_session(config: SessionConfig, sink: EventSink) -> SessionHandle {
    let (outbound_tx, outbound_rx) = mpsc::channel::<String>(128);
    let (close_tx, close_rx) = watch::channel(false);
    tokio::spawn(run_loop(
        config,
        Arc::new(Mutex::new(outbound_rx)),
        close_rx,
        sink,
    ));
    SessionHandle {
        outbound_tx,
        close_tx,
    }
}

enum AttemptOutcome {
    Stop,
    DisconnectedPermanent {
        reason: Option<String>,
        cause: Option<String>,
    },
    Retry {
        was_open: bool,
        no_listener: bool,
        cause: Option<String>,
    },
}

type StateTuple = (String, Option<String>, Option<String>);

fn emit_state(
    sink: &EventSink,
    last: &mut Option<StateTuple>,
    state: &str,
    reason: Option<String>,
    cause: Option<String>,
) {
    let next = (state.to_owned(), reason.clone(), cause.clone());
    if last.as_ref() == Some(&next) {
        return;
    }
    *last = Some(next);
    sink(DownstreamEvent::State {
        state: state.to_owned(),
        reason,
        cause,
    });
}

async fn sleep_or_close(delay: Duration, close_rx: &mut watch::Receiver<bool>) -> bool {
    if *close_rx.borrow() {
        return true;
    }
    let _ = tokio::time::timeout(delay, close_rx.changed()).await;
    *close_rx.borrow()
}

async fn run_loop(
    config: SessionConfig,
    outbound_rx: Arc<Mutex<mpsc::Receiver<String>>>,
    mut close_rx: watch::Receiver<bool>,
    sink: EventSink,
) {
    let mut last_state = None;
    let mut failures: u32 = 0;
    loop {
        if *close_rx.borrow() {
            return;
        }
        match run_single_attempt(&config, &outbound_rx, &close_rx, &sink, &mut last_state).await {
            AttemptOutcome::Stop => return,
            AttemptOutcome::DisconnectedPermanent { reason, cause } => {
                emit_state(&sink, &mut last_state, "disconnected", reason, cause);
                return;
            }
            AttemptOutcome::Retry {
                was_open,
                no_listener,
                cause,
            } => {
                let delay_ms = if was_open {
                    failures = 0;
                    emit_state(&sink, &mut last_state, "reconnecting", None, cause);
                    backoff_delay_ms(config.backoff, 0)
                } else {
                    failures = failures.saturating_add(1);
                    if no_listener || failures >= config.backoff.failures_until_disconnected {
                        emit_state(&sink, &mut last_state, "disconnected", None, cause);
                        config.backoff.cap_ms
                    } else {
                        emit_state(&sink, &mut last_state, "reconnecting", None, cause);
                        backoff_delay_ms(config.backoff, failures)
                    }
                };
                if sleep_or_close(Duration::from_millis(delay_ms), &mut close_rx).await {
                    return;
                }
            }
        }
    }
}

fn retry(was_open: bool, no_listener: bool, cause: &str) -> AttemptOutcome {
    AttemptOutcome::Retry {
        was_open,
        no_listener,
        cause: Some(cause.to_owned()),
    }
}

fn version_mismatch() -> AttemptOutcome {
    AttemptOutcome::DisconnectedPermanent {
        reason: Some("version_mismatch".to_owned()),
        cause: Some("protocol_mismatch".to_owned()),
    }
}

enum WelcomeRead {
    Line(BufReader<tokio::net::unix::OwnedReadHalf>, String),
    Closed,
    Timeout,
    Stop,
}

async fn read_welcome_or_cancel(
    mut reader: BufReader<tokio::net::unix::OwnedReadHalf>,
    close_rx: &watch::Receiver<bool>,
    timeout: Duration,
) -> WelcomeRead {
    if *close_rx.borrow() {
        return WelcomeRead::Stop;
    }
    let (done_tx, mut done_rx) = mpsc::channel::<WelcomeRead>(2);

    let tx_close = done_tx.clone();
    let mut close_watch = close_rx.clone();
    let close_task = tokio::spawn(async move {
        if (*close_watch.borrow() || close_watch.changed().await.is_ok()) && *close_watch.borrow() {
            let _ = tx_close.send(WelcomeRead::Stop).await;
        }
    });

    let read_task = tokio::spawn(async move {
        let mut line_buf = Vec::new();
        let res = match read_capped_line(&mut reader, &mut line_buf).await {
            Ok(Some(line)) => WelcomeRead::Line(reader, line),
            _ => WelcomeRead::Closed,
        };
        let _ = done_tx.send(res).await;
    });

    let result = match tokio::time::timeout(timeout, done_rx.recv()).await {
        Ok(Some(outcome)) => outcome,
        Ok(None) => WelcomeRead::Closed,
        Err(_) => WelcomeRead::Timeout,
    };
    close_task.abort();
    read_task.abort();
    let _ = read_task.await;
    result
}

async fn run_single_attempt(
    config: &SessionConfig,
    outbound_rx: &Arc<Mutex<mpsc::Receiver<String>>>,
    close_rx: &watch::Receiver<bool>,
    sink: &EventSink,
    last_state: &mut Option<StateTuple>,
) -> AttemptOutcome {
    if *close_rx.borrow() {
        return AttemptOutcome::Stop;
    }
    let token = match config.paths.read_token_for_connect() {
        Ok(tok) => tok,
        Err(err) if err.code == "socket_path_too_long" => {
            return AttemptOutcome::DisconnectedPermanent {
                reason: None,
                cause: Some(err.code),
            };
        }
        Err(err) => return retry(false, true, &err.code),
    };
    let handshake_timeout = Duration::from_millis(config.backoff.welcome_timeout_ms.max(1));
    let stream = match tokio::time::timeout(
        handshake_timeout,
        UnixStream::connect(&config.paths.socket_path),
    )
    .await
    {
        Ok(Ok(s)) => s,
        Ok(Err(err)) => {
            let no_listener = matches!(
                err.kind(),
                std::io::ErrorKind::NotFound | std::io::ErrorKind::ConnectionRefused
            );
            return retry(
                false,
                no_listener,
                if no_listener {
                    "no_listener"
                } else {
                    "connect_error"
                },
            );
        }
        Err(_) => return retry(false, false, "connect_timeout"),
    };
    let (read_half, mut write_half) = stream.into_split();
    let hello = ClientFrame::Hello {
        client: ClientInfo {
            kind: "shell".to_owned(),
            version: config.client_version.clone(),
        },
        mode: "full".to_owned(),
        protocol_version: ProtocolVersion::CURRENT,
        token: Some(token),
    };
    let Ok(hello_line) = serde_json::to_string(&hello) else {
        return retry(false, false, "internal");
    };
    if !matches!(
        tokio::time::timeout(handshake_timeout, write_line(&mut write_half, &hello_line)).await,
        Ok(Ok(()))
    ) {
        return retry(false, false, "write_error");
    }

    let (reader, line) = match read_welcome_or_cancel(
        BufReader::new(read_half),
        close_rx,
        handshake_timeout,
    )
    .await
    {
        WelcomeRead::Line(reader, line) => (reader, line),
        WelcomeRead::Stop => return AttemptOutcome::Stop,
        WelcomeRead::Timeout => return retry(false, false, "welcome_timeout"),
        WelcomeRead::Closed => return retry(false, false, "handshake_closed"),
    };

    let welcome = match validate_inbound_frame(&line) {
        Ok(CoreFrame::Welcome {
            core_version,
            protocol_version,
            boot_id,
            server_time,
        }) => {
            if !protocol_version.is_compatible() {
                return version_mismatch();
            }
            CoreFrame::Welcome {
                core_version,
                protocol_version,
                boot_id,
                server_time,
            }
        }
        Ok(CoreFrame::Error { error, .. }) if error.code == "protocol_mismatch" => {
            return version_mismatch();
        }
        _ => return retry(false, false, "handshake_failed"),
    };

    emit_state(sink, last_state, "connected", None, None);
    sink(DownstreamEvent::Frame { frame: welcome });
    pump_open_connection(reader, write_half, outbound_rx, close_rx, sink).await
}

async fn pump_open_connection(
    mut reader: BufReader<tokio::net::unix::OwnedReadHalf>,
    mut write_half: tokio::net::unix::OwnedWriteHalf,
    outbound_rx: &Arc<Mutex<mpsc::Receiver<String>>>,
    close_rx: &watch::Receiver<bool>,
    sink: &EventSink,
) -> AttemptOutcome {
    let (done_tx, mut done_rx) = mpsc::channel::<AttemptOutcome>(3);

    let done_close = done_tx.clone();
    let mut close_watch = close_rx.clone();
    let close_task = tokio::spawn(async move {
        if (*close_watch.borrow() || close_watch.changed().await.is_ok()) && *close_watch.borrow() {
            let _ = done_close.send(AttemptOutcome::Stop).await;
        }
    });

    let done_write = done_tx.clone();
    let rx_shared = Arc::clone(outbound_rx);
    let write_task = tokio::spawn(async move {
        let mut rx = rx_shared.lock().await;
        while let Some(line) = rx.recv().await {
            if write_line(&mut write_half, &line).await.is_err() {
                let _ = done_write.send(retry(true, false, "write_error")).await;
                return;
            }
        }
        let _ = done_write.send(AttemptOutcome::Stop).await;
    });

    let done_read = done_tx;
    let sink_read = Arc::clone(sink);
    let read_task = tokio::spawn(async move {
        let mut line_buf = Vec::new();
        loop {
            match read_capped_line(&mut reader, &mut line_buf).await {
                Ok(Some(line)) => match validate_inbound_frame(&line) {
                    Ok(CoreFrame::Error {
                        error,
                        fatal,
                        error_ref,
                    }) => {
                        if error.code == "protocol_mismatch" {
                            let _ = done_read.send(version_mismatch()).await;
                            return;
                        }
                        sink_read(DownstreamEvent::Frame {
                            frame: CoreFrame::Error {
                                error,
                                fatal,
                                error_ref,
                            },
                        });
                        if fatal {
                            let _ = done_read.send(retry(true, false, "fatal_error")).await;
                            return;
                        }
                    }
                    Ok(frame) => sink_read(DownstreamEvent::Frame { frame }),
                    Err(err) if err.code == "unknown_message_type" => {}
                    Err(err) => {
                        let _ = done_read.send(retry(true, false, &err.code)).await;
                        return;
                    }
                },
                _ => {
                    let _ = done_read.send(retry(true, false, "closed")).await;
                    return;
                }
            }
        }
    });

    let outcome = done_rx.recv().await.unwrap_or(AttemptOutcome::Stop);
    close_task.abort();
    write_task.abort();
    read_task.abort();
    let _ = write_task.await;
    outcome
}
