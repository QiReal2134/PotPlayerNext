# 0.5.1 格式与解码路径

[共享清单](../formats/media-formats.json)用于桌面打开、目录扫描、浏览器导入和资源管理器快捷预览。共识别 **255 个不重复后缀**：107 个视频、84 个音频、64 个图片（其中 31 个归入系统解码组）。MSI 可选关联仍为 22 个图片和 3 个视频后缀，不改系统默认应用。

**对比口径**：仅音视频就有 191 个不同后缀，数量高于 [ExeAtlas 为 PotPlayer 26.10.21.0 列出的 110 个文件类型](https://exeatlas.com/en/download/potplayer/)（该表还包含字幕、播放列表等）。这是第三方清单，不是官方完整支持矩阵。

按 [gHacks 于 2020-12-26 列出的 PotPlayer 后缀](https://www.ghacks.net/2020/12/26/a-look-at-potplayer-in-2020/)分组计数，不含图片与播放列表，视频为 107 对 53，音频为 84 对 29。测试分别检查两组数量和音视频去重总数。后缀可能是同一封装的别名，分类也有差异（例如 M4B 在这里归音频）。这不是逐项包含关系，也不是与当前版 PotPlayer 的解码器或实播能力对比。

## 打开与回退

| 路径 | 能力和边界 |
|---|---|
| WebView2 | 优先直接打开图片、视频和音频，如 APNG、MP4、WebM、WAV、MP3、FLAC。结果取决于运行时、系统和文件编码。纯浏览器模式只使用浏览器解码，不具备下列桌面回退能力。 |
| Windows 图像组件（WIC） | 系统解码组包括 HEIC、HEIF、AVIF、JPEG XR、JPEG 2000、JXL、PSD 和相机 RAW 等。需本机安装对应 WIC 解码器；只取第一帧。封面不可用时仍可尝试播放已识别的实况短片。 |
| Rust 图片回退 | PNG、JPEG、BMP、WebP、GIF、ICO、TIFF、TGA、Netpbm/PAM、QOI、DDS（部分 DXT 压缩）、Radiance HDR/RGBE、OpenEXR、Farbfeld。另支持每平面 8 位灰度或 RGB(A) PCX、经典 DIB 的 CUR / ANI 首帧。浮点图转成 8 位预览，不是 HDR 显示输出。 |
| 图片预算 | Rust 常规解码限制为 4000 万像素，缩略图长边 192，侧栏通常为 1280，大窗口及查看器回退为 2560。JPEG 缩略图和侧栏缩放优先使用 WIC，保留 EXIF 方向。已知尺寸且不超过 1600 万像素、单边 8192、文件 8 MiB 的 JPEG 可由 WebView2 直接加载原图。 |
| 媒体库缓存 | 最多同时请求 3 张图片缩略图。原生图片缓存最多 32 MiB、1024 项，单项最多 8 MiB。视频缩略图按需取帧，最多同时处理 2 个，缓存最多 48 张长边不超过 320 的画面。以上仅约束相应缓存或任务，WebView2、GPU 和播放进程另外占用内存。 |
| 视频回退 | 对 MKV、MXF、NUT、DVR-MS、Bink、VC-1、VVC 等，直放失败后尝试用 FFmpeg 重新封装为 MP4；封装失败、WebView2 报解码错误，或加载后仅有音轨而没有画面时，尝试转为 H.264/AAC。SWF 只尝试其中的媒体流，不运行交互内容。 |
| 音频回退 | 对 AIFF、CAF、AC-3、DTS、WavPack、TTA、DSF、模块音乐等，直放失败后用 FFmpeg 提取首条音轨，忽略封面，临时转为 48 kHz 双声道 AAC（192 kb/s，有损试听）。MOD 与摄像机视频同名，列在视频组。 |

**外置 FFmpeg**：把 `ffmpeg.exe` 放在播放器旁，或将 `PPN_FFMPEG` 设置为它的绝对路径后重启播放器。程序不随包分发 FFmpeg。需具备源格式对应的解码器与 AAC 编码器；视频转码需 libx264，部分模块音乐需 libopenmpt。回退采用非流式临时文件，每次后台转换限 120 秒、约 2 GB 输出；切换文件时取消旧任务，原文件不变。后缀可识别不表示每种编码、加密内容或损坏文件都能播放。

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
