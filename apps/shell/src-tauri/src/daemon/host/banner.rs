use super::super::port::{Result, atomic_write};
use serde::{Deserialize, Serialize};
use std::{
    env, fs,
    path::{Path, PathBuf},
    sync::Mutex,
};

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Notice {
    code: String,
}
static INSTALL: Mutex<Option<Notice>> = Mutex::new(None);

fn logs() -> Result<PathBuf> {
    let home = env::var_os("HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .ok_or("invalid_home")?;
    Ok(home.join("Library/Logs/talktalk"))
}

fn persist(dir: &Path, notice: Option<&Notice>) -> Result<()> {
    let file = dir.join("install-failure.json");
    if let Some(value) = notice {
        atomic_write(
            &file,
            &serde_json::to_vec(value).map_err(|_| "invalid_notice")?,
        )?;
    } else if file.try_exists()? {
        fs::remove_file(file)?;
    }
    Ok(())
}

pub(super) fn record(code: Option<&str>) {
    let notice = code.map(|s| Notice { code: s.into() });
    if let Ok(mut last) = INSTALL.lock() {
        *last = notice.clone();
        let _ = logs().and_then(|dir| persist(&dir, notice.as_ref()));
    }
}

fn read(file: &Path) -> Option<Notice> {
    let stat = file.symlink_metadata().ok()?;
    if !stat.is_file() || stat.len() > 512 {
        return None;
    }
    let value: Notice = serde_json::from_slice(&fs::read(file).ok()?).ok()?;
    (value.code.len() <= 64
        && value
            .code
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b == b'_'))
    .then_some(value)
}

pub(super) fn current() -> Result<Option<Notice>> {
    let dir = logs()?;
    let last = INSTALL.lock().map_err(|_| "daemon_busy")?;
    Ok(last
        .clone()
        .or_else(|| read(&dir.join("install-failure.json"))))
}

#[test]
fn install_banner_survives_late_webview_and_clears_on_success() -> Result<()> {
    let dir = env::temp_dir().join(format!("banner-{}", std::process::id()));
    let file = dir.join("install-failure.json");
    let warning = Notice {
        code: "launchctl_failed".into(),
    };
    persist(&dir, Some(&warning))?;
    assert_eq!(read(&file), Some(warning));
    persist(&dir, None)?;
    assert_eq!(read(&file), None);
    fs::remove_dir_all(dir)?;
    Ok(())
}
