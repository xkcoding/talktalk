#[cfg(test)]
mod recognise {
    use super::*;
    use std::path::Path;
    use tauri::Url;

    const SUFFIX: &str = "Contents/Helpers/Notifier.app/Contents/Resources/notification-activation";

    #[test]
    fn derive_only_from_a_bundled_shell() {
        let app = Path::new("/Applications/本地 测试.app");
        assert_eq!(
            marker_path(&app.join("Contents/MacOS/shell")),
            Some(app.join(SUFFIX))
        );
        for bad in [
            "A.app/Contents/MacOS/shell",
            "/bin/shell",
            "/A.app/MacOS/shell",
            "/A/Contents/MacOS/shell",
            "/A.app/Contents/Resources/shell",
            "/A.app/Contents/MacOS/..",
            "/target/debug/talktalk-shell",
        ] {
            assert_eq!(marker_path(Path::new(bad)), None, "{bad}");
        }
    }

    #[test]
    fn exact_local_file_only() -> Result<(), Box<dyn std::error::Error>> {
        let marker = Path::new("/A 躬行.app").join(SUFFIX);
        let path = format!("/A%20%E8%BA%AC%E8%A1%8C.app/{SUFFIX}");
        for prefix in ["file://", "file://localhost"] {
            assert!(is_marker(&Url::parse(&format!("{prefix}{path}"))?, &marker));
        }
        for invalid in [
            format!("http://localhost{path}"),
            format!("talktalk://localhost{path}"),
            format!("file://remote{path}"),
            format!("file://{path}?item=1"),
            format!("file://{path}#click"),
            format!("file://{path}-other"),
            format!("file://{path}/.."),
            format!("file:///B.app/{SUFFIX}"),
        ] {
            assert!(!is_marker(&Url::parse(&invalid)?, &marker), "{invalid}");
        }
        Ok(())
    }
}
