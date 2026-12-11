//! talktalk desktop shell (Tauri 2).

mod channel;

fn main() {
    let builder = tauri::Builder::default()
        .manage(channel::commands::ChannelBridgeState::default())
        .invoke_handler(tauri::generate_handler![
            channel::commands::channel_connect,
            channel::commands::channel_subscribe,
            channel::commands::channel_command,
            channel::commands::channel_close,
        ]);

    if let Err(error) = builder.run(tauri::generate_context!()) {
        eprintln!("talktalk shell failed to start: {error}");
        std::process::exit(1);
    }
}
