//! Adapters for planar PCX and static Windows cursor frames.
use image::{DynamicImage, ImageFormat, ImageReader, RgbaImage};
use std::{
    fs::File,
    io::{self, Cursor, Read},
    path::Path,
};

fn invalid() -> io::Error {
    io::Error::from(io::ErrorKind::InvalidData)
}
fn word(buf: &[u8], pos: usize) -> usize {
    u16::from_le_bytes([buf[pos], buf[pos + 1]]) as usize
}
fn dword(buf: &[u8], pos: usize) -> usize {
    u32::from_le_bytes(buf[pos..pos + 4].try_into().unwrap()) as usize
}

pub fn pcx(path: &Path) -> io::Result<DynamicImage> {
    let mut file = File::open(path)?;
    let mut header = [0; 128];
    file.read_exact(&mut header)?;
    let planes = header[65] as usize;
    let stride = word(&header, 66);
    let width = (word(&header, 8) + 1)
        .checked_sub(word(&header, 4))
        .ok_or_else(invalid)?;
    let height = (word(&header, 10) + 1)
        .checked_sub(word(&header, 6))
        .ok_or_else(invalid)?;
    let pixels_total = width.checked_mul(height).ok_or_else(invalid)?;
    let bytes_total = stride
        .checked_mul(height)
        .and_then(|v| v.checked_mul(planes))
        .ok_or_else(invalid)?;
    if header[0] != 10
        || header[2] > 1
        || header[3] != 8
        || !matches!(planes, 1 | 3 | 4)
        || width == 0
        || height == 0
        || width > 32768
        || height > 32768
        || stride < width
        || pixels_total > 40_000_000
        || bytes_total > 192 << 20
    {
        return Err(invalid());
    }
    let mut raw = Vec::new();
    let max_read = ((192usize << 20) + 1024) as u64;
    file.take(max_read).read_to_end(&mut raw)?;
    let mut cursor = 0usize;
    let mut line = vec![0u8; planes * stride];
    let mut output = RgbaImage::new(width as u32, height as u32);
    let out_buf = output.as_mut();
    for y in 0..height {
        if header[2] == 0 {
            let end = cursor + line.len();
            let slice = raw.get(cursor..end).ok_or_else(invalid)?;
            line.copy_from_slice(slice);
            cursor = end;
        } else {
            let mut pos = 0;
            while pos < line.len() {
                let b = *raw.get(cursor).ok_or_else(invalid)?;
                cursor += 1;
                let (run, val) = if b & 0xc0 == 0xc0 {
                    let count = usize::from(b & 63);
                    let v = *raw.get(cursor).ok_or_else(invalid)?;
                    cursor += 1;
                    (count, v)
                } else {
                    (1, b)
                };
                if run == 0 || pos + run > line.len() {
                    return Err(invalid());
                }
                line[pos..pos + run].fill(val);
                pos += run;
            }
        }
        let row_out = &mut out_buf[y * width * 4..(y + 1) * width * 4];
        let (pixels, _) = row_out.as_chunks_mut::<4>();
        match planes {
            1 => {
                for (x, px) in pixels.iter_mut().enumerate() {
                    let v = line[x];
                    *px = [v, v, v, 255];
                }
            }
            3 => {
                let (r, gb) = line.split_at(stride);
                let (g, b) = gb.split_at(stride);
                for (x, px) in pixels.iter_mut().enumerate() {
                    *px = [r[x], g[x], b[x], 255];
                }
            }
            _ => {
                let (r, gba) = line.split_at(stride);
                let (g, ba) = gba.split_at(stride);
                let (b, a) = ba.split_at(stride);
                for (x, px) in pixels.iter_mut().enumerate() {
                    *px = [r[x], g[x], b[x], a[x]];
                }
            }
        }
    }
    if planes == 1
        && (raw.get(cursor).copied() == Some(12)
            || (raw.len() >= cursor + 769 && raw[raw.len() - 769] == 12))
    {
        // A 256-colour palette is not a grayscale plane.
        return Err(invalid());
    }
    Ok(DynamicImage::ImageRgba8(output))
}

fn chunk(mut bytes: &[u8], id: &[u8; 4]) -> Option<usize> {
    let total = bytes.len();
    while bytes.len() >= 8 {
        let size = dword(bytes, 4);
        let data_end = 8usize.checked_add(size)?;
        let data = bytes.get(8..data_end)?;
        if &bytes[..4] == id || (id == b"fram" && &bytes[..4] == b"LIST" && data.starts_with(id)) {
            return Some(total - bytes.len());
        }
        let next = data_end.checked_add(size & 1)?;
        bytes = bytes.get(next..)?;
    }
    None
}
fn frame(bytes: &[u8]) -> Option<&[u8]> {
    if !bytes.starts_with(b"RIFF") {
        return Some(bytes);
    }
    if bytes.get(8..12)? != b"ACON" {
        return None;
    }
    let riff_end = 8usize.checked_add(dword(bytes, 4))?;
    let riff = bytes.get(12..riff_end)?;
    let pos = chunk(riff, b"fram")?;
    let frames_start = pos.checked_add(8)?;
    let frames_end = frames_start.checked_add(dword(riff, pos.checked_add(4)?))?;
    let frames = riff.get(frames_start..frames_end)?;
    let frames = frames.strip_prefix(b"fram").unwrap_or(frames);
    let i = chunk(frames, b"icon")?;
    let icon_start = i.checked_add(8)?;
    let icon_end = icon_start.checked_add(dword(frames, i.checked_add(4)?))?;
    frames.get(icon_start..icon_end)
}

pub fn cursor(path: &Path) -> Result<DynamicImage, String> {
    let mut raw = Vec::new();
    File::open(path)
        .and_then(|f| f.take(16 * 1024 * 1024).read_to_end(&mut raw))
        .map_err(|e| e.to_string())?;
    let entry = frame(&raw)
        .filter(|data| data.len() >= 22)
        .ok_or("无效的光标帧")?;
    if word(entry, 0) != 0 || !matches!(word(entry, 2), 1 | 2) || word(entry, 4) == 0 {
        return Err("无效的光标目录".into());
    }
    // The directory differs from ICO only in type and cursor hot-spot fields.
    let start = dword(entry, 18);
    let dib_end = start
        .checked_add(dword(entry, 14))
        .ok_or("无效的光标位图")?;
    let dib = entry
        .get(start..dib_end)
        .filter(|data| data.len() >= 40)
        .ok_or("无效的光标位图")?;
    if dword(dib, 0) != 40
        || !(1..=256).contains(&dword(dib, 4))
        || !(2..=512).contains(&dword(dib, 8))
    {
        return Err("不支持的光标位图".into());
    }
    let mut ico = entry.to_vec();
    ico[2..6].copy_from_slice(&[1, 0, 1, 0]);
    ico[10..12].copy_from_slice(&[1, 0]);
    ico[12..14].copy_from_slice(&dib[14..16]);
    ImageReader::with_format(Cursor::new(ico), ImageFormat::Ico)
        .decode()
        .map_err(|e| e.to_string())
}
