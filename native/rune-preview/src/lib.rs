//! Native, single-window quick look for still images.
#![forbid(unsafe_code)]

use std::path::Path;
use std::sync::Arc;

use rune::{App, AppSpec, Cursor, Cx, El, Key, KeyEvent, Phase, Tx, WindowOptions, el};
use rune_image::{Image, ImageCache, ImageLimits, Pixels};

const WINDOW: (f32, f32) = (1120.0, 740.0);
// The pinned Rune atlas accepts textures up to 8192 px on either axis.
pub const MAX_SIDE: u32 = 8192;
const MAX_PIXELS: u64 = 40_000_000;
const MAX_ALLOC: u64 = 192 << 20;
const MAX_ENCODED_BYTES: u64 = 32 << 20;
const STREAM_ANIMATIONS_OVER: u64 = 24 << 20;

/// A decoded Rune image or an in-memory RGBA surface.
///
/// Keeping the `Image` handle in the window state is important: it owns the
/// animation source and lets Rune's atlas advance frames without a second
/// playback thread in the application.
pub enum Picture {
    Pixels(Pixels),
    Image(Image),
}

impl Picture {
    pub fn from_rgba(width: u32, height: u32, rgba: Vec<u8>) -> Self {
        Self::Pixels(Pixels::from_rgba(width, height, rgba))
    }

    fn size(&self) -> (u32, u32) {
        match self {
            Self::Pixels(pixels) => pixels.size(),
            Self::Image(image) => {
                let [width, height] = image.size().unwrap_or_else(|| {
                    let (width, height) = image.pixels().size();
                    [width, height]
                });
                (width, height)
            }
        }
    }

    fn pixels(&self) -> &Pixels {
        match self {
            Self::Pixels(pixels) => pixels,
            Self::Image(image) => image.pixels(),
        }
    }

    pub fn is_animated(&self) -> bool {
        matches!(self, Self::Image(image) if image.is_animated())
    }

    pub fn frame_count(&self) -> usize {
        match self {
            Self::Pixels(_) => 1,
            Self::Image(image) => image.frame_count(),
        }
    }
}

/// Decode a file with Rune's bounded native codecs.
pub fn load_file(path: &Path) -> Result<Picture, String> {
    if !std::fs::symlink_metadata(path).is_ok_and(|meta| meta.is_file()) {
        return Err("路径不是普通文件".into());
    }
    let limits = ImageLimits::new()
        .with_max_side(MAX_SIDE)
        .with_max_pixels(MAX_PIXELS)
        .with_max_alloc(MAX_ALLOC)
        .with_max_encoded_bytes(MAX_ENCODED_BYTES)
        .with_stream_animations_over(STREAM_ANIMATIONS_OVER);
    let cache = ImageCache::new(Arc::new(|| {}));
    let image = cache.file_with_limits(path, 1.0, 1.0, limits);
    let size = image.wait().map_err(|error| error.to_string())?;
    if size[0] == 0 || size[1] == 0 || size[0].max(size[1]) > MAX_SIDE {
        return Err("图片超过 Rune 预览尺寸上限".into());
    }
    Ok(Picture::Image(image))
}

struct Preview {
    picture: Picture,
    viewport: (f32, f32),
    zoom: f32,
    actual: bool,
    pan: [f32; 2],
    dragging: bool,
}

impl Preview {
    fn fit(&self) -> f32 {
        let (w, h) = self.picture.size();
        (self.viewport.0 / w as f32)
            .min(self.viewport.1 / h as f32)
            .min(1.0)
    }

    fn rect(&self) -> [f32; 4] {
        let (w, h) = self.picture.size();
        let scale = self.fit() * self.zoom;
        let (w, h) = (w as f32 * scale, h as f32 * scale);
        [
            (self.viewport.0 - w) * 0.5 + self.pan[0],
            (self.viewport.1 - h) * 0.5 + self.pan[1],
            w,
            h,
        ]
    }

    fn pan_to(&mut self, x: f32, y: f32) {
        let [_, _, w, h] = self.rect();
        let limit_x = ((w - self.viewport.0) * 0.5).max(0.0);
        let limit_y = ((h - self.viewport.1) * 0.5).max(0.0);
        self.pan = [x.clamp(-limit_x, limit_x), y.clamp(-limit_y, limit_y)];
    }

    fn zoom_at(&mut self, next: f32, anchor: (f32, f32), actual: bool) {
        let next = if !actual && (next - 1.0).abs() < 0.04 {
            1.0
        } else {
            next.clamp(0.1, 8.0_f32.max(self.fit().recip()))
        };
        let ratio = next / self.zoom;
        self.actual = actual;
        self.zoom = next;
        // Keep the same image pixel beneath the cursor unless it hits an edge.
        self.pan_to(
            self.pan[0] * ratio + (anchor.0 - self.viewport.0 * 0.5) * (1.0 - ratio),
            self.pan[1] * ratio + (anchor.1 - self.viewport.1 * 0.5) * (1.0 - ratio),
        );
    }

    fn toggle_actual(&mut self, anchor: (f32, f32)) {
        let actual = (self.fit() * self.zoom - 1.0).abs() >= 0.005;
        self.zoom_at(
            if actual { self.fit().recip() } else { 1.0 },
            anchor,
            actual,
        );
    }
}

fn on_key(s: &mut Preview, event: &KeyEvent, tx: &mut Tx) -> bool {
    let mods = event.mods;
    if mods.cmd || mods.ctrl || mods.alt || mods.logo {
        return false;
    }
    let center = (s.viewport.0 * 0.5, s.viewport.1 * 0.5);
    match &event.key {
        Key::Escape => tx.quit(),
        Key::Text(key) => match key.as_str() {
            " " if !tx.key_repeat() => tx.quit(),
            "+" | "=" => s.zoom_at(s.zoom * 1.2, center, false),
            "-" => s.zoom_at(s.zoom / 1.2, center, false),
            "r" | "R" => s.zoom_at(1.0, center, false),
            "1" if !tx.key_repeat() => s.toggle_actual(center),
            "f" | "F" if !tx.key_repeat() => tx.toggle_full_screen(),
            _ => return false,
        },
        _ => return false,
    }
    true
}

fn view(s: &Preview, _: &mut Cx<Preview>) -> El {
    let [x, y, w, h] = s.rect();
    let cursor = if s.dragging {
        Cursor::Grabbing
    } else if w > s.viewport.0 || h > s.viewport.1 {
        Cursor::Grab
    } else {
        Cursor::Default
    };
    el().key("stage")
        .w_full()
        .h_full()
        .fill(rune::color::hex("#0e0f11").unwrap())
        .cursor(cursor)
        .on_layout(|s: &mut Preview, [_, _, w, h]| {
            if w <= 0.0 || h <= 0.0 {
                return;
            }
            s.viewport = (w, h);
            if s.actual {
                s.zoom = s.fit().recip();
            }
            s.pan_to(s.pan[0], s.pan[1]);
        })
        .on_wheel(|s: &mut Preview, e, _| {
            let ticks = e.ticks.unwrap_or(e.dy / 48.0).clamp(-8.0, 8.0);
            s.zoom_at(s.zoom * 1.12_f32.powf(ticks), (e.x, e.y), false);
            true
        })
        .on_drag(|s: &mut Preview, d, tx| match d.phase {
            Phase::Down => d.set_data_xy(s.pan),
            Phase::Move => {
                let [x, y] = d.data_xy();
                s.pan_to(x + d.dx, y + d.dy);
                s.dragging = s.pan != [x, y];
            }
            Phase::Up => {
                s.dragging = false;
                if d.escaped() {
                    tx.quit();
                    return;
                }
                if d.cancelled() || d.dx.abs().max(d.dy.abs()) > 4.0 {
                    return;
                }
                let [x, y, w, h] = s.rect();
                let outside = d.x < x || d.y < y || d.x > x + w || d.y > y + h;
                if outside && s.zoom <= 1.0 {
                    tx.quit();
                } else if !outside && d.clicks == 2 {
                    s.toggle_actual((d.x, d.y));
                }
            }
        })
        .child(
            el().key("photo")
                .absolute(x, y)
                .size(w, h)
                .pixels(s.picture.pixels()),
        )
}

fn app(picture: Picture) -> App<Preview> {
    let mut spec = AppSpec::without_init("PotPlayerNext", WINDOW, view);
    spec.on_key = Some(on_key);
    spec.min_size = Some((420.0, 360.0));
    let options = WindowOptions::default()
        .borderless(true)
        .always_on_top(true)
        .windows(|w| w.tool_window(true).skip_taskbar(true));
    spec.with_state(Preview {
        picture,
        viewport: WINDOW,
        zoom: 1.0,
        actual: false,
        pan: [0.0; 2],
        dragging: false,
    })
    .args([])
    .window_options(options)
    .centered()
}

/// Run the only window in this process. Never forward a media path as Rune CLI flags.
pub fn run(picture: Picture) -> Result<(), String> {
    let (width, height) = picture.size();
    if width.max(height) > MAX_SIDE || (width, height) == (0, 0) {
        return Err("无效的预览尺寸".into());
    }
    app(picture).try_run()
}

#[cfg(test)]
mod tests {
    use super::*;
    use rune::{Env, Runtime, el::Shell};

    fn runtime() -> Runtime<Preview> {
        let picture = Picture::from_rgba(800, 400, vec![255; 800 * 400 * 4]);
        let mut rt = app(picture).headless_runtime(
            (600.0, 400.0),
            Env {
                scale: 1.0,
                system_dark: true,
            },
        );
        rt.frame(0.0);
        rt.frame(0.016);
        rt
    }

    #[test]
    fn escape_and_space_quit_instead_of_switching_views() {
        for key in [Key::Escape, Key::Text(" ".into())] {
            let mut rt = runtime();
            assert_eq!(rt.take_shell_request(), None);
            rt.key(key.into());
            rt.frame(0.016);
            assert_eq!(rt.take_shell_request(), Some(Shell::Quit));
        }
    }

    #[test]
    fn fit_actual_size_and_pan_stay_in_bounds() {
        let mut rt = runtime();
        assert_eq!(rt.presented("photo").unwrap().0, [0.0, 50.0, 600.0, 300.0]);
        rt.key(Key::Text("1".into()).into());
        rt.frame(0.016);
        assert_eq!(rt.state.rect(), [-100.0, 0.0, 800.0, 400.0]);
        rt.state.pan_to(999.0, -999.0);
        assert_eq!(rt.state.pan, [100.0, 0.0]);
        rt.key(Key::Text("r".into()).into());
        rt.frame(0.016);
        assert_eq!(rt.state.pan, [0.0; 2]);
        assert_eq!(rt.state.zoom, 1.0);
    }

    #[test]
    fn clicking_the_margin_quits_but_clicking_the_photo_does_not() {
        let mut rt = runtime();
        for (y, quit) in [(200.0, false), (20.0, true)] {
            rt.pointer_down(300.0, y);
            rt.pointer_up(300.0, y);
            rt.frame(0.016);
            assert_eq!(rt.take_shell_request(), quit.then_some(Shell::Quit));
        }
    }
}
