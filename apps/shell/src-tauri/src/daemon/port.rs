mod logs;
mod polling;
use super::plist::Job;
use serde::Serialize;
use std::{
    fs,
    io::Write,
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    process::Command,
    thread,
    time::{Duration, Instant},
};

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Print {
    pub running: bool,
    pub pid: Option<u32>,
    pub runs: u64,
    pub last_exit_status: Option<i32>,
    pub program_path: Option<PathBuf>,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Error {
    pub code: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub excerpt: Option<Print>,
}
impl From<&'static str> for Error {
    fn from(code: &'static str) -> Self {
        Self {
            code,
            excerpt: None,
        }
    }
}
impl From<std::io::Error> for Error {
    fn from(_: std::io::Error) -> Self {
        "daemon_io".into()
    }
}
pub type Result<T> = std::result::Result<T, Error>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Action {
    Bootstrap,
    Bootout,
    Terminate,
    Kickstart,
    Force,
}

pub(super) const TICK_MS: u32 = 100;

pub trait LaunchctlPort {
    fn job(&self) -> &Job;
    fn print(&self) -> Result<Option<Print>>;
    fn act(&mut self, action: Action) -> Result<()>;
    fn now(&self) -> Instant;
    fn wait(&self, delay: Duration);
    fn wait_tick(&self) {
        self.wait(Duration::from_millis(u64::from(TICK_MS)));
    }
    fn print_until(&self, deadline: Instant) -> Result<Option<Print>>;
    fn installed(&self) -> Result<Option<Vec<u8>>>;
    fn mutation_guard(&self) -> Result<Option<fs::File>>;
    fn install_guard(&self) -> Result<Option<fs::File>>;
    fn prepare_logs(&self) -> Result<()> {
        Ok(())
    }
    fn replace(&mut self, bytes: &[u8]) -> Result<()>;
    fn remove(&mut self) -> Result<()>;
}

pub struct Launchctl {
    job: Job,
    domain: String,
    uid: u32,
}
impl Launchctl {
    pub fn new(job: Job) -> Result<Self> {
        let id = Command::new("/usr/bin/id").arg("-u").output()?;
        let uid = String::from_utf8_lossy(&id.stdout)
            .trim()
            .parse::<u32>()
            .map_err(|_| "invalid_uid")?;
        Ok(Self {
            job,
            uid,
            domain: format!("gui/{uid}"),
        })
    }
    fn target(&self) -> String {
        format!("{}/{}", self.domain, self.job.label)
    }
}

// The only retained data is the allowlist of top-level status fields of
// this exact service. Never return the environment, stdout or stderr.
pub fn parse_print(text: &str, target: &str) -> Result<Print> {
    let header = format!("{target} = {{");
    let mut lines = text.lines();
    if !lines.any(|line| line.trim() == header) {
        return Err("unexpected_service".into());
    }
    let mut status = Print::default();
    let mut depth = 1;
    let mut has_state = false;
    for line in lines {
        let line = line.trim();
        if line == "}" {
            depth -= 1;
            if depth == 0 && has_state {
                return Ok(status);
            }
            if depth == 0 {
                break;
            }
        } else if line.ends_with(" {") {
            depth += 1;
        } else if depth == 1
            && let Some((key, value)) = line.split_once(" = ")
        {
            match key {
                "state" => {
                    has_state = true;
                    status.running = value == "running";
                }
                "pid" => status.pid = value.parse().ok(),
                "program" if Path::new(value).is_absolute() => {
                    status.program_path = Some(value.into())
                }
                "runs" => status.runs = value.parse().map_err(|_| "invalid_runs")?,
                "last exit code" => status.last_exit_status = value.parse().ok(),
                "last terminating signal" => {
                    if let Some(n) = value
                        .split_whitespace()
                        .last()
                        .and_then(|n| n.parse::<i32>().ok())
                    {
                        status.last_exit_status = n.checked_neg();
                    }
                }
                _ => {}
            }
        }
    }
    Err("malformed_print".into())
}

pub fn atomic_write(file: &Path, bytes: &[u8]) -> Result<()> {
    let parent = file.parent().ok_or("invalid_path")?;
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(parent)?;
    let temp = file.with_added_extension(format!("{}.tmp", std::process::id()));
    let mut f = fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(0o600)
        .open(&temp)?;
    let written = f
        .write_all(bytes)
        .and_then(|()| f.sync_all())
        .and_then(|()| fs::rename(&temp, file));
    if written.is_err() {
        let _ = fs::remove_file(temp);
    }
    Ok(written?)
}

use std::os::unix::fs::DirBuilderExt;
impl LaunchctlPort for Launchctl {
    fn job(&self) -> &Job {
        &self.job
    }
    fn print(&self) -> Result<Option<Print>> {
        let target = self.target();
        polling::read(&target, self.now() + Duration::from_secs(5))
    }
    fn print_until(&self, deadline: Instant) -> Result<Option<Print>> {
        polling::read(&self.target(), deadline)
    }
    fn now(&self) -> Instant {
        Instant::now()
    }
    fn act(&mut self, action: Action) -> Result<()> {
        if matches!(
            action,
            Action::Bootstrap | Action::Kickstart | Action::Force
        ) {
            logs::prepare(&self.job.logs, self.uid)?;
        }
        let mut cmd = Command::new("/bin/launchctl");
        let target = self.target();
        match action {
            Action::Bootstrap => cmd.args(["bootstrap", &self.domain]).arg(&self.job.plist),
            Action::Bootout => cmd.args(["bootout", &target]),
            Action::Terminate => cmd.args(["kill", "SIGTERM", &target]),
            Action::Kickstart => cmd.args(["kickstart", &target]),
            Action::Force => cmd.args(["kickstart", "-k", &target]),
        };
        if !cmd.output()?.status.success() {
            return Err("launchctl_failed".into());
        }
        Ok(())
    }
    fn wait(&self, delay: Duration) {
        thread::sleep(delay);
    }
    fn mutation_guard(&self) -> Result<Option<fs::File>> {
        let parent = self.job.plist.parent().ok_or("invalid_path")?;
        fs::create_dir_all(parent)?;
        // Both labels serialize mutations on the same directory.
        let guard = fs::File::open(parent)?;
        guard.try_lock().map_err(|_| "daemon_busy")?;
        Ok(Some(guard))
    }
    fn install_guard(&self) -> Result<Option<fs::File>> {
        let guard = self.mutation_guard()?;
        let parent = self.job.plist.parent().ok_or("invalid_path")?;
        let other = match self.job.label.as_str() {
            "dev.talktalk.shell.dev.core" => "dev.talktalk.shell.core.plist",
            "dev.talktalk.shell.core" => "dev.talktalk.shell.dev.core.plist",
            _ => return Err("label_not_owned".into()),
        };
        if parent.join(other).try_exists()? {
            return Err("sibling_installed".into());
        }
        Ok(guard)
    }
    fn installed(&self) -> Result<Option<Vec<u8>>> {
        match fs::read(&self.job.plist) {
            Ok(bytes) => Ok(Some(bytes)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.into()),
        }
    }
    fn prepare_logs(&self) -> Result<()> {
        logs::prepare(&self.job.logs, self.uid)
    }
    fn replace(&mut self, bytes: &[u8]) -> Result<()> {
        logs::prepare(&self.job.logs, self.uid)?;
        atomic_write(&self.job.plist, bytes)
    }
    fn remove(&mut self) -> Result<()> {
        Ok(fs::remove_file(&self.job.plist)?)
    }
}

#[cfg(test)]
pub(crate) mod fake;

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn print_retains_only_owned_fields() -> Result<()> {
        let mut port = fake::Fake::new();
        port.act(Action::Bootstrap)?;
        let status = parse_print(
            include_str!("print.fixture"),
            "gui/501/dev.talktalk.dev.core",
        )?;
        assert_eq!(status.pid, Some(51236));
        assert_eq!(status.program_path.as_ref(), Some(&port.job.program));
        assert!(parse_print(include_str!("print.fixture"), "gui/501/dev.talktalk.dev").is_err());
        assert!(!format!("{status:?}").contains("foreign"));
        Ok(())
    }
}

#[test]
fn private_logs_are_ready_before_the_plist_and_reject_links() -> Result<()> {
    use std::os::unix::fs::{PermissionsExt, symlink};
    let home = std::env::temp_dir().join(format!("logs-{}", std::process::id()));
    let job = Job::new("dev.talktalk.shell", true, &home, &home);
    let dir = job.logs.clone();
    let file = dir.join("launchd.log");
    let mut p = Launchctl::new(job)?;
    fs::create_dir_all(&dir)?;
    fs::set_permissions(&dir, fs::Permissions::from_mode(0o755))?;
    p.replace(b"plist")?;
    assert_eq!(fs::metadata(&dir)?.permissions().mode() & 0o777, 0o700);
    assert_eq!(fs::metadata(&file)?.permissions().mode() & 0o777, 0o600);
    fs::write(&file, "keep")?;
    fs::set_permissions(&file, fs::Permissions::from_mode(0o644))?;
    p.replace(b"plist")?;
    assert_eq!(fs::metadata(&file)?.permissions().mode() & 0o777, 0o600);
    assert_eq!(fs::read(&file)?, b"keep");
    fs::remove_file(&file)?;
    symlink(&p.job.plist, &file)?;
    assert!(p.replace(b"unsafe").is_err());
    assert_eq!(fs::read(&p.job.plist)?, b"plist");
    fs::remove_dir_all(home)?;
    Ok(())
}

#[test]
fn private_logs_allow_a_symlinked_ancestor_but_reject_linked_leaves() -> Result<()> {
    use std::os::unix::fs::{PermissionsExt, symlink};
    // Exercise an explicit alias even when CI supplies a canonical TMPDIR.
    let base = std::env::temp_dir()
        .canonicalize()?
        .join(format!("log-alias-{}", std::process::id()));
    fs::create_dir(&base)?;
    let result = (|| -> Result<()> {
        let real = base.join("real");
        fs::create_dir(&real)?;
        symlink(&real, base.join("alias"))?;
        let home = base.join("alias/home");
        let p = Launchctl::new(Job::new("dev.talktalk.shell", true, &home, &home))?;
        let logs = real.join("home/Library/Logs/talktalk");
        let output = logs.join("launchd.log");
        p.prepare_logs()?;
        assert_eq!(logs.metadata()?.permissions().mode() & 0o7777, 0o700);
        assert_eq!(output.metadata()?.permissions().mode() & 0o7777, 0o600);

        let target = base.join("target");
        fs::write(&target, "untouched")?;
        fs::set_permissions(&target, fs::Permissions::from_mode(0o644))?;
        fs::remove_file(&output)?;
        symlink(&target, &output)?;
        assert_eq!(p.prepare_logs(), Err("unsafe_log".into()));
        assert_eq!(target.metadata()?.permissions().mode() & 0o7777, 0o644);
        fs::remove_file(output)?;
        fs::remove_dir(&logs)?;
        let outside = base.join("elsewhere");
        fs::create_dir(&outside)?;
        fs::set_permissions(&outside, fs::Permissions::from_mode(0o755))?;
        symlink(&outside, logs)?;
        assert_eq!(p.prepare_logs(), Err("unsafe_log".into()));
        assert_eq!(outside.metadata()?.permissions().mode() & 0o7777, 0o755);
        assert!(!outside.join("launchd.log").exists());
        Ok(())
    })();
    fs::remove_dir_all(base)?;
    result
}
