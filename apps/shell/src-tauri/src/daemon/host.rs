use super::{
    detect::{self, Candidate},
    install,
    ops::{self, Removal, Status, Updated},
    plist::Job,
    port::{Launchctl, Result},
    version::{self, Build, Decision},
};
use std::{env, path::PathBuf, sync::Mutex, time::Duration};
use tauri::{AppHandle, Builder, Emitter, Wry};

// Serialize owner operations with the welcome path. Nothing in IPC can
// select the label, control directory, program, login shell or version.
static LOCK: Mutex<()> = Mutex::new(());
static LAST: Mutex<Option<Decision>> = Mutex::new(None);

struct Host {
    job: Job,
    root: PathBuf,
}
impl Host {
    fn resolve() -> Result<Self> {
        let home = env::var_os("HOME")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .ok_or("invalid_home")?;
        let root = home.join("Library/Application Support/talktalk");
        if let Some(explicit) = env::var_os("TALKTALK_CONTROL_DIR")
            && !explicit.is_empty()
            && explicit != root
        {
            return Err("custom_control_directory".into());
        }
        let exe = env::current_exe()?.canonicalize()?;
        let app = exe
            .ancestors()
            .nth(3)
            .filter(|p| p.extension().is_some_and(|s| s == "app"))
            .ok_or("not_bundled")?;
        let job = Job::new("dev.talktalk.shell", cfg!(debug_assertions), app, &home);
        if exe.parent() != job.program.parent()
            || !job.program.is_file()
            || job.program.canonicalize()? != job.program
        {
            return Err("repair_required".into());
        }
        Ok(Self { job, root })
    }
}

fn operate<T>(action: impl FnOnce(&mut Launchctl, PathBuf) -> Result<T>) -> Result<T> {
    let _guard = LOCK.lock().map_err(|_| "daemon_busy")?;
    let host = Host::resolve()?;
    action(&mut Launchctl::new(host.job)?, host.root)
}

mod banner;

#[tauri::command]
pub fn daemon_banner() -> Result<Option<banner::Notice>> {
    banner::current()
}

// Opening an existing installation never approves a different program
// or undoes an intentional uninstall or stop. Offer an explicit repair.
pub(super) fn on_launch(port: &mut impl super::port::LaunchctlPort, has_root: bool) -> Result<()> {
    if port.installed()?.is_none() {
        if has_root {
            return Ok(());
        }
        if port.print()?.is_some() {
            return Err("repair_required".into());
        }
        return install::install_or_repair(port);
    }
    port.prepare_logs()?;
    let state = ops::status(port)?;
    if !state.plist_in_sync
        || (state.loaded && state.process.program_path.as_ref() != Some(&port.job().program))
    {
        return Err("repair_required".into());
    }
    Ok(())
}

pub fn register(builder: Builder<Wry>) -> Builder<Wry> {
    builder.setup(|app| {
        let result = operate(|port, root| on_launch(port, root.try_exists()?));
        if let Err(error) = result
            && error.code != "not_bundled"
        {
            banner::record(Some(error.code));
            let _ = app.emit_to("main", "daemon-banner", &error);
        }
        Ok(())
    })
}

// The channel rejects an incompatible hello before forwarding a welcome.
// No trusted running version is available, and no automatic action is safe.
pub fn protocol_mismatch(app: &AppHandle) {
    let decision = Decision::ProtocolMismatch {
        code: "protocol_mismatch",
    };
    if let Ok(mut last) = LAST.lock() {
        *last = Some(decision.clone());
    }
    let _ = app.emit_to("main", "daemon-banner", decision);
}

pub fn welcome(app: AppHandle, running: Build) {
    tauri::async_runtime::spawn_blocking(move || {
        let result = operate(|port, root| {
            use super::port::LaunchctlPort;
            let disk = version::bundled(&port.job().program)?;
            version::version_check(port, &root, env!("CARGO_PKG_VERSION"), &running, &disk)
        });
        match result {
            Ok(decision) => {
                if let Ok(mut last) = LAST.lock() {
                    *last = Some(decision.clone());
                }
                if decision != Decision::Current {
                    let _ = app.emit_to("main", "daemon-banner", &decision);
                }
            }
            Err(error) => {
                let _ = app.emit_to("main", "daemon-banner", &error);
            }
        }
    });
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|_| "daemon_failed")?
}

fn install() -> Result<()> {
    let result = operate(|p, _| install::install_or_repair(p));
    banner::record(result.as_ref().err().map(|e| e.code));
    result
}
#[tauri::command]
pub async fn install_or_repair(app: AppHandle) -> Result<()> {
    let result = blocking(install).await;
    let _ = app.emit_to("main", "daemon-banner", result.as_ref().err());
    result
}
#[tauri::command]
pub async fn core_kickstart() -> Result<()> {
    blocking(move || operate(|p, _| ops::start(p))).await
}
#[tauri::command]
pub async fn stop() -> Result<()> {
    blocking(move || operate(|p, _| ops::stop(p))).await
}
#[tauri::command]
pub async fn update(staged: bool) -> Result<Updated> {
    blocking(move || operate(|p, _| ops::update(p, staged))).await
}
#[tauri::command]
pub async fn uninstall(app: AppHandle, confirmed: Option<Vec<String>>) -> Result<Removal> {
    let result =
        blocking(move || operate(|p, root| ops::uninstall(p, &root, confirmed.as_deref()))).await?;
    if matches!(result, Removal::Incomplete { .. }) {
        let _ = app.emit_to("main", "daemon-banner", &result);
    }
    Ok(result)
}
#[tauri::command]
pub async fn status() -> Result<Status> {
    blocking(move || operate(|p, _| ops::status(p))).await
}
#[tauri::command]
pub async fn detect_path() -> Result<Vec<Candidate>> {
    let shell = env::var_os("SHELL")
        .map(PathBuf::from)
        .ok_or("invalid_shell")?;
    blocking(move || detect::detect_path(&shell, Duration::from_secs(5))).await
}
#[tauri::command]
pub async fn version_check() -> Result<Option<Decision>> {
    Ok(LAST.lock().map_err(|_| "daemon_busy")?.clone())
}
