//! The browser and WebView share the container parser. Never send the whole clip
//! over IPC: probing uses bounded ranges; playback gets a session-owned temp file.
use std::{
    fs::{self, File},
    io::{Read, Seek, SeekFrom, Write},
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
};
use tauri::Manager;
use tempfile::TempPath;

#[derive(Clone, Copy, serde::Deserialize)]
pub struct Clip {
    offset: u64,
    length: u64,
}

fn open_range(path: &Path, span: Clip, max: u64) -> Result<File, String> {
    if span.length == 0
        || span.length > max
        || !fs::symlink_metadata(path).is_ok_and(|m| m.is_file())
        || !path
            .extension()
            .and_then(|s| s.to_str())
            .is_some_and(|ext| {
                matches!(
                    ext.to_ascii_lowercase().as_str(),
                    "jpg" | "jpeg" | "jpe" | "jfif" | "heic" | "heif" | "avif" | "mov" | "mp4"
                )
            })
    {
        return Err("无效的实况文件或长度".into());
    }
    let mut file = File::open(path).map_err(|e| e.to_string())?;
    let size = file.metadata().map_err(|e| e.to_string())?.len();
    if span
        .offset
        .checked_add(span.length)
        .is_none_or(|end| end > size)
    {
        return Err("实况片段超出文件范围".into());
    }
    file.seek(SeekFrom::Start(span.offset))
        .map_err(|e| e.to_string())?;
    Ok(file)
}

#[tauri::command]
pub async fn read_motion_range(
    app: tauri::AppHandle,
    path: String,
    offset: u64,
    length: u64,
) -> Result<tauri::ipc::Response, String> {
    let path = std::path::absolute(path).map_err(|e| e.to_string())?;
    if !app.asset_protocol_scope().is_allowed(&path) {
        return Err("文件未在当前窗口打开".into());
    }
    super::worker(move || {
        let mut input = open_range(&path, Clip { offset, length }, 1 << 20)?;
        let mut data = vec![0; length as usize];
        input.read_exact(&mut data).map_err(|e| e.to_string())?;
        Ok(tauri::ipc::Response::new(data))
    })
    .await
}

pub fn extract(path: &Path, clip: Clip, cancel: &AtomicBool) -> Result<TempPath, String> {
    if potplayer_next_core::media_kind(path) != Some("image")
        || clip.offset == 0
        || clip.length < 24
    {
        return Err("无效的实况范围".into());
    }
    let mut input = open_range(path, clip, 128 << 20)?;
    let mut output = tempfile::Builder::new()
        .prefix("ppn-")
        .suffix(".mp4")
        .tempfile()
        .map_err(|e| e.to_string())?;
    let mut remaining = clip.length;
    let mut buffer = vec![0u8; 256 << 10];
    while remaining > 0 {
        if cancel.load(Ordering::Acquire) {
            return Err("已取消".into());
        }
        let count = buffer.len().min(remaining as usize);
        input
            .read_exact(&mut buffer[..count])
            .map_err(|e| e.to_string())?;
        if remaining == clip.length && &buffer[4..8] != b"ftyp" {
            return Err("实况片段已变化，请重新打开".into());
        }
        output
            .write_all(&buffer[..count])
            .map_err(|e| e.to_string())?;
        remaining -= count as u64;
    }
    Ok(output.into_temp_path())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn copies_exact_range_and_releases_it() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("实况.JPEG");
        let mut data = b"\xff\xd8\xff\xd9\0\0\0\x18ftypmp42".to_vec();
        data.resize(300_004, 1);
        data.extend_from_slice(b"SEFT");
        fs::write(&path, &data).unwrap();
        let clip = Clip {
            offset: 4,
            length: 300_000,
        };
        let cancel = AtomicBool::new(false);
        let file = extract(&path, clip, &cancel).unwrap();
        let name = file.to_path_buf();
        assert_eq!(&fs::read(&file).unwrap(), &data[4..300_004]);
        drop(file);
        assert!(!name.exists());
        for bad in [
            Clip { offset: 3, ..clip },
            Clip {
                offset: u64::MAX,
                ..clip
            },
            Clip {
                length: 300_005,
                ..clip
            },
            Clip {
                length: (128 << 20) + 1,
                ..clip
            },
        ] {
            assert!(extract(&path, bad, &cancel).is_err());
        }
        cancel.store(true, Ordering::Release);
        assert!(extract(&path, clip, &cancel).is_err());
        assert_eq!(fs::read(path).unwrap(), data);
    }
}
