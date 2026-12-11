fn main() {
    let manifest = tauri_build::AppManifest::new().commands(&[
        "channel_connect",
        "channel_subscribe",
        "channel_command",
        "channel_close",
    ]);
    if let Err(err) = tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
    {
        eprintln!("failed to run tauri-build: {err}");
        std::process::exit(1);
    }
}
