// S2 spike shell: a stock Tauri 2 window. Environment variables drive one scenario per launch:
//   S2_SCENARIO     scenario name (see src/App.tsx)
//   S2_DURATION_MS  in-page measurement window
//   S2_OUT          directory for <name>.json reports
//   S2_T0_MS        epoch ms at which the runner spawned this process (cold-start reference)
//   S2_UNLOCK_FPS=1 NON-PASS variant: flips WebKit's private PreferPageRenderingUpdatesNear60FPSEnabled
//                   feature off (same mechanism as tauri-plugin-macos-fps 0.1.0).
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    fs,
    path::PathBuf,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager, State, WebviewWindow};

#[derive(Clone, Serialize)]
struct Config {
    scenario: String,
    duration_ms: u64,
    unlock_fps: bool,
    #[serde(skip)]
    out_dir: PathBuf,
    #[serde(skip)]
    t0_ms: f64,
}

fn epoch_ms() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_secs_f64() * 1000.0
}

#[tauri::command]
fn get_config(cfg: State<Config>) -> Config {
    cfg.inner().clone()
}

#[tauri::command]
fn geometry(window: WebviewWindow) -> Result<Value, String> {
    let e = |x: tauri::Error| x.to_string();
    let op = window.outer_position().map_err(e)?;
    let ip = window.inner_position().map_err(e)?;
    let os = window.outer_size().map_err(e)?;
    let is = window.inner_size().map_err(e)?;
    Ok(json!({
        "outer": [op.x, op.y, os.width, os.height],
        "inner": [ip.x, ip.y, is.width, is.height],
        "scale": window.scale_factor().map_err(e)?,
    }))
}

#[tauri::command]
fn report(name: String, mut data: Value, cfg: State<Config>) -> Result<(), String> {
    if name == "ready" {
        let now = epoch_ms();
        data["rustEpochMs"] = json!(now);
        if cfg.t0_ms > 0.0 {
            data["coldStartMs"] = json!(now - cfg.t0_ms);
        }
    }
    fs::create_dir_all(&cfg.out_dir).map_err(|e| e.to_string())?;
    let path = cfg.out_dir.join(format!("{name}.json"));
    fs::write(&path, serde_json::to_vec_pretty(&data).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    println!("S2 report {name} -> {}", path.display());
    Ok(())
}

#[tauri::command]
fn quit(app: AppHandle) {
    app.exit(0);
}

#[cfg(target_os = "macos")]
mod fps {
    //! NON-PASS: private WebKit API, used only when S2_UNLOCK_FPS=1.
    use objc2::runtime::{AnyClass, AnyObject, Bool};
    use objc2::{msg_send, sel};
    use objc2_foundation::NSString;

    const KEY: &str = "PreferPageRenderingUpdatesNear60FPSEnabled";

    /// Returns (found, value_before, value_after).
    pub unsafe fn set_cap(webview: *mut std::ffi::c_void, enabled: bool) -> (bool, Option<bool>, Option<bool>) {
        let wk = webview as *mut AnyObject;
        let config: *mut AnyObject = msg_send![wk, configuration];
        let prefs: *mut AnyObject = msg_send![config, preferences];
        let Some(cls) = AnyClass::get(c"WKPreferences") else { return (false, None, None) };
        let ok: Bool = msg_send![cls, respondsToSelector: sel!(_features)];
        if !ok.as_bool() {
            return (false, None, None);
        }
        let features: *mut AnyObject = msg_send![cls, _features];
        let n: usize = msg_send![features, count];
        for i in 0..n {
            let f: *mut AnyObject = msg_send![features, objectAtIndex: i];
            let key: *mut AnyObject = msg_send![f, key];
            if key.is_null() || (*(key as *const NSString)).to_string() != KEY {
                continue;
            }
            let can_read: Bool = msg_send![prefs, respondsToSelector: sel!(_isEnabledForFeature:)];
            let read = |p: *mut AnyObject| -> Option<bool> {
                if can_read.as_bool() {
                    let v: Bool = msg_send![p, _isEnabledForFeature: f];
                    Some(v.as_bool())
                } else {
                    None
                }
            };
            let before = read(prefs);
            let _: () = msg_send![prefs, _setEnabled: Bool::new(enabled), forFeature: f];
            return (true, before, read(prefs));
        }
        (false, None, None)
    }
}

fn main() {
    let env = |k: &str| std::env::var(k).ok();
    let cfg = Config {
        scenario: env("S2_SCENARIO").unwrap_or_else(|| "raf-stream".into()),
        duration_ms: env("S2_DURATION_MS").and_then(|v| v.parse().ok()).unwrap_or(6000),
        unlock_fps: env("S2_UNLOCK_FPS").as_deref() == Some("1"),
        out_dir: PathBuf::from(env("S2_OUT").unwrap_or_else(|| "/tmp/s2-out".into())),
        t0_ms: env("S2_T0_MS").and_then(|v| v.parse().ok()).unwrap_or(0.0),
    };
    let unlock = cfg.unlock_fps;
    let out_dir = cfg.out_dir.clone();

    tauri::Builder::default()
        .manage(cfg)
        .invoke_handler(tauri::generate_handler![get_config, geometry, report, quit])
        .setup(move |app| {
            let win = app.get_webview_window("main").expect("main window");
            if unlock {
                #[cfg(target_os = "macos")]
                win.with_webview(move |wv| {
                    let (found, before, after) = unsafe { fps::set_cap(wv.inner(), false) };
                    let _ = fs::create_dir_all(&out_dir);
                    let _ = fs::write(
                        out_dir.join("fps-pref.json"),
                        json!({ "feature": "PreferPageRenderingUpdatesNear60FPSEnabled", "found": found, "before": before, "after": after })
                            .to_string(),
                    );
                    println!("S2 unlock_fps found={found} before={before:?} after={after:?}");
                })?;
            }
            let _ = win;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
