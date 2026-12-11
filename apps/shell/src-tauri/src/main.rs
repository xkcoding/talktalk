//! talktalk desktop shell (Tauri 2).

mod channel;

fn main() {
    let _ = channel::paths::ControlPaths::resolve_default();
    if let Err(error) = tauri::Builder::default().run(tauri::generate_context!()) {
        eprintln!("talktalk shell failed to start: {error}");
        std::process::exit(1);
    }
}
