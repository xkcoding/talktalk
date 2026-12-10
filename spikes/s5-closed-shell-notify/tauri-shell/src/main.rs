//! Spike S5 option (b) with the real stack: a Tauri 2 shell whose window is hidden at launch. With
//! `post --id ID --title T --body B [--t0 FILE]` it posts one notification through
//! UNUserNotificationCenter once the Tauri runtime is ready, logs timings, and exits. Without arguments
//! it behaves like a normal shell (hidden window, stays running).

use std::time::{SystemTime, UNIX_EPOCH};

fn now_ms() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_secs_f64() * 1000.0
}

fn arg(args: &[String], name: &str, default: &str) -> String {
    args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).cloned().unwrap_or_else(|| default.to_owned())
}

#[cfg(target_os = "macos")]
mod notify {
    use super::now_ms;
    use block2::RcBlock;
    use objc2::runtime::Bool;
    use objc2_foundation::{NSError, NSString};
    use objc2_user_notifications::{
        UNAuthorizationOptions, UNMutableNotificationContent, UNNotificationRequest, UNNotificationSettings,
        UNUserNotificationCenter,
    };
    use std::ptr::NonNull;
    use std::sync::Arc;

    pub fn post(t0: f64, id: String, title: String, body: String, provisional: bool, done: Arc<dyn Fn(i32) + Send + Sync>) {
        let log = move |ev: &str, extra: &str| println!(r#"{{"ev":"{ev}","role":"tauri-shell","tMs":{},{extra}}}"#, (now_ms() - t0) as i64);
        let center = UNUserNotificationCenter::currentNotificationCenter();
        let center2 = center.clone();
        let done2 = done.clone();
        let settings_block = RcBlock::new(move |s: NonNull<UNNotificationSettings>| {
            let status = unsafe { s.as_ref().authorizationStatus() }.0;
            log("settings", &format!(r#""authStatus":{status}"#));
            // 0 notDetermined, 1 denied, 2 authorized, 3 provisional, 4 ephemeral
            let (center3, done3, id, title, body) = (center2.clone(), done2.clone(), id.clone(), title.clone(), body.clone());
            let add = move || {
                let content = UNMutableNotificationContent::new();
                content.setTitle(&NSString::from_str(&title));
                content.setBody(&NSString::from_str(&body));
                let req = UNNotificationRequest::requestWithIdentifier_content_trigger(&NSString::from_str(&id), &content, None);
                let done4 = done3.clone();
                let add_block = RcBlock::new(move |e: *mut NSError| {
                    log("added", &format!(r#""err":{}"#, !e.is_null()));
                    done4(if e.is_null() { 0 } else { 4 });
                });
                center3.addNotificationRequest_withCompletionHandler(&req, Some(&add_block));
            };
            match status {
                2 | 3 | 4 => add(),
                1 => {
                    log("denied", "\"x\":0");
                    done2(3)
                }
                _ => {
                    let opts = if provisional {
                        UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound | UNAuthorizationOptions::Provisional
                    } else {
                        UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound
                    };
                    let done5 = done2.clone();
                    let auth_block = RcBlock::new(move |ok: Bool, _e: *mut NSError| {
                        log("authResult", &format!(r#""granted":{}"#, ok.as_bool()));
                        if ok.as_bool() { add() } else { done5(3) }
                    });
                    center2.requestAuthorizationWithOptions_completionHandler(opts, &auth_block);
                }
            }
        });
        center.getNotificationSettingsWithCompletionHandler(&settings_block);
    }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let t_main = now_ms();
    let t0 = std::fs::read_to_string(arg(&args, "--t0", "/nonexistent")).ok().and_then(|s| s.trim().parse::<f64>().ok()).unwrap_or(t_main);
    println!(r#"{{"ev":"main","role":"tauri-shell","tMs":{}}}"#, (t_main - t0) as i64);
    let posting = args.first().map(|s| s == "post").unwrap_or(false);
    let app = tauri::Builder::default().build(tauri::generate_context!()).expect("build tauri app");
    println!(r#"{{"ev":"built","role":"tauri-shell","tMs":{}}}"#, (now_ms() - t0) as i64);
    let handle = app.handle().clone();
    app.run(move |_h, event| {
        if let tauri::RunEvent::Ready = event {
            println!(r#"{{"ev":"ready","role":"tauri-shell","tMs":{}}}"#, (now_ms() - t0) as i64);
            #[cfg(target_os = "macos")]
            if posting {
                let handle = handle.clone();
                let done: std::sync::Arc<dyn Fn(i32) + Send + Sync> = std::sync::Arc::new(move |code| {
                    println!(r#"{{"ev":"exit","role":"tauri-shell","tMs":{},"code":{code}}}"#, (now_ms() - t0) as i64);
                    handle.exit(code);
                });
                notify::post(t0, arg(&args, "--id", "s5"), arg(&args, "--title", "S5 title"), arg(&args, "--body", "S5 body"), args.iter().any(|a| a == "--provisional"), done);
            }
        }
    });
}
