//! Only a foreground action in the main webview may ask for notification access.
#[cfg(test)]
mod activation;

use std::path::{Path, PathBuf};
use std::process::Command;

const UNAVAILABLE: &str = "notifier_unavailable";

fn helper_path(shell: &Path) -> Option<PathBuf> {
    let macos = shell.parent()?;
    let contents = macos.parent()?;
    if !shell.is_absolute()
        || shell
            .components()
            .any(|part| part == std::path::Component::ParentDir)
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_only_the_enclosing_product_bundle() {
        let app = Path::new("/Applications/本地 测试.app");
        assert_eq!(
            helper_path(&app.join("Contents/MacOS/talktalk-shell")),
            Some(app.join("Contents/Helpers/Notifier.app/Contents/MacOS/notifier"))
        );
        for invalid in [
            "A.app/Contents/MacOS/shell",
            "/bin/shell",
            "/A.app/MacOS/shell",
            "/A/Contents/MacOS/shell",
            "/A.app/Contents/Resources/shell",
            "/A.app/Contents/MacOS/..",
        ] {
            assert_eq!(helper_path(Path::new(invalid)), None);
        }
    }

    #[test]
    fn accepts_only_one_known_permission_word() {
        for state in ["authorized", "provisional", "denied", "not_determined"] {
            assert_eq!(parse_state(state.as_bytes()), Some(state));
            assert_eq!(parse_state(format!("{state}\n").as_bytes()), Some(state));
        }
        for invalid in [
            "",
            "unknown",
            " authorized",
            "denied\n\n",
            "denied\nauthorized",
        ] {
            assert_eq!(parse_state(invalid.as_bytes()), None);
        }
        assert_eq!(parse_state(&[0xff]), None);
    }
}
