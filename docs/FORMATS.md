# 0.5.0 格式与解码路径

formats/media-formats.json 是桌面目录和浏览器导入的共同来源。115 个后缀表示**识别**；其中 associations 子集（22 种图片、3 种视频）用于 MSI 可选关联，不保证任意编码都能播放。

| 路径 | 能力和边界 |
|---|---|
| WebView2 | 先用 img/video 打开原文件；实际能力以安装的运行时、系统和文件编码为准。SVG、动画 GIF 等优先保留浏览器行为。 |
| Rust 图片回退 | image crate 提供 PNG、JPEG、BMP、WebP、GIF、ICO、TIFF、TGA、Netpbm/PAM、QOI。另支持 8 位每平面 PCX 灰度或 RGB(A)，以及 CUR / ANI 首帧（经典 DIB）。不把索引 PCX 当灰度展示，不承诺所有 RAW、PSD、HEIC、JXL 或 JPEG XR 文件可用。 |
| 图片预算 | Rust 路径限制长宽、总像素和输出边长；常规解码 4000 万像素以内，预览长边 2560，缩略图 192。两路图片缩略图请求，按可见范围回收。此预算不等于整个 WebView 或 GPU 内存上限。 |
| 视频回退 | 仅当 WebView2 打开失败且提供外部 FFmpeg 时尝试转换。先封装成 MP4，命令失败再尝试 libx264/AAC。非流式，受 120 秒、约 2 GB 输出及本机编码器限制。不能确保所有 MP4 内部编码均受系统支持。切换文件时取消旧任务。 |

桌面和浏览器共用识别表，但纯浏览器不具备 Rust 及 FFmpeg 回退。新版不使用 FFmpegInteropX；不要用 0.4.0 的 Windows MediaPlayer 测试替代当前验收。
