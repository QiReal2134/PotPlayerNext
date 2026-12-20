use potplayer_next_core::{MediaItem, ScanResult, probe_file, scan_folder};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackOptions {
    #[serde(default = "default_seek", alias = "SeekSeconds")]
    pub seek_seconds: f64,
    #[serde(default = "default_true", alias = "HoldDoubleSpeed")]
    pub hold_double_speed: bool,
    #[serde(default, alias = "ShowPreviewControls")]
    pub show_preview_controls: bool,
    #[serde(default = "default_true", alias = "ExplorerPreviewEnabled")]
    pub explorer_preview_enabled: bool,
    #[serde(default, alias = "ExperimentalUiEnabled")]
    pub experimental_ui_enabled: bool,
    #[serde(default = "default_style", alias = "UiStyle")]
    pub ui_style: String,
    #[serde(default, alias = "ExperimentalThemeEnabled")]
    pub experimental_theme_enabled: bool,
    #[serde(default = "default_theme", alias = "ThemePreset")]
    pub theme_preset: String,
}

fn default_seek() -> f64 {
    1.5
}
fn default_true() -> bool {
    true
}
fn default_style() -> String {
    "workbench".to_string()
}
fn default_theme() -> String {
    "mist-cyan".to_string()
}

impl Default for PlaybackOptions {
    fn default() -> Self {
        Self {
            seek_seconds: 1.5,
            hold_double_speed: true,
            show_preview_controls: false,
            explorer_preview_enabled: true,
            experimental_ui_enabled: false,
            ui_style: default_style(),
            experimental_theme_enabled: false,
            theme_preset: default_theme(),
        }
    }
}

impl PlaybackOptions {
    fn normalized(mut self) -> Self {
        self.seek_seconds = if self.seek_seconds.is_finite() {
            self.seek_seconds.clamp(0.1, 120.0)
        } else {
            1.5
        };
        self.ui_style = match self.ui_style.trim().to_ascii_lowercase().as_str() {
            "compact" => "compact",
            "cinema" => "cinema",
            _ => "workbench",
        }
        .to_string();
        self.theme_preset = match self.theme_preset.trim().to_ascii_lowercase().as_str() {
            "linen-ivory" => "linen-ivory",
            "night-indigo" => "night-indigo",
            "basalt-gray" => "basalt-gray",
            "sunset-amber" => "sunset-amber",
            "plum-purple" => "plum-purple",
            _ => "mist-cyan",
        }
        .to_string();
        self
    }
}

fn settings_path() -> PathBuf {
    let base = std::env::var_os("LOCALAPPDATA")
        .filter(|v| !v.is_empty())
        .or_else(|| std::env::var_os("APPDATA").filter(|v| !v.is_empty()))
        .or_else(|| std::env::var_os("USERPROFILE").filter(|v| !v.is_empty()))
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));
    base.join("PotPlayerNext").join("settings.json")
}

mod launch;
mod media;
mod motion;
mod portable;
#[cfg(windows)]
mod wic;
use launch::{Launch, Request};
pub use media::raster;
use serde_json::Value;
use std::io::{self, Write};
use tauri::Manager;

async fn worker<T: Send + 'static>(
    job: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(job)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn scan_directory(app: tauri::AppHandle, folder: String) -> Result<ScanResult, String> {
    let dir = std::path::absolute(&folder).map_err(|e| e.to_string())?;
    let dir_for_scan = dir.clone();
    let res = worker(move || Ok(scan_folder(&dir_for_scan))).await?;
    if res.error.is_none() {
        app.asset_protocol_scope()
            .allow_directory(&dir, false)
            .map_err(|e| e.to_string())?;
    }
    Ok(res)
}

#[tauri::command]
async fn probe_media_file(
    app: tauri::AppHandle,
    path: String,
) -> Result<Option<MediaItem>, String> {
    let abs = std::path::absolute(&path).map_err(|e| e.to_string())?;
    let result = worker(move || {
        if fs::symlink_metadata(&abs).is_ok_and(|m| m.is_dir()) {
            return Ok(None);
        }
        let res = probe_file(&abs);
        if let Some(err) = res.error {
            return Err(err);
        }
        Ok(res.items.into_iter().next())
    })
    .await?;
    if let Some(item) = &result {
        app.asset_protocol_scope()
            .allow_file(Path::new(&item.path))
            .map_err(|e| e.to_string())?;
    }
    Ok(result)
}

fn read_options_unlocked(path: &Path) -> io::Result<PlaybackOptions> {
    match fs::read(path) {
        Ok(raw) => Ok(serde_json::from_slice::<PlaybackOptions>(&raw)?.normalized()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(PlaybackOptions::default()),
        Err(e) => Err(e),
    }
}

fn read_options(path: &Path) -> io::Result<PlaybackOptions> {
    let lock = fs::File::open(path.with_extension("lock")).ok();
    if let Some(file) = &lock {
        let _ = file.lock_shared();
    }
    read_options_unlocked(path)
}

fn update(path: &Path, patch: Value) -> io::Result<PlaybackOptions> {
    let dir = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
    fs::create_dir_all(dir)?;
    // Lock a stable sibling, not the file that is replaced by persist().
    let lock = fs::File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(path.with_extension("lock"))?;
    lock.lock()?;
    let mut current = serde_json::to_value(read_options_unlocked(path)?)?;
    for (key, val) in patch.as_object().ok_or(io::ErrorKind::InvalidInput)? {
        *current.get_mut(key).ok_or(io::ErrorKind::InvalidInput)? = val.clone();
    }
    let options = serde_json::from_value::<PlaybackOptions>(current)?.normalized();
    let mut temp = tempfile::NamedTempFile::new_in(dir)?;
    temp.write_all(&serde_json::to_vec_pretty(&options)?)?;
    temp.as_file().sync_all()?;
    let mut pending = temp;
    for attempt in 0..5 {
        match pending.persist(path) {
            Ok(_) => return Ok(options),
            Err(e)
                if attempt < 4
                    && matches!(
                        e.error.kind(),
                        io::ErrorKind::PermissionDenied | io::ErrorKind::WouldBlock
                    ) =>
            {
                pending = e.file;
                std::thread::sleep(std::time::Duration::from_millis(15));
            }
            Err(e) => return Err(e.error),
        }
    }
    Err(io::Error::new(
        io::ErrorKind::PermissionDenied,
        "Failed to persist settings",
    ))
}

#[tauri::command]
async fn load_settings_cmd() -> Result<PlaybackOptions, String> {
    worker(|| read_options(&settings_path()).map_err(|e| e.to_string())).await
}

#[tauri::command]
async fn save_settings_cmd(patch: Value) -> Result<PlaybackOptions, String> {
    worker(move || update(&settings_path(), patch).map_err(|e| e.to_string())).await
}

#[tauri::command]
fn open_default_apps() -> Result<(), String> {
    let system_root = std::env::var_os("SystemRoot")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .ok_or_else(|| "SystemRoot environment variable is missing or invalid".to_string())?;
    let explorer = system_root.join("explorer.exe");
    std::process::Command::new(explorer)
        .arg("ms-settings:defaultapps")
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn get_launch(request: tauri::State<'_, Request>) -> Value {
    serde_json::json!({
        "path": request.path,
        "quick": request.quick,
        "smokeMotion": std::env::var_os("PPN_SMOKE_MEDIA").is_some()
            && std::env::var_os("PPN_SMOKE_MOTION").is_some()
    })
}

#[tauri::command]
fn reveal(window: tauri::WebviewWindow) -> Result<(), String> {
    if std::env::var_os("PPN_SMOKE_MEDIA").is_some() {
        return Ok(());
    }
    window.show().map_err(|e| e.to_string())?;
    let _ = window.set_focus();
    Ok(())
}

#[tauri::command]
fn close_viewer(window: tauri::WebviewWindow) -> Result<(), String> {
    window.destroy().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_preview_mode(
    window: tauri::WebviewWindow,
    request: tauri::State<'_, Request>,
    enabled: bool,
) -> Result<(), String> {
    // A command-line --preview window is configured before the WebView starts.
    // The command is only needed for Space previews opened inside the main window.
    if request.quick {
        return Ok(());
    }
    window
        .set_decorations(!enabled)
        .map_err(|e| e.to_string())?;
    window
        .set_always_on_top(enabled)
        .map_err(|e| e.to_string())?;
    window.set_skip_taskbar(enabled).map_err(|e| e.to_string())
}

// Test-only completion signal: the parent checks this distinct exit code.
// No screenshots, registry writes, or injected keyboard events.
#[tauri::command]
fn media_ready(
    app: tauri::AppHandle,
    request: tauri::State<'_, Request>,
    path: String,
    dimensions: [u32; 2],
    audio_time: Option<f64>,
    quick: bool,
    fallback: bool,
) {
    let Ok(expect) = std::env::var("PPN_SMOKE_MEDIA") else {
        return;
    };
    let Some(input) = &request.path else { return };
    let [width, height] = dimensions;
    let decoded = if potplayer_next_core::media_kind(Path::new(&path)) == Some("audio") {
        audio_time.is_some_and(|t| t.is_finite() && t > 0.0)
            && matches!(expect.as_str(), "audio" | "any")
    } else {
        width > 0 && height > 0 && (expect == "any" || expect == format!("{width}x{height}"))
    };
    let matches = std::path::absolute(input).is_ok_and(|p| p == Path::new(&path))
        && quick == request.quick
        && decoded
        && (std::env::var_os("PPN_SMOKE_FALLBACK").is_none() || fallback);
    app.state::<media::Session>().clear();
    app.exit(if matches { 42 } else { 43 });
}

pub fn run() {
    let raw_args: Vec<String> = match std::env::args_os()
        .skip(1)
        .map(|a| a.into_string())
        .collect::<Result<Vec<_>, _>>()
    {
        Ok(args) => args,
        Err(_) => {
            eprintln!("Command-line arguments must be valid UTF-8");
            std::process::exit(2);
        }
    };
    let request = match launch::parse(&raw_args) {
        Ok(Launch::Window(request)) => request,
        Ok(Launch::Host(mode)) => {
            if mode == "--background"
                && !read_options(&settings_path())
                    .unwrap_or_default()
                    .explorer_preview_enabled
            {
                return;
            }
            if let Err(e) = launch::host(mode) {
                eprintln!("{e}");
                std::process::exit(1)
            }
            return;
        }
        Err(e) => {
            eprintln!("{e}");
            std::process::exit(2)
        }
    };
    let quick = request.quick;
    let initial_path = request.path.clone();
    // The WebView smoke suite checks its own decoding/IPC path. Native windows
    // are exercised separately by test-rune-preview.ps1.
    #[cfg(windows)]
    if quick
        && std::env::var_os("PPN_SMOKE_MEDIA").is_none()
        && let Some(path) = &initial_path
        && let Some(image) = media::quick_image(Path::new(path))
    {
        let (w, h) = image.dimensions();
        match potplayer_next_rune_preview::run(potplayer_next_rune_preview::Picture::from_rgba(
            w,
            h,
            image.into_raw(),
        )) {
            Ok(()) => return,
            Err(error) => eprintln!("Rune preview unavailable: {error}"),
        }
    }
    #[cfg(windows)]
    if quick
        && std::env::var_os("PPN_SMOKE_MEDIA").is_none()
        && let Some(path) = &initial_path
        && let Some(image) = media::quick_rune_image(Path::new(path))
    {
        match potplayer_next_rune_preview::run(image) {
            Ok(()) => return,
            Err(error) => eprintln!("Rune preview unavailable: {error}"),
        }
    }
    std::thread::spawn(media::cleanup_stale_temps);
    tauri::Builder::default()
        .manage(request)
        .manage(media::Session::default())
        .setup(move |app| {
            if let Some(raw) = &initial_path
                && let Ok(abs) = std::path::absolute(raw)
                && let Ok(meta) = fs::symlink_metadata(&abs)
            {
                if meta.is_dir() {
                    app.asset_protocol_scope()
                        .allow_directory(&abs, false)
                        .map_err(|e| std::io::Error::other(e.to_string()))?;
                } else if meta.is_file() && potplayer_next_core::media_kind(&abs).is_some() {
                    app.asset_protocol_scope()
                        .allow_file(&abs)
                        .map_err(|e| std::io::Error::other(e.to_string()))?;
                }
            }
            if quick {
                let win = app
                    .get_webview_window("main")
                    .ok_or("Missing main window")?;
                win.set_decorations(false)?;
                win.set_always_on_top(true)?;
                win.set_skip_taskbar(true)?;
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                window.state::<media::Session>().clear();
            }
        })
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            scan_directory,
            probe_media_file,
            load_settings_cmd,
            save_settings_cmd,
            open_default_apps,
            get_launch,
            media_ready,
            reveal,
            close_viewer,
            set_preview_mode,
            media::decode_image,
            motion::read_motion_range,
            media::prepare_video,
            media::release_video,
            launch::configure_preview
        ])
        .run(tauri::generate_context!())
        .expect("error while running PotPlayerNext Tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn preserves_legacy_opt_out_and_normalizes() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("settings.json");
        fs::write(
            &p,
            br#"{"ExperimentalUiEnabled":false,"UiStyle":"Cinema","SeekSeconds":2.5}"#,
        )
        .unwrap();
        let v = update(&p, json!({"holdDoubleSpeed":false})).unwrap();
        assert!(
            !v.experimental_ui_enabled && !v.experimental_theme_enabled && !v.hold_double_speed
        );
        assert_eq!(v.ui_style, "cinema");
        assert_eq!(v.seek_seconds, 2.5);
        assert_eq!(
            update(&p, json!({"seekSeconds":999})).unwrap().seek_seconds,
            120.
        );
    }
    #[test]
    fn competing_writers_merge_patches() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("settings.json");
        std::thread::scope(|scope| {
            for patch in [
                json!({"seekSeconds":10}),
                json!({"holdDoubleSpeed":false}),
                json!({"showPreviewControls":true}),
            ] {
                let p = &p;
                scope.spawn(move || {
                    for _ in 0..10 {
                        update(p, patch.clone()).unwrap();
                    }
                });
            }
        });
        let v = read_options(&p).unwrap();
        assert!(v.show_preview_controls && !v.hold_double_speed);
        assert_eq!(v.seek_seconds, 10.);
    }
    #[test]
    fn invalid_writes_preserve_last_good_bytes() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("settings.json");
        update(&p, json!({})).unwrap();
        let original = fs::read(&p).unwrap();
        assert!(update(&p, json!({"seekSeconds":"oops"})).is_err());
        assert_eq!(fs::read(&p).unwrap(), original);
        fs::write(&p, b"broken").unwrap();
        assert!(update(&p, json!({})).is_err());
        assert_eq!(fs::read(&p).unwrap(), b"broken");
    }
}
