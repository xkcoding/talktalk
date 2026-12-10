//! Spike S5b main app: a minimal Tauri 2 shell that records how it was started (argv) and which URLs it
//! was asked to open (`RunEvent::Opened`), so the banner-click deep link can be observed. Events are
//! appended to `$S5B_MAIN_LOG` (default /tmp/s5b-main-events.log).

use std::io::Write;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::RunEvent;

fn record(ev: &str, detail: &str) {
    let path = std::env::var("S5B_MAIN_LOG").unwrap_or_else(|_| "/tmp/s5b-main-events.log".to_owned());
    let ms = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    let line = format!("{{\"ev\":\"{ev}\",\"pid\":{},\"tEpochMs\":{ms},\"detail\":{detail:?}}}\n", std::process::id());
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = f.write_all(line.as_bytes());
    }
}

fn main() {
    record("start", &std::env::args().collect::<Vec<_>>().join(" "));
    tauri::Builder::default()
        .build(tauri::generate_context!())
        .expect("build tauri app")
        .run(|_app, event| match event {
            RunEvent::Opened { urls } => {
                let list: Vec<String> = urls.iter().map(|u| u.to_string()).collect();
                record("opened", &list.join(" "));
            }
            RunEvent::Exit => record("exit", ""),
            _ => {}
        });
}
