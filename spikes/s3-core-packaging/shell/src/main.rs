//! Spike S3 shell: a minimal Tauri 2 app that owns the core LaunchAgent.
//!
//! `TalkTalkS3 agent register|unregister|status|settings` drives SMAppService and exits without
//! opening a window; any other invocation runs the (empty) Tauri window.

use objc2_foundation::{NSBundle, NSString};
use objc2_service_management::{SMAppService, SMAppServiceStatus};

/// The agent plist is `Contents/Library/LaunchAgents/<bundle id>.core.plist`.
fn agent_plist_name() -> String {
    let bundle_id = NSBundle::mainBundle().bundleIdentifier().map(|s| s.to_string());
    format!("{}.core.plist", bundle_id.unwrap_or_else(|| "dev.talktalk.spike.s3".to_owned()))
}

fn status_name(s: SMAppServiceStatus) -> &'static str {
    match s {
        SMAppServiceStatus::NotRegistered => "notRegistered",
        SMAppServiceStatus::Enabled => "enabled",
        SMAppServiceStatus::RequiresApproval => "requiresApproval",
        SMAppServiceStatus::NotFound => "notFound",
        _ => "unknown",
    }
}

fn agent_command(action: &str) -> i32 {
    // SAFETY: plain ServiceManagement calls on the main thread with a valid NSString.
    let plist = agent_plist_name();
    let service = unsafe { SMAppService::agentServiceWithPlistName(&NSString::from_str(&plist)) };
    let result = match action {
        "register" => unsafe { service.registerAndReturnError() },
        "unregister" => unsafe { service.unregisterAndReturnError() },
        "status" => Ok(()),
        "settings" => {
            unsafe { SMAppService::openSystemSettingsLoginItems() };
            Ok(())
        }
        other => {
            eprintln!("unknown agent action {other}: use register|unregister|status|settings");
            return 2;
        }
    };
    let status = status_name(unsafe { service.status() });
    match result {
        Ok(()) => {
            println!(r#"{{"action":"{action}","plist":"{plist}","ok":true,"status":"{status}"}}"#);
            0
        }
        Err(e) => {
            let desc = e.localizedDescription().to_string().replace('"', "'");
            println!(
                r#"{{"action":"{action}","plist":"{plist}","ok":false,"status":"{status}","domain":"{}","code":{},"error":"{desc}"}}"#,
                e.domain(),
                e.code()
            );
            1
        }
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(String::as_str) == Some("agent") {
        std::process::exit(agent_command(args.get(2).map_or("status", String::as_str)));
    }
    if let Err(e) = tauri::Builder::default().run(tauri::generate_context!()) {
        eprintln!("tauri error: {e}");
        std::process::exit(1);
    }
}
