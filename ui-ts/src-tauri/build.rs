fn main() {
    // Tauri watches the config, but the Windows resource also depends on the
    // contents of the ICO when only the artwork changes.
    println!("cargo:rerun-if-changed=icons/icon.ico");
    tauri_build::build();
}
