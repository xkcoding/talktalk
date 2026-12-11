//! Bounded newline-delimited frame I/O over the owner Unix socket.

use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::unix::{OwnedReadHalf, OwnedWriteHalf};

use super::frames::{BridgeError, MAX_OWNER_FRAME_BYTES};

pub async fn write_line(writer: &mut OwnedWriteHalf, line: &str) -> std::io::Result<()> {
    writer.write_all(line.as_bytes()).await?;
    writer.write_all(b"\n").await?;
    writer.flush().await
}

pub async fn read_capped_line(
    reader: &mut BufReader<OwnedReadHalf>,
    buf: &mut Vec<u8>,
) -> Result<Option<String>, BridgeError> {
    buf.clear();
    loop {
        let avail = reader
            .fill_buf()
            .await
            .map_err(|_| BridgeError::new("unavailable", "socket read failed", true))?;
        if avail.is_empty() {
            return if buf.is_empty() {
                Ok(None)
            } else {
                Err(BridgeError::new(
                    "malformed_frame",
                    "unexpected EOF inside frame",
                    false,
                ))
            };
        }
        let nl = avail.iter().position(|b| *b == b'\n');
        let take = nl.unwrap_or(avail.len());
        if buf.len().saturating_add(take) > MAX_OWNER_FRAME_BYTES {
            reader.consume(if nl.is_some() { take + 1 } else { take });
            return Err(BridgeError::new(
                "frame_too_large",
                "inbound frame exceeds limit",
                false,
            ));
        }
        buf.extend_from_slice(&avail[..take]);
        reader.consume(if nl.is_some() { take + 1 } else { take });
        if nl.is_some() {
            return String::from_utf8(buf.clone())
                .map(Some)
                .map_err(|_| BridgeError::new("malformed_frame", "invalid UTF-8 frame", false));
        }
    }
}
