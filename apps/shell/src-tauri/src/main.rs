//! talktalk desktop shell (Tauri 2).

mod channel;
mod notifier;

use talktalk_shell::daemon;

fn app_context() -> tauri::Context<tauri::Wry> {
    tauri::generate_context!()
}

fn main() {
    let builder = tauri::Builder::default()
        .manage(channel::commands::ChannelBridgeState::default())
        .invoke_handler(tauri::generate_handler![
            channel::commands::channel_connect,
            channel::commands::channel_subscribe,
            channel::commands::channel_command,
            channel::commands::channel_close,
            daemon::host::install_or_repair,
            daemon::host::core_kickstart,
            daemon::host::stop,
            daemon::host::update,
            daemon::host::uninstall,
            daemon::host::status,
            daemon::host::detect_path,
            daemon::host::version_check,
            daemon::host::daemon_banner,
            notifier::notifier_request,
        ]);

    let builder = daemon::register(builder);
    let builder = notifier::activation::register(builder);
    if let Err(error) = builder.run(app_context()) {
        eprintln!("talktalk shell failed to start: {error}");
        std::process::exit(1);
    }
}

#[cfg(test)]
mod acl_tests {
    use tauri::ipc::Origin;

    #[test]
    fn dock_badge_grants_only_the_label_to_the_main_webview() {
        let mut context = super::app_context();
        let authority = context.runtime_authority_mut();
        let label = "plugin:window|set_badge_label";
        let count = "plugin:window|set_badge_count";
        for (cmd, window, webview, allowed) in [
            (label, "main", "main", true),
            (label, "other", "other", false),
            (label, "main", "secondary", false),
            (count, "main", "main", false),
        ] {
            assert_eq!(
                authority
                    .resolve_access(cmd, window, webview, &Origin::Local)
                    .is_some(),
                allowed,
                "{cmd} for ({window}, {webview})"
            );
        }
    }

    #[test]
    fn custom_commands_require_main_capability_in_compiled_acl() {
        let mut context = super::app_context();
        let authority = context.runtime_authority_mut();
        let commands = [
            "channel_connect",
            "channel_subscribe",
            "channel_command",
            "channel_close",
            "install_or_repair",
            "core_kickstart",
            "stop",
            "update",
            "uninstall",
            "status",
            "detect_path",
            "version_check",
            "daemon_banner",
            "notifier_request",
        ];
        for cmd in commands {
            assert!(
                authority
                    .resolve_access(cmd, "main", "main", &Origin::Local)
                    .is_some(),
                "expected main webview to be allowed command {cmd}"
            );
            assert!(
                authority
                    .resolve_access(cmd, "other", "other", &Origin::Local)
                    .is_none(),
                "expected non-main webview to be denied command {cmd}"
            );
            assert!(
                authority
                    .resolve_access(cmd, "main", "secondary", &Origin::Local)
                    .is_none(),
                "expected a second webview inside the main window to be denied command {cmd}"
            );
        }
    }
}
