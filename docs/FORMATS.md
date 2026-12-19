# 0.5.0 格式与解码路径

formats/media-formats.json 是桌面目录和浏览器导入的共同来源。115 个后缀表示**识别**；其中 associations 子集（22 种图片、3 种视频）用于 MSI 可选关联，不保证任意编码都能播放。

| 路径 | 能力和边界 |
|---|---|
| WebView2 | 先用 img/video 打开原文件；实际能力以安装的运行时、系统和文件编码为准。SVG、动画 GIF 等优先保留浏览器行为。 |
| Windows 图像组件 | HEIC、HEIF、AVIF 封面和缩略图在 WebView2 解码失败时回退到 WIC 第一帧，需要相应的 HEIF、HEVC 或 AV1 扩展。无法解码封面时仍可尝试播放已识别的短片。 |
| Rust 图片回退 | image crate 提供 PNG、JPEG、BMP、WebP、GIF、ICO、TIFF、TGA、Netpbm/PAM、QOI。另支持 8 位每平面 PCX 灰度或 RGB(A)，以及 CUR / ANI 首帧（经典 DIB）。不把索引 PCX 当灰度展示，不承诺所有 RAW、PSD、HEIC、JXL 或 JPEG XR 文件可用。 |
| 图片预算 | Rust 路径限制长宽、总像素和输出边长；常规解码 4000 万像素以内，预览长边 2560，缩略图 192。两路图片缩略图请求，按可见范围回收。此预算不等于整个 WebView 或 GPU 内存上限。 |
| 视频回退 | 仅当 WebView2 打开失败且提供外部 FFmpeg 时尝试转换。先封装成 MP4，命令失败再尝试 libx264/AAC。非流式，受 120 秒、约 2 GB 输出及本机编码器限制。不能确保所有 MP4 内部编码均受系统支持。切换文件时取消旧任务。 |

桌面和浏览器共用识别表，但纯浏览器不具备 Rust 及 FFmpeg 回退。新版不使用 FFmpegInteropX；不要用 0.4.0 的 Windows MediaPlayer 测试替代当前验收。

## 实况照片

**使用**：打开照片，看到「播放实况」后单击或按 L。播放时按 M 切换声音，按 L 提前返回静态照片。打开文件夹时只探测当前渲染范围内的照片，最多并发三项；直接打开不会枚举目录。短片不会从媒体库中隐藏，原文件保持只读。

| 导出方式 | 识别规则 |
|---|---|
| JPEG 内嵌短片 | 支持 XMP 的 `MicroVideoOffset`、`Container:Item` 中标为 `MotionPhoto` 的长度、JPEG 结束标记后直接追加或补零对齐的 MP4/MOV，以及带 `MotionPhoto_Data` 的三星 SEF 变体。参见 [Android Motion Photo 规范](https://developer.android.com/media/platform/motion-photo-format)和[三星样本讨论](https://github.com/photoprism/photoprism/issues/439)。 |
| HEIC / HEIF / AVIF 内嵌短片 | 按顶层 ISO BMFF 盒跳过图片数据，识别 `mpvd` 内的短片，包括扩展长度盒；也尝试文件头 XMP 给出的尾部偏移。 |
| 独立照片与短片 | 照片无有效内嵌短片时，尝试同目录、同名（不区分大小写）的 MOV，其次 MP4。要求存在视频轨且时长大于 0、不超过 10 秒。此处按文件名推断，不核对 [Apple 内容标识符](https://developer.apple.com/documentation/avfoundation/avcapturephotosettings/livephotomoviemetadata)；改名后可能无法配对，无关同名短片也可能被匹配。浏览器只能读取一起导入的文件。 |

检查 `ftyp`、`moov`、视频轨和非空 `mdat`，不凭扩展名或字符串判断。片段上限 128 MiB；内嵌文件总计不超过 160 MiB，JPEG 无偏移提示时最多扫描前 32 MiB。XMP 提示取自前 256 KiB。导出时被去掉视频、特殊私有封装或超出预算的文件可能只能看静态图。识别成功不等于本机能解码该视频。

内嵌短片仅在播放时按范围写入临时 MP4，退出或切换时释放。WebView2 无法播放时可用外置 FFmpeg 转为 H.264/AAC；不随应用提供。浏览器模式改用本地 Blob，不做转码。

### 桌面验证

运行 `./scripts/test-tauri.ps1 -MotionMedia @('D:\样本\内嵌.jpg','D:\样本\IMG_1234.HEIC')`，用自己的路径替换示例；配对短片放在旁边。每个文件分别用普通和快捷预览打开，要求短片播放到结束且播放时间与画面尺寸均非零，退出后检查临时文件。可用 `-Dimensions` 指定预期视频尺寸，用 `-ExpectFallback` 指定必须触发转码的测试文件。单独验证封面请用 `-ExtraMedia` 在另一轮运行。上述测试不模拟实体键盘或安装行为。
