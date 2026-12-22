use image::{
    DynamicImage, ImageDecoder, ImageReader,
    codecs::png::{CompressionType, FilterType, PngEncoder},
};
use std::{
    collections::{BTreeSet, HashMap},
    io::Read,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        Arc, Condvar, Mutex, OnceLock,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::Manager;
use tempfile::TempPath;

const MAX_CACHE_BYTES: usize = 32 << 20;
const MAX_CACHE_ENTRY_BYTES: usize = 8 << 20;
const MAX_CACHE_ENTRIES: usize = 1024;
const MAX_CONCURRENT_DECODES: usize = 4;
const MAX_FFMPEG_DIAGNOSTICS_BYTES: usize = 64 << 10;

struct DecodeGate {
    active: Mutex<usize>,
    ready: Condvar,
}

struct DecodePermit(&'static DecodeGate);

impl Drop for DecodePermit {
    fn drop(&mut self) {
        let mut active = self.0.active.lock().unwrap_or_else(|e| e.into_inner());
        *active = active.saturating_sub(1);
        self.0.ready.notify_one();
    }
}

fn acquire_decode_permit() -> DecodePermit {
    static GATE: OnceLock<DecodeGate> = OnceLock::new();
    let gate = GATE.get_or_init(|| DecodeGate {
        active: Mutex::new(0),
        ready: Condvar::new(),
    });
    let mut active = gate.active.lock().unwrap_or_else(|e| e.into_inner());
    while *active >= MAX_CONCURRENT_DECODES {
        active = gate.ready.wait(active).unwrap_or_else(|e| e.into_inner());
    }
    *active += 1;
    DecodePermit(gate)
}

#[derive(Debug, Hash, Eq, PartialEq, Ord, PartialOrd, Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RasterSize {
    Thumbnail,
    Inspector,
    Viewer,
}

impl RasterSize {
    fn edge(self) -> u32 {
        match self {
            Self::Thumbnail => 192,
            Self::Inspector => 1280,
            Self::Viewer => 2560,
        }
    }
}

#[derive(Hash, Eq, PartialEq, Ord, PartialOrd, Clone)]
struct CacheKey {
    path: PathBuf,
    len: u64,
    modified_secs: u64,
    modified_nanos: u32,
    size: RasterSize,
}

#[derive(Default)]
struct ImageCache {
    entries: HashMap<CacheKey, (u64, Arc<[u8]>)>,
    order: BTreeSet<(u64, CacheKey)>,
    total_bytes: usize,
    tick: u64,
}

impl ImageCache {
    fn get(&mut self, key: &CacheKey) -> Option<Arc<[u8]>> {
        self.tick = self.tick.wrapping_add(1);
        let tick = self.tick;
        let (old_tick, data) = {
            let entry = self.entries.get_mut(key)?;
            let old_tick = entry.0;
            entry.0 = tick;
            (old_tick, Arc::clone(&entry.1))
        };
        self.order.remove(&(old_tick, key.clone()));
        self.order.insert((tick, key.clone()));
        Some(data)
    }

    fn insert(&mut self, key: CacheKey, data: Arc<[u8]>) {
        let size = data.len();
        if size > MAX_CACHE_ENTRY_BYTES {
            return;
        }
        if let Some((old_tick, old)) = self.entries.remove(&key) {
            self.order.remove(&(old_tick, key.clone()));
            self.total_bytes = self.total_bytes.saturating_sub(old.len());
        }
        while self.total_bytes + size > MAX_CACHE_BYTES || self.entries.len() >= MAX_CACHE_ENTRIES {
            let Some((_, oldest_key)) = self.order.pop_first() else {
                break;
            };
            if let Some((_, evicted)) = self.entries.remove(&oldest_key) {
                self.total_bytes = self.total_bytes.saturating_sub(evicted.len());
            }
        }
        self.tick = self.tick.wrapping_add(1);
        self.total_bytes += size;
        self.order.insert((self.tick, key.clone()));
        self.entries.insert(key, (self.tick, data));
    }
}

fn image_cache() -> &'static Mutex<ImageCache> {
    static CACHE: OnceLock<Mutex<ImageCache>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(ImageCache::default()))
}

fn cache_key(path: &Path, size: RasterSize) -> Option<CacheKey> {
    let meta = std::fs::symlink_metadata(path).ok()?;
    if !meta.is_file() {
        return None;
    }
    let modified = meta.modified().ok()?.duration_since(UNIX_EPOCH).ok()?;
    Some(CacheKey {
        path: path.canonicalize().unwrap_or_else(|_| path.to_path_buf()),
        len: meta.len(),
        modified_secs: modified.as_secs(),
        modified_nanos: modified.subsec_nanos(),
        size,
    })
}

fn read_image(path: &Path) -> Result<DynamicImage, String> {
    if potplayer_next_core::media_kind(path) != Some("image") {
        return Err("Not an image".into());
    }
    if !std::fs::symlink_metadata(path).is_ok_and(|m| m.is_file()) {
        return Err("Path is not a file".into());
    }
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    match ext.as_str() {
        #[cfg(windows)]
        _ if potplayer_next_core::is_platform_image(&ext) => return crate::wic::decode(path),
        "cur" | "ani" => return crate::portable::cursor(path),
        "pcx" => return crate::portable::pcx(path).map_err(|e| e.to_string()),
        _ => {}
    }
    let mut reader = ImageReader::open(path)
        .map_err(|e| e.to_string())?
        .with_guessed_format()
        .map_err(|e| e.to_string())?;
    reader.limits(image_limits());
    decode_pixels(reader.into_decoder().map_err(|e| e.to_string())?)
}

fn image_limits() -> image::Limits {
    let mut limits = image::Limits::default();
    limits.max_alloc = Some(192 << 20);
    limits.max_image_width = Some(32768);
    limits.max_image_height = Some(32768);
    limits
}

fn decode_pixels(mut decoder: impl ImageDecoder) -> Result<DynamicImage, String> {
    let (w, h) = decoder.dimensions();
    if u64::from(w) * u64::from(h) > 40_000_000 || decoder.total_bytes() > 192 << 20 {
        return Err("图片超过解码预算".into());
    }
    let orientation = decoder.orientation().ok();
    let mut img = DynamicImage::from_decoder(decoder).map_err(|e| e.to_string())?;
    if let Some(o) = orientation {
        img.apply_orientation(o)
    }
    Ok(img)
}

/// Keep animated, live, oversized and unrecognized files on the full viewer.
#[cfg(windows)]
pub fn quick_image(path: &Path) -> Option<image::RgbaImage> {
    use image::{ImageFormat, codecs::png::PngDecoder};
    use potplayer_next_rune_preview::MAX_SIDE;

    let format = ImageFormat::from_path(path).ok()?;
    if !matches!(
        format,
        ImageFormat::Png | ImageFormat::Bmp | ImageFormat::Qoi
    ) || !std::fs::symlink_metadata(path).ok()?.is_file()
    {
        return None;
    }
    let mut limits = image_limits();
    limits.max_image_width = Some(MAX_SIDE);
    limits.max_image_height = Some(MAX_SIDE);
    let mut reader = ImageReader::open(path).ok()?.with_guessed_format().ok()?;
    if reader.format() != Some(format) {
        return None;
    }
    let img = if format == ImageFormat::Png {
        let decoder = PngDecoder::with_limits(reader.into_inner(), limits).ok()?;
        if decoder.is_apng().ok()? {
            return None;
        }
        decode_pixels(decoder).ok()?
    } else {
        reader.limits(limits);
        decode_pixels(reader.into_decoder().ok()?).ok()?
    };
    Some(img.into_rgba8())
}

/// Route Rune-native formats through the same bounded decoder used by the
/// standalone preview window. JPEG is admitted only when it is not a live
/// photo; companion clips and non-standard JPEG tails stay on the compatible
/// viewer path.
#[cfg(windows)]
pub fn quick_rune_image(path: &Path) -> Option<potplayer_next_rune_preview::Picture> {
    let format = image::ImageFormat::from_path(path).ok()?;
    if !std::fs::symlink_metadata(path).ok()?.is_file() {
        return None;
    }
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    if !matches!(
        ext.as_str(),
        "jpg" | "jpeg" | "jpe" | "jfif" | "gif" | "webp" | "png"
    ) {
        return None;
    }
    if matches!(format, image::ImageFormat::Jpeg) {
        let mut companion = path.to_path_buf();
        for extension in ["mov", "mp4"] {
            companion.set_extension(extension);
            if companion.try_exists().ok()? {
                return None;
            }
        }
        let mut tail = [0u8; 2];
        let mut file = std::fs::File::open(path).ok()?;
        use std::io::{Read, Seek, SeekFrom};
        file.seek(SeekFrom::End(-2)).ok()?;
        file.read_exact(&mut tail).ok()?;
        if tail != [0xff, 0xd9] {
            return None;
        }
    }
    potplayer_next_rune_preview::load_file(path).ok()
}

pub fn raster(path: &Path, thumb: bool) -> Result<Vec<u8>, String> {
    let size = if thumb {
        RasterSize::Thumbnail
    } else {
        RasterSize::Viewer
    };
    render_raster(path, size, false)
}

fn sized_image(path: &Path, size: RasterSize) -> Result<(DynamicImage, u32, u32), String> {
    // WIC can downsample JPEG during decode. Keep full viewer decoding, budget
    // checks, exotic formats and fallback handling on the regular path.
    #[cfg(windows)]
    if size != RasterSize::Viewer
        && path
            .extension()
            .and_then(|x| x.to_str())
            .is_some_and(|ext| {
                matches!(
                    ext.to_ascii_lowercase().as_str(),
                    "jpg" | "jpeg" | "jfif" | "jpe"
                )
            })
        && std::fs::symlink_metadata(path).is_ok_and(|meta| meta.is_file())
        && let Ok(scaled) = crate::wic::scaled_jpeg(path, size.edge())
    {
        return Ok(scaled);
    }
    let mut img = read_image(path)?;
    let (w, h) = (img.width(), img.height());
    let edge = size.edge();
    if w.max(h) > edge {
        img = img.thumbnail(edge, edge);
    }
    Ok((img, w, h))
}

fn render_raster(path: &Path, size: RasterSize, with_header: bool) -> Result<Vec<u8>, String> {
    let (mut img, w, h) = sized_image(path, size)?;
    let mut out = Vec::with_capacity(if size == RasterSize::Thumbnail {
        32 << 10
    } else {
        256 << 10
    });
    if with_header {
        // Never expose the dimensions of a scaled intermediate as the original size.
        out.extend_from_slice(&w.to_le_bytes());
        out.extend_from_slice(&h.to_le_bytes());
    }
    if matches!(
        img,
        DynamicImage::ImageRgb32F(_) | DynamicImage::ImageRgba32F(_)
    ) {
        img = DynamicImage::ImageRgba8(img.to_rgba8());
    }
    // Fast compression + NoFilter is 5-15x faster than Adaptive+Default for local IPC.
    let encoder =
        PngEncoder::new_with_quality(&mut out, CompressionType::Fast, FilterType::NoFilter);
    img.write_with_encoder(encoder).map_err(|e| e.to_string())?;
    Ok(out)
}

#[tauri::command]
pub async fn decode_image(
    app: tauri::AppHandle,
    path: String,
    size: RasterSize,
) -> Result<tauri::ipc::Response, String> {
    let path = std::path::absolute(path).map_err(|e| e.to_string())?;
    if !app.asset_protocol_scope().is_allowed(&path) {
        return Err("文件未在当前窗口打开".into());
    }
    super::worker(move || {
        let p = path.as_path();
        let key = cache_key(p, size);
        let hit = key.as_ref().and_then(|k| image_cache().lock().ok()?.get(k));
        // Copy IPC bytes outside the shared LRU lock.
        if let Some(hit) = hit {
            return Ok(tauri::ipc::Response::new(hit.to_vec()));
        }
        let _permit = acquire_decode_permit();
        let payload = render_raster(p, size, true)?;
        if let Some(k) = key
            && payload.len() <= MAX_CACHE_ENTRY_BYTES
        {
            let data = Arc::from(payload.as_slice());
            if let Ok(mut cache) = image_cache().lock() {
                cache.insert(k, data);
            }
        }
        Ok(tauri::ipc::Response::new(payload))
    })
    .await
}

// One fallback per viewer. Cancel on navigation, and keep the file alive only while in use.
#[derive(Default)]
pub struct Session(Mutex<Option<Job>>);
impl Session {
    pub fn clear(&self) {
        let old = self.0.lock().ok().and_then(|mut state| state.take());
        if let Some(job) = old {
            job.retire();
        }
    }
}
struct Job {
    id: u32,
    cancel: Arc<AtomicBool>,
    child: Arc<Mutex<Option<Child>>>,
    file: Option<TempPath>,
}
impl Job {
    fn retire(self) {
        self.cancel.store(true, Ordering::Release);
        // Completed jobs have no child left. Unlink their TempPath now, before
        // the process can exit. Only cancelling a live converter may block.
        if self.file.is_none() {
            std::thread::spawn(move || drop(self));
        }
    }
}
impl Drop for Job {
    fn drop(&mut self) {
        self.cancel.store(true, Ordering::Release);
        if let Ok(mut slot) = self.child.lock()
            && let Some(mut child) = slot.take()
        {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

fn cleanup_stale_temps() {
    let cutoff = Duration::from_secs(3600);
    let now = SystemTime::now();
    let Ok(entries) = std::fs::read_dir(std::env::temp_dir()) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        if !name.starts_with("ppn-") || !name.ends_with(".mp4") {
            continue;
        }
        if let Ok(meta) = entry.metadata()
            && meta.is_file()
            && meta
                .modified()
                .ok()
                .and_then(|m| now.duration_since(m).ok())
                .is_some_and(|age| age > cutoff)
        {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

fn ffmpeg() -> Result<PathBuf, String> {
    let path = std::env::var_os("PPN_FFMPEG")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| {
            std::env::current_exe()
                .ok()
                .map(|exe| exe.with_file_name("ffmpeg.exe"))
        });
    path.filter(|p| p.is_absolute() && p.is_file())
        .ok_or_else(|| "此文件需要 FFmpeg，请设置 PPN_FFMPEG 为 ffmpeg.exe 的绝对路径".to_string())
}

fn drain_ffmpeg_stderr(stderr: std::process::ChildStderr) -> std::thread::JoinHandle<Vec<u8>> {
    std::thread::spawn(move || {
        let mut stderr = stderr;
        let mut output = Vec::with_capacity(MAX_FFMPEG_DIAGNOSTICS_BYTES);
        let mut buffer = [0u8; 4096];
        loop {
            match stderr.read(&mut buffer) {
                Ok(0) | Err(_) => break,
                Ok(count) => {
                    let remaining = MAX_FFMPEG_DIAGNOSTICS_BYTES.saturating_sub(output.len());
                    output.extend_from_slice(&buffer[..count.min(remaining)]);
                }
            }
        }
        output
    })
}

fn join_ffmpeg_stderr(reader: Option<std::thread::JoinHandle<Vec<u8>>>) -> String {
    reader
        .and_then(|reader| reader.join().ok())
        .map(|bytes| String::from_utf8_lossy(&bytes).trim().to_string())
        .unwrap_or_default()
}

#[cfg(windows)]
fn wait_for_converter(process: &std::os::windows::io::OwnedHandle) -> bool {
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::{
        Foundation::{HANDLE, WAIT_FAILED},
        System::Threading::WaitForSingleObject,
    };
    // SAFETY: the duplicate handle stays alive for the entire wait. Cancellation
    // can close the Child on another thread without invalidating this handle.
    // Wake on process exit or after 50 ms to recheck the time and byte limits.
    unsafe { WaitForSingleObject(HANDLE(process.as_raw_handle()), 50) != WAIT_FAILED }
}

fn convert(
    path: &Path,
    cancel: &AtomicBool,
    child_slot: &Arc<Mutex<Option<Child>>>,
    transcode_only: bool,
) -> Result<TempPath, String> {
    let kind = potplayer_next_core::media_kind(path);
    if !matches!(kind, Some("video" | "audio"))
        || !std::fs::symlink_metadata(path).is_ok_and(|m| m.is_file())
    {
        return Err("无效的音视频文件".into());
    }
    let audio = kind == Some("audio");
    let tool = ffmpeg()?;
    let output = tempfile::Builder::new()
        .prefix("ppn-")
        .suffix(".mp4")
        .tempfile()
        .map_err(|e| e.to_string())?
        .into_temp_path();
    let start = Instant::now();
    // Remux first for H.264/AAC FLV and MKV. Transcode only if copying is not possible.
    let mut last_diagnostic = None;
    for copy in [true, false]
        .into_iter()
        .skip(usize::from(audio || transcode_only))
    {
        if cancel.load(Ordering::Acquire) {
            return Err("已取消".into());
        }
        let mut cmd = Command::new(&tool);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        let mut input = std::ffi::OsString::from("file:");
        input.push(path);
        cmd.args([
            "-nostdin",
            "-v",
            "error",
            "-y",
            "-protocol_whitelist",
            "file",
            "-i",
        ])
        .arg(input)
        .args(["-sn", "-dn"]);
        if audio {
            // Do not select attached artwork as a video stream. Normalize high-rate sources for AAC.
            cmd.args([
                "-map", "0:a:0", "-vn", "-ac", "2", "-ar", "48000", "-c:a", "aac", "-b:a", "192k",
            ]);
        } else {
            // MOD may be either camcorder video or a tracker module.
            let video = if path
                .extension()
                .is_some_and(|s| s.eq_ignore_ascii_case("mod"))
            {
                "0:v:0?"
            } else {
                "0:v:0"
            };
            cmd.args(["-map", video, "-map", "0:a:0?"]);
            if copy {
                cmd.args(["-c", "copy"]);
            } else {
                cmd.args([
                    "-c:v",
                    "libx264",
                    "-preset",
                    "superfast",
                    "-vf",
                    "pad=ceil(iw/2)*2:ceil(ih/2)*2",
                    "-pix_fmt",
                    "yuv420p",
                    "-c:a",
                    "aac",
                ]);
            }
        }
        let mut spawned = cmd
            .arg(&output)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| e.to_string())?;
        let mut stderr_reader = spawned.stderr.take().map(drain_ffmpeg_stderr);
        #[cfg(windows)]
        let completion = {
            use std::os::windows::io::AsHandle;
            spawned.as_handle().try_clone_to_owned().ok()
        };
        {
            let mut guard = child_slot.lock().unwrap_or_else(|e| e.into_inner());
            *guard = Some(spawned);
        }
        let mut poll_ms = 10u64;
        loop {
            let over_budget = cancel.load(Ordering::Acquire)
                || start.elapsed() > Duration::from_secs(120)
                || std::fs::metadata(&output).is_ok_and(|m| m.len() > 2_000_000_000);
            let status_result = {
                let mut guard = child_slot.lock().unwrap_or_else(|e| e.into_inner());
                match guard.as_mut() {
                    None => Err("已取消".into()),
                    Some(child) if over_budget => {
                        let _ = child.kill();
                        let _ = child.wait();
                        *guard = None;
                        Err("已取消或超出音视频转换预算".into())
                    }
                    Some(child) => match child.try_wait() {
                        Ok(Some(status)) => {
                            *guard = None;
                            Ok(Some(status))
                        }
                        Ok(None) => Ok(None),
                        Err(e) => {
                            let _ = child.kill();
                            let _ = child.wait();
                            *guard = None;
                            Err(e.to_string())
                        }
                    },
                }
            };
            match status_result {
                Err(error) => {
                    let _ = join_ffmpeg_stderr(stderr_reader.take());
                    return Err(error);
                }
                Ok(Some(status)) if status.success() => {
                    let _ = join_ffmpeg_stderr(stderr_reader.take());
                    return Ok(output);
                }
                Ok(Some(_)) => {
                    let diagnostic = join_ffmpeg_stderr(stderr_reader.take());
                    if !diagnostic.is_empty() {
                        last_diagnostic = Some(diagnostic);
                    }
                    break;
                }
                Ok(None) => {
                    #[cfg(windows)]
                    if completion.as_ref().is_some_and(wait_for_converter) {
                        continue;
                    }
                    std::thread::sleep(Duration::from_millis(poll_ms));
                    poll_ms = (poll_ms + 10).min(50);
                }
            }
        }
    }
    if let Some(diagnostic) = last_diagnostic {
        eprintln!("FFmpeg conversion failed: {diagnostic}");
    }
    Err("FFmpeg 无法转换此音视频文件".into())
}

#[tauri::command]
pub async fn prepare_video(
    app: tauri::AppHandle,
    path: String,
    id: u32,
    clip: Option<crate::motion::Clip>,
    transcode: Option<bool>,
    session: tauri::State<'_, Session>,
) -> Result<String, String> {
    let abs = std::path::absolute(&path).map_err(|e| e.to_string())?;
    if !app.asset_protocol_scope().is_allowed(&abs) {
        return Err("文件未在当前窗口打开".into());
    }
    // Opening a photo or natively playable movie should not scan the temp directory.
    static CLEANUP: std::sync::Once = std::sync::Once::new();
    CLEANUP.call_once(|| {
        let _ = std::thread::Builder::new().spawn(cleanup_stale_temps);
    });
    let cancel = Arc::new(AtomicBool::new(false));
    let child = Arc::new(Mutex::new(None));
    let old = {
        let mut state = session.0.lock().map_err(|e| e.to_string())?;
        state.replace(Job {
            id,
            cancel: cancel.clone(),
            child: child.clone(),
            file: None,
        })
    };
    if let Some(job) = old {
        job.retire();
    }
    let file = super::worker(move || {
        let transcode = transcode.unwrap_or(false);
        if let Some(clip) = clip {
            let extracted = crate::motion::extract(&abs, clip, &cancel)?;
            if !transcode {
                return Ok(extracted);
            }
            return convert(&extracted, &cancel, &child, true);
        }
        convert(&abs, &cancel, &child, transcode)
    })
    .await?;
    let mut state = session.0.lock().map_err(|e| e.to_string())?;
    let job = state.as_mut().filter(|j| j.id == id).ok_or("已取消")?;
    app.asset_protocol_scope()
        .allow_file(&*file)
        .map_err(|e| e.to_string())?;
    let path = file.to_string_lossy().into_owned();
    job.file = Some(file);
    Ok(path)
}
#[tauri::command]
pub fn release_video(id: u32, session: tauri::State<'_, Session>) {
    let old = session.0.lock().ok().and_then(|mut state| {
        if state.as_ref().is_some_and(|j| j.id == id) {
            state.take()
        } else {
            None
        }
    });
    if let Some(job) = old {
        job.retire();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn quick_image_returns_full_rgba_or_defers_to_the_viewer() {
        let root = tempfile::tempdir().unwrap();
        let img = image::RgbImage::from_pixel(8, 4, image::Rgb([26, 120, 222]));
        for ext in ["PNG", "bmp", "qoi"] {
            let path = root.path().join(format!("快捷 预览.{ext}"));
            img.save(&path).unwrap();
            let pixels = quick_image(&path).unwrap();
            assert_eq!(pixels.dimensions(), (8, 4));
            assert_eq!(pixels.get_pixel(0, 0).0, [26, 120, 222, 255]);
        }
        let jpeg = root.path().join("live.jpg");
        img.save(&jpeg).unwrap();
        assert!(quick_image(&jpeg).is_none());
        let path = root.path().join("bad.png");
        std::fs::copy(jpeg, &path).unwrap();
        assert!(quick_image(&path).is_none());
        std::fs::write(&path, b"broken").unwrap();
        assert!(quick_image(&path).is_none());
        image::RgbImage::new(potplayer_next_rune_preview::MAX_SIDE + 1, 1)
            .save(&path)
            .unwrap();
        assert!(quick_image(&path).is_none());
    }

    #[cfg(windows)]
    #[test]
    fn quick_image_never_flattens_apng() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("animated.png");
        let mut encoder = png::Encoder::new(std::fs::File::create(&path).unwrap(), 1, 1);
        encoder.set_animated(2, 0).unwrap();
        let mut writer = encoder.write_header().unwrap();
        writer.write_image_data(&[0]).unwrap();
        writer.write_image_data(&[255]).unwrap();
        writer.finish().unwrap();
        assert!(read_image(&path).is_ok());
        assert!(quick_image(&path).is_none());
    }

    #[cfg(windows)]
    #[test]
    fn rune_preview_decodes_jpeg_and_keeps_apng_frames() {
        let root = tempfile::tempdir().unwrap();
        let jpeg = root.path().join("普通.jpg");
        image::RgbImage::from_pixel(8, 4, image::Rgb([26, 120, 222]))
            .save(&jpeg)
            .unwrap();
        let picture = quick_rune_image(&jpeg).expect("static JPEG should use Rune");
        assert_eq!(picture.frame_count(), 1);
        assert!(!picture.is_animated());

        let apng = root.path().join("动画.png");
        let mut encoder = png::Encoder::new(std::fs::File::create(&apng).unwrap(), 1, 1);
        encoder.set_animated(2, 0).unwrap();
        let mut writer = encoder.write_header().unwrap();
        writer.write_image_data(&[0]).unwrap();
        writer.write_image_data(&[255]).unwrap();
        writer.finish().unwrap();
        let picture = quick_rune_image(&apng).expect("APNG should use Rune");
        assert!(picture.is_animated());
        assert_eq!(picture.frame_count(), 2);
    }

    #[test]
    fn clearing_completed_session_removes_clip_before_returning() {
        let file = tempfile::NamedTempFile::new().unwrap().into_temp_path();
        let path = file.to_path_buf();
        let session = Session(Mutex::new(Some(Job {
            id: 1,
            cancel: Arc::new(AtomicBool::new(false)),
            child: Arc::new(Mutex::new(None)),
            file: Some(file),
        })));
        assert!(path.exists());
        session.clear();
        assert!(!path.exists());
    }

    #[test]
    fn portable_raster_roundtrip() {
        let root = tempfile::tempdir().unwrap();
        for ext in ["qoi", "tga", "ppm", "png", "tiff"] {
            let path = root.path().join(format!("你好.{ext}"));
            image::RgbImage::from_pixel(480, 240, image::Rgb([26, 120, 222]))
                .save(&path)
                .unwrap();
            for thumb in [false, true] {
                let png = raster(&path, thumb).unwrap();
                let decoded = image::load_from_memory(&png).unwrap().to_rgb8();
                assert_eq!(
                    decoded.dimensions(),
                    if thumb { (192, 96) } else { (480, 240) }
                );
                assert_eq!(decoded.get_pixel(0, 0).0, [26, 120, 222]);
            }
        }
    }

    #[test]
    fn inspector_preserves_orientation_dimensions_and_distinct_cache_keys() {
        let root = tempfile::tempdir().unwrap();
        for ext in ["jpg", "png"] {
            let path = root.path().join(format!("预览-中文-#.{ext}"));
            image::RgbImage::from_pixel(1600, 800, image::Rgb([26, 120, 222]))
                .save(&path)
                .unwrap();
            let mut cache = ImageCache::default();
            for (size, expected) in [
                (RasterSize::Thumbnail, (192, 96)),
                (RasterSize::Inspector, (1280, 640)),
                (RasterSize::Viewer, (1600, 800)),
            ] {
                let key = cache_key(&path, size).unwrap();
                assert!(cache.get(&key).is_none());
                let payload = render_raster(&path, size, true).unwrap();
                assert_eq!(payload[0..4], 1600u32.to_le_bytes());
                assert_eq!(payload[4..8], 800u32.to_le_bytes());
                let decoded = image::load_from_memory(&payload[8..]).unwrap().to_rgb8();
                assert_eq!(decoded.dimensions(), expected);
                assert!(decoded.get_pixel(0, 0)[2] > 210);
                cache.insert(key, Arc::from(payload));
            }
            std::fs::write(&path, b"new bytes").unwrap();
            assert!(
                cache
                    .get(&cache_key(&path, RasterSize::Inspector).unwrap())
                    .is_none()
            );
        }
    }

    #[test]
    fn tiny_entries_respect_the_lru_count_limit() {
        let mut cache = ImageCache::default();
        let key = |id: usize| CacheKey {
            path: format!("{id}.png").into(),
            len: 5,
            modified_secs: 1,
            modified_nanos: 0,
            size: RasterSize::Thumbnail,
        };
        for i in 0..MAX_CACHE_ENTRIES {
            cache.insert(key(i), Arc::from([0u8; 8]));
        }
        assert!(cache.get(&key(0)).is_some());
        cache.insert(key(MAX_CACHE_ENTRIES), Arc::from([1u8; 8]));
        assert!(cache.get(&key(1)).is_none());
        assert_eq!(cache.order.len(), MAX_CACHE_ENTRIES);
        assert_eq!(cache.total_bytes, MAX_CACHE_ENTRIES * 8);
    }
    #[test]
    fn right_origin_tga_is_not_mirrored_twice() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("origin.tga");
        let mut header = [0u8; 18];
        header[2] = 2;
        header[12] = 2;
        header[14] = 1;
        header[16] = 24;
        header[17] = 0x10;
        let mut data = header.to_vec();
        data.extend_from_slice(&[255, 0, 0, 0, 0, 255]);
        std::fs::write(&path, data).unwrap();
        let img = read_image(&path).unwrap().to_rgb8();
        assert_eq!(img.get_pixel(0, 0).0, [255, 0, 0]);
    }

    #[test]
    fn extended_images_render_real_pixels_and_thumbnails() {
        let root = tempfile::tempdir().unwrap();
        let check = |path: &Path, size| {
            for thumb in [true, false] {
                let png = raster(path, thumb).unwrap_or_else(|e| panic!("{path:?}: {e}"));
                let img = image::load_from_memory_with_format(&png, image::ImageFormat::Png)
                    .unwrap()
                    .to_rgba8();
                assert_eq!(img.dimensions(), size);
                assert_eq!(img.get_pixel(0, 0).0, [255, 0, 0, 255]);
            }
        };
        for ext in ["exr", "hdr"] {
            let path = root.path().join(format!("红.{ext}"));
            image::Rgb32FImage::from_pixel(8, 3, image::Rgb([1., 0., 0.]))
                .save(&path)
                .unwrap();
            check(&path, (8, 3));
        }
        let path = root.path().join("pixel.farbfeld");
        std::fs::write(
            &path,
            b"farbfeld\0\0\0\x01\0\0\0\x01\xff\xff\0\0\0\0\xff\xff",
        )
        .unwrap();
        check(&path, (1, 1));

        // One 4x4 DXT1 block with RGB565 endpoint 0 set to red and all indices zero.
        let path = root.path().join("block.dds");
        let mut dds = [0u8; 136];
        dds[..4].copy_from_slice(b"DDS ");
        for (offset, value) in [
            (4, 124u32),
            (8, 0x81007),
            (12, 4),
            (16, 4),
            (20, 8),
            (76, 32),
            (80, 4),
            (108, 0x1000),
        ] {
            dds[offset..offset + 4].copy_from_slice(&value.to_le_bytes());
        }
        dds[84..88].copy_from_slice(b"DXT1");
        dds[128..130].copy_from_slice(&0xf800u16.to_le_bytes());
        std::fs::write(&path, dds).unwrap();
        check(&path, (4, 4));
    }

    #[test]
    fn image_cache_hits_and_evicts_oldest() {
        let mut cache = ImageCache::default();
        let make_key = |name: &str| CacheKey {
            path: name.into(),
            len: 100,
            modified_secs: 1,
            modified_nanos: 0,
            size: RasterSize::Thumbnail,
        };
        let k1 = make_key("a.png");
        let k2 = make_key("b.png");
        cache.insert(k1.clone(), Arc::from(&[1u8, 2, 3][..]));
        cache.insert(k2.clone(), Arc::from(&[4u8, 5, 6, 7][..]));
        assert_eq!(cache.total_bytes, 7);
        assert_eq!(&*cache.get(&k1).unwrap(), &[1, 2, 3]);
        // Updating existing key adjusts total_bytes without double-counting.
        cache.insert(k2.clone(), Arc::from(&[8u8, 9][..]));
        assert_eq!(cache.total_bytes, 5);
        assert_eq!(&*cache.get(&k2).unwrap(), &[8, 9]);
    }

    #[test]
    fn malformed_image_returns_error() {
        let root = tempfile::tempdir().unwrap();
        let p = root.path().join("broken.tga");
        std::fs::write(&p, b"bad").unwrap();
        assert!(raster(&p, false).is_err());
    }
    #[test]
    #[ignore = "requires explicit local FFmpeg with AAC encoder"]
    fn real_audio() {
        let root = tempfile::tempdir().unwrap();
        for ext in ["aiff", "caf", "ac3"] {
            let path = root.path().join(format!("音频.{ext}"));
            assert!(
                Command::new(ffmpeg().unwrap())
                    .args([
                        "-nostdin",
                        "-v",
                        "error",
                        "-f",
                        "lavfi",
                        "-i",
                        "sine=duration=0.25"
                    ])
                    .arg(&path)
                    .status()
                    .unwrap()
                    .success()
            );
            let file = convert(
                &path,
                &AtomicBool::new(false),
                &Arc::new(Mutex::new(None)),
                false,
            )
            .unwrap();
            let output = Command::new(ffmpeg().unwrap())
                .args(["-nostdin", "-v", "error", "-i"])
                .arg(&file)
                .args(["-map", "0:a:0", "-f", "s16le", "-"])
                .output()
                .unwrap();
            assert!(output.status.success());
            assert!(output.stdout.len() >= 40_000 && output.stdout.iter().any(|&b| b != 0));
        }
    }

    #[test]
    #[ignore = "requires explicit local FFmpeg and video fixture"]
    fn real_video() {
        let file = convert(
            Path::new(&std::env::var("PPN_VIDEO_FIXTURE").unwrap()),
            &AtomicBool::new(false),
            &Arc::new(Mutex::new(None)),
            false,
        )
        .unwrap();
        let bytes = std::fs::read(&file).unwrap();
        assert_eq!(&bytes[4..8], b"ftyp");
        assert!(
            Command::new(ffmpeg().unwrap())
                .args(["-nostdin", "-v", "error", "-i"])
                .arg(&file)
                .args(["-frames:v", "1", "-f", "null", "-"])
                .status()
                .unwrap()
                .success()
        );
    }
}
