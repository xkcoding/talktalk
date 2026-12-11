//! talktalk desktop shell (Tauri 2).

mod channel;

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
        ]);

    if let Err(error) = builder.run(app_context()) {
        eprintln!("talktalk shell failed to start: {error}");
        std::process::exit(1);
    }
}

#[cfg(test)]
mod acl_tests {
    use tauri::ipc::Origin;

    #[test]
    fn custom_commands_require_main_capability_in_compiled_acl() {
        let mut context = super::app_context();
        let authority = context.runtime_authority_mut();
        let commands = [
            "channel_connect",
            "channel_subscribe",
            "channel_command",
            "channel_close",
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
