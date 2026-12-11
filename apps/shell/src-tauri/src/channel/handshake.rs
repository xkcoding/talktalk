//! Bounded, cancellable welcome read for the owner-channel handshake.

use std::time::Duration;

use tokio::io::BufReader;
use tokio::net::unix::OwnedReadHalf;
use tokio::sync::{mpsc, watch};

use super::io::read_capped_line;

pub enum WelcomeRead {
    Line(BufReader<OwnedReadHalf>, String),
    Closed,
    Timeout,
    Stop,
}

pub async fn read_welcome_or_cancel(
    mut reader: BufReader<OwnedReadHalf>,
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
