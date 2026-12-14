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

#[cfg(test)]
mod state {
    use super::*;
    use Input::{Click, PageStarted, Ready};

    const FRONT: Effect = Effect::Front("main");
    const SIGNAL: Effect = Effect::Emit("main", "notification-activated", ());

    #[test]
    fn warm_clicks_each_raise_and_signal() {
        let mut state = Activation::default();
        let mut recorded = Vec::new();
        for input in [Ready, Ready, Click, Click, Ready] {
            recorded.extend(state.decide(input));
        }
        assert_eq!(recorded, [FRONT, SIGNAL, FRONT, SIGNAL]);
    }

    #[test]
    fn cold_clicks_raise_each_time_and_release_only_one_signal() {
        for clicks in [1, 2, 100] {
            let mut state = Activation::default();
            let mut recorded = Vec::new();
            for _ in 0..clicks {
                recorded.extend(state.decide(Click));
                assert!(state.pending);
            }
            assert_eq!(recorded, vec![FRONT; clicks]);
            assert_eq!(state.decide(Ready), [SIGNAL]);
            assert!(!state.pending);
            assert!(state.decide(Ready).is_empty());
        }
    }

    #[test]
    fn page_start_clears_readiness_and_preserves_pending_click() {
        let mut state = Activation::default();
        for input in [Ready, Ready, PageStarted] {
            assert!(state.decide(input).is_empty());
        }
        assert_eq!(state.decide(Click), [FRONT]);
        assert!(state.decide(PageStarted).is_empty());
        assert_eq!(state.decide(Ready), [SIGNAL]);
        assert_eq!(state.decide(Click), [FRONT, SIGNAL]);
    }

    #[test]
    fn ordinary_opens_have_no_effects() -> Result<(), Box<dyn std::error::Error>> {
        use tauri::Url;
        let mut state = Activation::default();
        let mut recorded = state.decide(Ready);
        let marker = std::path::Path::new("/A.app/marker");
        let urls = [Url::parse("https://example.test/")?];
        for event in [Open::Reopen, Open::Urls(&urls)] {
            if let Some(input) = activation_input(event, Some(marker)) {
                recorded.extend(state.decide(input));
            }
        }
        assert!(recorded.is_empty());
        Ok(())
    }
}
