//! Let Windows' installed imaging extensions handle HEIF-family stills.
use image::{DynamicImage, RgbaImage};
use std::{os::windows::ffi::OsStrExt, path::Path};
use windows::{
    Win32::{Foundation::GENERIC_READ, Graphics::Imaging::*, System::Com::*},
    core::PCWSTR,
};

struct Apartment;
impl Drop for Apartment {
    fn drop(&mut self) {
        // SAFETY: only constructed after a successful CoInitializeEx on this worker.
        unsafe { CoUninitialize() };
    }
}

pub fn decode(path: &Path) -> Result<DynamicImage, String> {
    let name: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    let codec_error = |e: windows::core::Error| {
        format!(
            "Windows 无法解码照片，请检查 HEIF / HEVC 或 AV1 图像扩展 ({})",
            e.code()
        )
    };
    // SAFETY: all COM objects live inside this synchronous worker call, the filename
    // is NUL-terminated, and CopyPixels receives a checked, tightly packed RGBA buffer.
    unsafe {
        CoInitializeEx(None, COINIT_MULTITHREADED)
            .ok()
            .map_err(codec_error)?;
        let _com = Apartment;
        let factory: IWICImagingFactory =
            CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER)
                .map_err(codec_error)?;
        let decoder = factory
            .CreateDecoderFromFilename(
                PCWSTR(name.as_ptr()),
                None,
                GENERIC_READ,
                WICDecodeMetadataCacheOnDemand,
            )
            .map_err(codec_error)?;
        let frame = decoder.GetFrame(0).map_err(codec_error)?;
        let (mut w, mut h) = (0, 0);
        frame.GetSize(&mut w, &mut h).map_err(codec_error)?;
        if w == 0 || h == 0 || w.max(h) > 32768 || u64::from(w) * u64::from(h) > 40_000_000 {
            return Err("图片超过解码预算".into());
        }
        let source =
            WICConvertBitmapSource(&GUID_WICPixelFormat32bppRGBA, &frame).map_err(codec_error)?;
        let mut pixels = RgbaImage::new(w, h);
        source
            .CopyPixels(std::ptr::null(), w * 4, pixels.as_mut())
            .map_err(codec_error)?;
        Ok(DynamicImage::ImageRgba8(pixels))
    }
}

#[test]
fn wic_reads_rgba_and_unicode_paths() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("照片.png");
    let expected = RgbaImage::from_pixel(9, 3, image::Rgba([17, 80, 222, 255]));
    expected.save(&file).unwrap();
    assert_eq!(decode(&file).unwrap().to_rgba8(), expected);
}
