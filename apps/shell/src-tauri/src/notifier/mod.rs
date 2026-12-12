//! Only a foreground action in the main webview may ask for notification access.
use std::path::{Path, PathBuf};
use std::process::Command;

const UNAVAILABLE: &str = "notifier_unavailable";

fn helper_path(shell: &Path) -> Option<PathBuf> {
    let macos = shell.parent()?;
    let contents = macos.parent()?;
    if !shell.is_absolute()
        || !macos.ends_with("MacOS")
        || !contents.ends_with("Contents")
        || contents.parent()?.extension()? != "app"
    {
        return None;
    }
    Some(contents.join("Helpers/Notifier.app/Contents/MacOS/notifier"))
}

fn parse_state(bytes: &[u8]) -> Option<&str> {
    let output = std::str::from_utf8(bytes).ok()?;
    let word = output.strip_suffix('\n').unwrap_or(output);
    matches!(
        word,
        "authorized" | "provisional" | "denied" | "not_determined"
    )
    .then_some(word)
}

fn request() -> Result<String, &'static str> {
    let shell = std::env::current_exe().map_err(|_| UNAVAILABLE)?;
    let path = helper_path(&shell).ok_or(UNAVAILABLE)?;
    if path.canonicalize().map_err(|_| UNAVAILABLE)? != path {
        return Err(UNAVAILABLE);
    }
    let output = Command::new(path)
        .arg("request")
        .env_clear()
        .stderr(std::process::Stdio::inherit())
        .output()
        .map_err(|_| UNAVAILABLE)?;
    if !output.status.success() {
        return Err(UNAVAILABLE);
    }
    parse_state(&output.stdout)
        .map(str::to_owned)
        .ok_or(UNAVAILABLE)
}

#[tauri::command]
pub async fn notifier_request(window: tauri::WebviewWindow) -> Result<String, &'static str> {
    if window.label() != "main" || !window.is_focused().unwrap_or(false) {
        return Err("notifier_not_focused");
    }
    tauri::async_runtime::spawn_blocking(request)
        .await
        .map_err(|_| UNAVAILABLE)?
}
