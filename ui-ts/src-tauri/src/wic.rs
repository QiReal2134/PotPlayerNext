//! Let Windows' installed imaging extensions handle platform image formats.
use image::{DynamicImage, RgbImage, RgbaImage, metadata::Orientation};
use std::{os::windows::ffi::OsStrExt, path::Path};
use windows::{
    Win32::{Foundation::GENERIC_READ, Graphics::Imaging::*, System::Com::*},
    core::{PCWSTR, w},
};

struct Apartment;
impl Drop for Apartment {
    fn drop(&mut self) {
        // SAFETY: only constructed after a successful CoInitializeEx on this worker.
        unsafe { CoUninitialize() };
    }
}

pub fn decode(path: &Path) -> Result<DynamicImage, String> {
    decode_frame(path, None).map(|(img, _, _)| img)
}

pub fn scaled_jpeg(path: &Path, edge: u32) -> Result<(DynamicImage, u32, u32), String> {
    decode_frame(path, Some(edge))
}

fn decode_frame(path: &Path, jpeg_edge: Option<u32>) -> Result<(DynamicImage, u32, u32), String> {
    let name: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    let codec_error = |e: windows::core::Error| {
        format!(
            "Windows 无法解码图片，请检查是否已安装对应的图像扩展 ({})",
            e.code()
        )
    };
    // SAFETY: all COM objects live inside this synchronous worker call, the filename
    // is NUL-terminated, and CopyPixels receives a checked, tightly packed pixel buffer.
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
        if let Some(edge) = jpeg_edge {
            if decoder.GetContainerFormat().map_err(codec_error)? != GUID_ContainerFormatJpeg {
                return Err("不是 JPEG 图片".into());
            }
            let orientation = frame.GetMetadataQueryReader().ok().and_then(|metadata| {
                let mut value = StructuredStorage::PROPVARIANT::default();
                metadata
                    .GetMetadataByName(w!("/app1/ifd/{ushort=274}"), &mut value)
                    .ok()?;
                u16::try_from(&value)
                    .ok()?
                    .try_into()
                    .ok()
                    .and_then(Orientation::from_exif)
            });
            // Scale before converting the pixel format. This lets the system JPEG
            // decoder downsample at the source instead of allocating a full-size RGB image.
            let long = w.max(h);
            let scale = |side: u32| ((side * edge.min(long) + long / 2) / long).max(1);
            let (width, height) = (scale(w), scale(h));
            let source = if long > edge {
                let scaler = factory.CreateBitmapScaler().map_err(codec_error)?;
                scaler
                    .Initialize(&frame, width, height, WICBitmapInterpolationModeFant)
                    .map_err(codec_error)?;
                WICConvertBitmapSource(&GUID_WICPixelFormat24bppRGB, &scaler)
            } else {
                WICConvertBitmapSource(&GUID_WICPixelFormat24bppRGB, &frame)
            }
            .map_err(codec_error)?;
            let mut pixels = RgbImage::new(width, height);
            source
                .CopyPixels(std::ptr::null(), width * 3, pixels.as_mut())
                .map_err(codec_error)?;
            let mut img = DynamicImage::ImageRgb8(pixels);
            if let Some(orientation) = orientation {
                if orientation.to_exif() >= 5 {
                    std::mem::swap(&mut w, &mut h);
                }
                img.apply_orientation(orientation);
            }
            return Ok((img, w, h));
        }
        let source =
            WICConvertBitmapSource(&GUID_WICPixelFormat32bppRGBA, &frame).map_err(codec_error)?;
        let mut pixels = RgbaImage::new(w, h);
        source
            .CopyPixels(std::ptr::null(), w * 4, pixels.as_mut())
            .map_err(codec_error)?;
        Ok((DynamicImage::ImageRgba8(pixels), w, h))
    }
}

#[test]
fn wic_reads_rgba_and_unicode_paths() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("照片.png");
    let expected = RgbaImage::from_pixel(9, 3, image::Rgba([17, 80, 222, 255]));
    expected.save(&file).unwrap();
    assert_eq!(decode(&file).unwrap().to_rgba8(), expected);
    assert!(scaled_jpeg(&file, 2).is_err());
}

#[test]
fn scaled_jpeg_preserves_pixels_and_exif_orientation() {
    use image::ImageEncoder;
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("旋转 90°.jpg");
    let pixels = image::RgbImage::from_fn(800, 400, |x, _| {
        if x < 400 {
            image::Rgb([240, 12, 18])
        } else {
            image::Rgb([10, 20, 240])
        }
    });
    let mut jpeg = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 95)
        .write_image(&pixels, 800, 400, image::ExtendedColorType::Rgb8)
        .unwrap();
    // APP1, little-endian IFD with one orientation entry.
    let exif = b"\xff\xe1\x00\x22Exif\0\0II\x2a\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0\x06\0\0\0\0\0\0\0";
    jpeg.splice(2..2, exif.iter().copied());
    std::fs::write(&file, jpeg).unwrap();
    let (img, w, h) = scaled_jpeg(&file, 192).unwrap();
    assert_eq!((w, h), (400, 800));
    assert_eq!((img.width(), img.height()), (96, 192));
    let img = img.to_rgb8();
    assert!(img.get_pixel(48, 10)[0] > 220);
    assert!(img.get_pixel(48, 180)[2] > 220);
}
