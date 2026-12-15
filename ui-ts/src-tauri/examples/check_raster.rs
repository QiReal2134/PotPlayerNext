//! Output width, height and premultiplied BGRA to the deterministic fixture checker.
use std::io::Write;
fn main() -> Result<(), Box<dyn std::error::Error>> {
    let path = std::env::args_os().nth(1).ok_or("expected image path")?;
    let bytes = potplayer_next_tauri::raster(std::path::Path::new(&path), false)?;
    let img = image::load_from_memory(&bytes)?.into_rgba8();
    let mut out = std::io::BufWriter::new(std::io::stdout().lock());
    out.write_all(&img.width().to_le_bytes())?;
    out.write_all(&img.height().to_le_bytes())?;
    for p in img.pixels() {
        let [r, g, b, a] = p.0;
        let pre = |c| ((u16::from(c) * u16::from(a) + 127) / 255) as u8;
        out.write_all(&[pre(b), pre(g), pre(r), a])?;
    }
    out.flush()?;
    Ok(())
}
