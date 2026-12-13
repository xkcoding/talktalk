use super::{Print, Result, parse_print};
use std::{
    io::Read,
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

// Drain stdout concurrently so a large service description cannot fill
// the pipe and stall the wait. Only the allowlisted fields leave this port.
pub(super) fn read(target: &str, deadline: Instant) -> Result<Option<Print>> {
    let mut child = Command::new("/bin/launchctl")
        .args(["print", target])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let mut stdout = child.stdout.take().ok_or("print_failed")?;
    let reader = thread::spawn(move || {
        let mut buf = Vec::new();
        stdout.read_to_end(&mut buf)?;
        Ok::<_, std::io::Error>(buf)
    });
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            let _ = child.kill();
            let _ = child.wait();
            return Err("print_timeout".into());
        }
        thread::sleep(left.min(Duration::from_millis(5)));
    };
    let bytes = reader.join().map_err(|_| "print_failed")??;
    if status.code() == Some(113) {
        return Ok(None);
    }
    if !status.success() {
        return Err("print_failed".into());
    }
    parse_print(&String::from_utf8_lossy(&bytes), target).map(Some)
}
