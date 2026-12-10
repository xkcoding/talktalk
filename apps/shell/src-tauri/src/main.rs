//! talktalk desktop shell. Skeleton only: opens the default window and nothing else
//! (AGENTS.md R1 — no product code before step 05).

fn main() {
    if let Err(error) = tauri::Builder::default().run(tauri::generate_context!()) {
        eprintln!("talktalk shell failed to start: {error}");
        std::process::exit(1);
    }
}
