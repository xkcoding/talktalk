//! A click carries no item data. Only the marker in this copy of the app counts.
use std::{
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{
    AppHandle, Builder, Emitter, Listener, Manager, RunEvent, Url, Wry, webview::PageLoadEvent,
};

const MAIN: &str = "main";

fn marker_path(exe: &Path) -> Option<PathBuf> {
    let helper = super::helper_path(exe)?;
    Some(
        helper
            .parent()?
            .parent()?
            .join("Resources/notification-activation"),
    )
}

fn local_path(url: &Url) -> Option<PathBuf> {
    if url.scheme() != "file"
        || !matches!(url.host_str(), None | Some("" | "localhost"))
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return None;
    }
    url.to_file_path().ok()
}

fn is_marker(url: &Url, marker: &Path) -> bool {
    local_path(url).as_deref() == Some(marker)
}

enum Open<'a> {
    Reopen,
    Urls(&'a [Url]),
}

fn activation_input(event: Open<'_>, marker: Option<&Path>) -> Option<Input> {
    let Open::Urls(urls) = event else { return None };
    let marker = marker?;
    // Reject non-local URLs and metadata before touching the filesystem.
    urls.iter()
        .filter_map(local_path)
        .filter_map(|path| path.canonicalize().ok())
        .filter_map(|path| Url::from_file_path(path).ok())
        .any(|url| is_marker(&url, marker))
        .then_some(Input::Click)
}

enum Input {
    Click,
    Ready,
    PageStarted,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Effect {
    Front(&'static str),
    Emit(&'static str, &'static str, ()),
}

#[derive(Default)]
struct Activation {
    ready: bool,
    pending: bool,
}

impl Activation {
    fn decide(&mut self, input: Input) -> Vec<Effect> {
        let mut effects = Vec::new();
        match input {
            Input::Click => {
                effects.push(Effect::Front(MAIN));
                self.pending = true;
            }
            Input::Ready => self.ready = true,
            Input::PageStarted => self.ready = false,
        }
        if self.ready && self.pending {
            self.pending = false;
            effects.push(Effect::Emit(MAIN, "notification-activated", ()));
        }
        effects
    }
}

struct Host {
    marker: PathBuf,
    activation: Mutex<Activation>,
}

fn dispatch(app: &AppHandle, input: Input) {
    let Some(host) = app.try_state::<Host>() else {
        return;
    };
    let effects = {
        let Ok(mut activation) = host.activation.lock() else {
            return;
        };
        activation.decide(input)
    };
    // Tauri may evaluate script on the main thread. Never hold the state lock here.
    for effect in effects {
        match effect {
            Effect::Front(label) => {
                if let Some(window) = app.get_webview_window(label) {
                    let _ = window.unminimize();
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }
            Effect::Emit(target, event, payload) => {
                let _ = app.emit_to(target, event, payload);
            }
        }
    }
}

// Pin the builder contract until shell-frame-navigation-badge adds the call in main.
const _: fn(Builder<Wry>) -> Builder<Wry> = register;

pub fn register(builder: Builder<Wry>) -> Builder<Wry> {
    let plugin = tauri::plugin::Builder::<Wry>::new("notification-activation")
        .setup(|app, _| {
            let Some(marker) = std::env::current_exe()
                .ok()
                .and_then(|exe| marker_path(&exe))
                .and_then(|path| path.canonicalize().ok())
            else {
                return Ok(());
            };
            app.manage(Host {
                marker,
                activation: Mutex::default(),
            });
            let handle = app.clone();
            app.listen_any("notification-activation-ready", move |_| {
                dispatch(&handle, Input::Ready);
            });
            Ok(())
        })
        .on_event(|app, event| {
            let open = match event {
                RunEvent::Opened { urls } => Open::Urls(urls),
                RunEvent::Reopen { .. } => Open::Reopen,
                _ => return,
            };
            let host = app.try_state::<Host>();
            let marker = host.as_ref().map(|host| host.marker.as_path());
            if let Some(input) = activation_input(open, marker) {
                dispatch(app, input);
            }
        })
        .on_page_load(|webview, payload| {
            if webview.label() == MAIN && matches!(payload.event(), PageLoadEvent::Started) {
                dispatch(webview.app_handle(), Input::PageStarted);
            }
        })
        .build();
    builder.plugin(plugin)
}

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

#[cfg(test)]
struct FixtureDir(PathBuf);

#[cfg(test)]
impl FixtureDir {
    fn new() -> std::io::Result<Self> {
        let base = std::env::temp_dir();
        let pid = std::process::id();
        let mut suffix = 0;
        loop {
            let path = base.join(format!("activation-{pid}-{suffix}"));
            match std::fs::create_dir(&path) {
                Ok(()) => return Ok(Self(path)),
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => suffix += 1,
                Err(e) => return Err(e),
            }
        }
    }
}

#[cfg(test)]
impl Drop for FixtureDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[test]
fn fixture_dir_skips_occupied_paths() -> std::io::Result<()> {
    let first = FixtureDir::new()?;
    std::fs::write(first.0.join("keep"), [])?;
    let second = FixtureDir::new();
    assert!(second.is_ok(), "second fixture collided with the first");
    assert_ne!(first.0, second?.0);
    assert!(first.0.join("keep").is_file());
    Ok(())
}

#[test]
fn fixture_dir_cleans_up_on_error() -> std::io::Result<()> {
    fn leave_early(dir: FixtureDir) -> std::io::Result<()> {
        std::fs::write(dir.0.join("marker"), [])?;
        Err(std::io::Error::other("injected failure"))
    }
    let dir = FixtureDir::new()?;
    let path = dir.0.clone();
    assert_eq!(
        leave_early(dir).expect_err("injected error").kind(),
        std::io::ErrorKind::Other
    );
    assert!(!path.try_exists()?, "fixture survived early return");
    Ok(())
}

#[cfg(test)]
#[test]
fn canonical_marker_in_an_open_event_counts_once() -> Result<(), Box<dyn std::error::Error>> {
    use std::{fs, os::unix::fs::symlink};
    use tauri::Url;
    let fixture = FixtureDir::new()?;
    let root = &fixture.0;
    let exe = root.join("本地 测试.app/Contents/MacOS/shell");
    let marker = marker_path(&exe).ok_or("missing path")?;
    let sibling = marker.with_file_name("other");
    let link = root.join("alias");
    fs::create_dir_all(marker.parent().ok_or("missing resources")?)?;
    fs::write(&marker, [])?;
    fs::write(&sibling, [])?;
    symlink(&marker, &link)?;
    let alias = Url::from_file_path(&link).map_err(|_| "bad link URL")?;
    let other = Url::from_file_path(sibling).map_err(|_| "bad sibling URL")?;
    let mut query = alias.clone();
    query.set_query(Some("ignored"));
    let target = marker.canonicalize()?;
    let matches = |urls: &[Url]| activation_input(Open::Urls(urls), Some(&target));
    assert!(matches(&[other.clone(), query]).is_none());
    let urls = [other, alias.clone(), alias];
    assert!(matches!(matches(&urls), Some(Input::Click)));
    assert!(activation_input(Open::Urls(&urls), None).is_none());
    fs::remove_file(marker)?;
    assert!(matches(&urls).is_none());
    Ok(())
}

#[cfg(test)]
mod acl {
    use tauri::ipc::Origin;

    #[test]
    fn only_main_can_listen_for_activation() -> Result<(), serde_json::Error> {
        let mut context = crate::app_context();
        let authority = context.runtime_authority_mut();
        for (window, webview, expected) in [
            ("main", "main", true),
            ("other", "other", false),
            ("main", "secondary", false),
        ] {
            let allowed = authority
                .resolve_access("plugin:event|listen", window, webview, &Origin::Local)
                .is_some();
            assert_eq!(allowed, expected, "event listen for {window}/{webview}");
        }
        // A new label beyond the probes above also requires review: Any listeners
        // can receive a targeted emit.
        let capability: serde_json::Value =
            serde_json::from_str(include_str!("../../capabilities/default.json"))?;
        assert_eq!(capability["webviews"], serde_json::json!(["main"]));
        Ok(())
    }
}
