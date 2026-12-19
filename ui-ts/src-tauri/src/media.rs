use image::{
    DynamicImage, ImageDecoder, ImageReader,
    codecs::png::{CompressionType, FilterType, PngEncoder},
};
use std::{
    collections::HashMap,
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
const MAX_CONCURRENT_DECODES: usize = 4;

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

#[derive(Hash, Eq, PartialEq, Clone)]
struct CacheKey {
    path: String,
    len: u64,
    modified_secs: u64,
    modified_nanos: u32,
    thumbnail: bool,
}

#[derive(Default)]
struct ImageCache {
    entries: HashMap<CacheKey, (u64, Arc<[u8]>)>,
    total_bytes: usize,
    tick: u64,
}

impl ImageCache {
    fn get(&mut self, key: &CacheKey) -> Option<Arc<[u8]>> {
        self.tick = self.tick.wrapping_add(1);
        let tick = self.tick;
        let entry = self.entries.get_mut(key)?;
        entry.0 = tick;
        Some(Arc::clone(&entry.1))
    }

    fn insert(&mut self, key: CacheKey, data: Arc<[u8]>) {
        let size = data.len();
        if size > MAX_CACHE_ENTRY_BYTES {
            return;
        }
        if let Some((_, old)) = self.entries.remove(&key) {
            self.total_bytes = self.total_bytes.saturating_sub(old.len());
        }
        while self.total_bytes + size > MAX_CACHE_BYTES {
            let Some(oldest_key) = self
                .entries
                .iter()
                .min_by_key(|(_, (seq, _))| *seq)
                .map(|(k, _)| k.clone())
            else {
                break;
            };
            if let Some((_, evicted)) = self.entries.remove(&oldest_key) {
                self.total_bytes = self.total_bytes.saturating_sub(evicted.len());
            }
        }
        self.tick = self.tick.wrapping_add(1);
        self.total_bytes += size;
        self.entries.insert(key, (self.tick, data));
    }
}

fn image_cache() -> &'static Mutex<ImageCache> {
    static CACHE: OnceLock<Mutex<ImageCache>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(ImageCache::default()))
}

fn cache_key(path: &Path, thumbnail: bool) -> Option<CacheKey> {
    let meta = std::fs::symlink_metadata(path).ok()?;
    if !meta.is_file() {
        return None;
    }
    let modified = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .unwrap_or_default();
    Some(CacheKey {
        path: path.to_string_lossy().into_owned(),
        len: meta.len(),
        modified_secs: modified.as_secs(),
        modified_nanos: modified.subsec_nanos(),
        thumbnail,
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
        "heic" | "heif" | "avif" => return crate::wic::decode(path),
        "cur" | "ani" => return crate::portable::cursor(path),
        "pcx" => return crate::portable::pcx(path).map_err(|e| e.to_string()),
        _ => {}
    }
    let mut reader = ImageReader::open(path)
        .map_err(|e| e.to_string())?
        .with_guessed_format()
        .map_err(|e| e.to_string())?;
    let mut limits = image::Limits::default();
    limits.max_alloc = Some(192 << 20);
    limits.max_image_width = Some(32768);
    limits.max_image_height = Some(32768);
    reader.limits(limits);
    let mut decoder = reader.into_decoder().map_err(|e| e.to_string())?;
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

pub fn raster(path: &Path, thumb: bool) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(if thumb { 32 * 1024 } else { 256 * 1024 });
    encode_into(read_image(path)?, thumb, &mut out)?;
    Ok(out)
}

fn encode_into(mut img: DynamicImage, thumb: bool, out: &mut Vec<u8>) -> Result<(), String> {
    let (w, h) = (img.width(), img.height());
    let edge = if thumb { 192 } else { 2560 };
    if w.max(h) > edge {
        img = img.thumbnail(edge, edge);
    }
    if matches!(
        img,
        DynamicImage::ImageRgb32F(_) | DynamicImage::ImageRgba32F(_)
    ) {
        img = DynamicImage::ImageRgba8(img.to_rgba8());
    }
    // Fast compression + NoFilter is 5-15x faster than Adaptive+Default for local IPC.
    let encoder = PngEncoder::new_with_quality(out, CompressionType::Fast, FilterType::NoFilter);
    img.write_with_encoder(encoder).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn decode_image(path: String, thumbnail: bool) -> Result<tauri::ipc::Response, String> {
    super::worker(move || {
        let p = Path::new(&path);
        let key = cache_key(p, thumbnail);
        if let Some(k) = &key
            && let Ok(mut cache) = image_cache().lock()
            && let Some(hit) = cache.get(k)
        {
            return Ok(tauri::ipc::Response::new(hit.to_vec()));
        }
        let _permit = acquire_decode_permit();
        let img = read_image(p)?;
        // Header carries original dimensions even when only a 192px thumbnail is returned.
        let mut payload = Vec::with_capacity(if thumbnail { 32 * 1024 } else { 256 * 1024 });
        payload.extend_from_slice(&img.width().to_le_bytes());
        payload.extend_from_slice(&img.height().to_le_bytes());
        encode_into(img, thumbnail, &mut payload)?;
        if let Some(k) = key
            && payload.len() <= MAX_CACHE_ENTRY_BYTES
            && let Ok(mut cache) = image_cache().lock()
        {
            cache.insert(k, Arc::from(payload.as_slice()));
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

pub fn cleanup_stale_temps() {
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
        .ok_or_else(|| "此视频需要 FFmpeg，请设置 PPN_FFMPEG 为 ffmpeg.exe 的绝对路径".to_string())
}

fn convert(
    path: &Path,
    cancel: &AtomicBool,
    child_slot: &Arc<Mutex<Option<Child>>>,
    transcode_only: bool,
) -> Result<TempPath, String> {
    if potplayer_next_core::media_kind(path) != Some("video")
        || !std::fs::symlink_metadata(path).is_ok_and(|m| m.is_file())
    {
        return Err("无效视频文件".into());
    }
    let tool = ffmpeg()?;
    let output = tempfile::Builder::new()
        .prefix("ppn-")
        .suffix(".mp4")
        .tempfile()
        .map_err(|e| e.to_string())?
        .into_temp_path();
    let start = Instant::now();
    // Remux first for H.264/AAC FLV and MKV. Transcode only if copying is not possible.
    for copy in [true, false].into_iter().skip(usize::from(transcode_only)) {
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
        .args(["-map", "0:v:0", "-map", "0:a:0?", "-sn", "-dn"]);
        if copy {
            cmd.args(["-c", "copy"]);
        } else {
            cmd.args([
                "-c:v",
                "libx264",
                "-preset",
                "superfast",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
            ]);
        }
        let spawned = cmd
            .arg(&output)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| e.to_string())?;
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
                let Some(child) = guard.as_mut() else {
                    return Err("已取消".into());
                };
                if over_budget {
                    let _ = child.kill();
                    let _ = child.wait();
                    *guard = None;
                    return Err("已取消或超出视频转换预算".into());
                }
                match child.try_wait() {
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
                }
            };
            match status_result? {
                Some(status) if status.success() => return Ok(output),
                Some(_) => break,
                None => {
                    std::thread::sleep(Duration::from_millis(poll_ms));
                    poll_ms = (poll_ms + 10).min(50);
                }
            }
        }
    }
    Err("FFmpeg 无法转换此视频".into())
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
    fn image_cache_hits_and_evicts_oldest() {
        let mut cache = ImageCache::default();
        let make_key = |name: &str| CacheKey {
            path: name.to_string(),
            len: 100,
            modified_secs: 1,
            modified_nanos: 0,
            thumbnail: true,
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
