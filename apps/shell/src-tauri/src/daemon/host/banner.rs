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
    #[serde(skip_serializing_if = "Option::is_none")]
    count: Option<u8>,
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
    let notice = code.map(|s| Notice {
        code: s.into(),
        count: None,
    });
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
    (value.count.is_none_or(|count| (1..=3).contains(&count))
        && value.code.len() <= 64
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
        .or_else(|| read(&dir.join("install-failure.json")))
        .or_else(|| read(&dir.join("last-failure.json"))))
}

#[test]
fn install_banner_survives_late_webview_and_clears_on_success() -> Result<()> {
    let dir = env::temp_dir().join(format!("banner-{}", std::process::id()));
    let file = dir.join("install-failure.json");
    let warning = Notice {
        code: "launchctl_failed".into(),
        count: None,
    };
    persist(&dir, Some(&warning))?;
    assert_eq!(read(&file), Some(warning));
    persist(&dir, None)?;
    assert_eq!(read(&file), None);
    fs::remove_dir_all(dir)?;
    Ok(())
}

#[test]
fn startup_reason_preserves_a_bounded_failure_count() -> Result<()> {
    let dir = env::temp_dir().join(format!("startup-{}", std::process::id()));
    fs::create_dir_all(&dir)?;
    let file = dir.join("last-failure.json");
    fs::write(&file, br#"{"code":"store_integrity_failed","count":3}"#)?;
    assert_eq!(
        serde_json::json!(read(&file)),
        serde_json::json!({"code":"store_integrity_failed","count":3})
    );
    fs::write(&file, br#"{"code":"unsafe_lock","count":4}"#)?;
    assert_eq!(read(&file), None);
    fs::remove_dir_all(dir)?;
    Ok(())
}
