use super::install::{bootout, owned};
use super::port::{Action, LaunchctlPort, Print, Result};
use serde::{Deserialize, Serialize};
use std::{path::Path, process::Command};

mod staged;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub installed: bool,
    pub loaded: bool,
    pub plist_in_sync: bool,
    #[serde(flatten)]
    pub process: Print,
}
pub fn status(port: &impl LaunchctlPort) -> Result<Status> {
    owned(port)?;
    read_status(port)
}

fn read_status(port: &impl LaunchctlPort) -> Result<Status> {
    let bytes = port.installed()?;
    let state = port.print()?;
    Ok(Status {
        installed: bytes.is_some(),
        loaded: state.is_some(),
        plist_in_sync: bytes == Some(port.job().render()?),
        process: state.unwrap_or_default(),
    })
}

pub fn start(port: &mut impl LaunchctlPort) -> Result<()> {
    let s = status(port)?;
    if !s.plist_in_sync || s.loaded && s.process.program_path.as_ref() != Some(&port.job().program)
    {
        return Err("repair_required".into());
    }
    if !s.loaded {
        return port.act(Action::Bootstrap);
    }
    if s.process.running {
        return Ok(());
    }
    port.act(Action::Kickstart)
}

fn graceful(port: &mut impl LaunchctlPort) -> Result<bool> {
    use std::time::Duration;
    let deadline = port.now() + Duration::from_secs(u64::from(super::plist::EXIT_TIMEOUT_SECS - 2));
    port.act(Action::Terminate)?;
    // Leave launchd two seconds beyond our wait. The core drains for
    // eight seconds and still needs time to close SQLite and the socket.
    let tick = Duration::from_millis(u64::from(super::port::TICK_MS));
    while port.now() < deadline {
        port.wait(tick.min(deadline.saturating_duration_since(port.now())));
        if port.now() >= deadline {
            break;
        }
        let p = match port.print_until(deadline) {
            Err(error) if error.code == "print_timeout" => return Ok(false),
            result => result?.ok_or("job_unloaded")?,
        };
        if !p.running && p.pid.is_none() {
            return if p.last_exit_status == Some(0) {
                Ok(true)
            } else {
                Err("unclean_exit".into())
            };
        }
    }
    Ok(false)
}
pub fn stop(port: &mut impl LaunchctlPort) -> Result<()> {
    owned(port)?;
    let Some(state) = port.print()? else {
        return Ok(());
    };
    // A loaded job without a PID can still be in launchd's crash throttle.
    // Bootout cancels the scheduled spawn without changing the login plist.
    if !state.running {
        return bootout(port);
    }
    if !graceful(port)? {
        return Err("stop_timeout".into());
    }
    Ok(())
}

#[derive(Debug, Serialize)]
pub struct Updated {
    pub forced: bool,
}

/// A staged sibling belongs to an explicit owner update. An automatic
/// restart uses only the binary already installed inside the new bundle.
pub fn update(port: &mut impl LaunchctlPort, staged: bool) -> Result<Updated> {
    owned(port)?;
    let _guard = port.mutation_guard()?;
    update_owned(port, staged, staged::verify)
}

fn update_owned(
    port: &mut impl LaunchctlPort,
    staged: bool,
    verify: fn(&Path, &Path) -> Result<()>,
) -> Result<Updated> {
    let state = read_status(port)?;
    let program = &port.job().program;
    if !state.plist_in_sync || state.process.program_path.as_ref() != Some(program) {
        return Err("repair_required".into());
    }
    if staged {
        return staged::promote(port, state.process.running, verify);
    }
    restart(port, state.process.running)
}

fn restart(port: &mut impl LaunchctlPort, running: bool) -> Result<Updated> {
    let forced = running && !graceful(port)?;
    port.act(if forced {
        Action::Force
    } else {
        Action::Kickstart
    })?;
    Ok(Updated { forced })
}

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Removal {
    Confirm {
        lanes: Vec<String>,
    },
    Incomplete {
        stopped: Vec<String>,
        incomplete: Vec<Survivors>,
    },
    Removed {
        stopped: Vec<String>,
        note: &'static str,
    },
}
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Survivors {
    lane_id: String,
    survivors: Vec<u32>,
}

#[derive(Deserialize)]
struct Report {
    stopped: Vec<String>,
    incomplete: Vec<Survivors>,
}

fn lanes(program: &Path, root: &Path, op: &str) -> Result<std::process::Output> {
    let child = Command::new(program)
        .args(["lanes", op])
        .env_clear()
        .env("TALKTALK_CONTROL_DIR", root)
        .output()?;
    Ok(child)
}
fn list(program: &Path, root: &Path) -> Result<Vec<String>> {
    let output = lanes(program, root, "list")?;
    if !output.status.success() {
        return Err("lane_list_failed".into());
    }
    serde_json::from_slice(&output.stdout).map_err(|_| "lane_list_failed".into())
}
const NOTE: &str = "macOS 会保留后台项目记录。";

pub fn uninstall(
    port: &mut impl LaunchctlPort,
    root: &Path,
    confirmed: Option<&[String]>,
) -> Result<Removal> {
    owned(port)?;
    let _guard = port.mutation_guard()?;
    let installed = port.installed()?.is_some();
    let loaded = port.print()?.is_some();
    let program = port.job().program.clone();
    if !installed && !loaded {
        return Ok(Removal::Removed {
            stopped: vec![],
            note: NOTE,
        });
    }
    let running = list(&program, root)?;
    if !running.is_empty() && confirmed != Some(&running) {
        return Ok(Removal::Confirm { lanes: running });
    }
    // Consent covers exactly the currently live set. Finish every prompt
    // before the first mutation, including a change since the first read.
    let remaining = list(&program, root)?;
    if !remaining.is_empty() && remaining != running {
        return Ok(Removal::Confirm { lanes: remaining });
    }
    if loaded {
        bootout(port)?;
    }
    if list(&program, root)?
        .iter()
        .any(|lane| !remaining.contains(lane))
    {
        return Err("lane_set_changed".into());
    }
    // C7 deliberately exits 1 with a structured report when survivors remain.
    let output = lanes(&program, root, "stop-all")?;
    let report: Report =
        serde_json::from_slice(&output.stdout).map_err(|_| "lane_cleanup_failed")?;
    if !report.incomplete.is_empty() {
        return Ok(Removal::Incomplete {
            stopped: report.stopped,
            incomplete: report.incomplete,
        });
    }
    if !output.status.success() || !list(&program, root)?.is_empty() {
        return Err("lane_cleanup_failed".into());
    }
    if installed {
        port.remove()?;
    }
    Ok(Removal::Removed {
        stopped: report.stopped,
        note: NOTE,
    })
}

#[cfg(test)]
mod tests;

#[test]
fn close_margin_between_drain_wait_and_launchd_timeout() -> Result<()> {
    let mut p = super::port::fake::Fake::new();
    super::install::install_or_repair(&mut p)?;
    p.stuck = true;
    assert!(update(&mut p, false)?.forced);
    let waited_ms = p.elapsed_ms.get();
    p.elapsed_ms.set(0);
    p.print_ms = 50;
    assert!(update(&mut p, false)?.forced);
    let elapsed = p.elapsed_ms.get() - p.print_ms; // exclude status before SIGTERM
    assert!(
        elapsed <= 13_000 && elapsed > 10_000,
        "polling took {elapsed}ms"
    );
    assert!(waited_ms > 8000 + 2000, "insufficient wait: {waited_ms}ms");
    let xml = String::from_utf8(p.job.render()?).map_err(|_| "invalid_xml")?;
    let timeout: u32 = xml
        .split("<key>ExitTimeOut</key><integer>")
        .nth(1)
        .and_then(|s| s.split('<').next())
        .and_then(|s| s.parse().ok())
        .ok_or("missing_timeout")?;
    assert!(waited_ms < timeout * 1000);
    Ok(())
}
