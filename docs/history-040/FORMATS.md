# 格式与解码能力

扩展清单唯一来源为 `formats/media-formats.json`，Rust识别、MSI关联与安装测试共用；源码包包含它。扩展名识别不是解码承诺。0.4.0 本地候选实际集成结果见本文末尾与 VALIDATION.md。

| 类别 | 路径与条件 | 本机实际验证 |
|---|---|---|
| PNG/JPEG/BMP/TIFF/JPEG XR/ICO | Windows图像decoder，按预算缩放BGRA、EXIF方向及sRGB；无需附带第三方引擎 | PNG/JPEG/BMP/TIFF/JPEG XR实际WinUI解码；ICO未实测 |
| JFIF | `.jfif` 是 JPEG 别名，仍调用 Windows JPEG decoder，不是新增编码器 | 现有真实 JPEG 的字节相同别名，经 Windows decoder 强制像素解码为 320×180；WinUI候选集成验证另记 |
| JIF/JPS/PNS | `.jif` 是 JPEG 别名；`.jps`/`.pns` 是携带立体元数据的 JPEG/PNG 容器，按普通 JPEG/PNG 解码显示单幅画面，不渲染立体对 | 未单独实测；JPEG/PNG 基线路径已实测 |
| TGA | 内置纯 C# 流式decoder：type 2/3/10/11，24/32-bit true-color、8/16-bit grayscale，raw/RLE，四种原点和 premultiplied alpha；不支持 color map、16-bit true-color、interleaved scan lines | 真实320×180 raw24、RLE32 alpha、RLE grayscale16夹具全部逐像素比对；WinUI候选集成验证另记 |
| PBM/PGM/PPM/PNM/PAM | 内置纯 C# 流式decoder：P1–P6，ASCII注释/空白、MSB-first按行填充PBM，Maxval 1..65535、big-endian 16-bit重标度；P7(PAM)解析关键字头(WIDTH/HEIGHT/DEPTH/MAXVAL/TUPLTYPE，支持注释，容忍CRLF)，ENDHDR后只消耗一个换行，按DEPTH 1..4解码(0=黑)，省略TUPLTYPE按深度默认，CMYK与DEPTH>4明确拒绝，BLACKANDWHITE要求Maxval 1；只显示首图 | 真实320×180 P1–P6、`.pnm`及P7 RGB与RGB_ALPHA 16-bit `.pam`夹具全部逐像素比对；WinUI候选集成验证另记 |
| QOI/PCX | 内置纯 C# 流式decoder：QOI支持全部chunk类型(INDEX/DIFF/LUMA/RUN/RGB/RGBA)、3/4通道，差分按字节回绕、RUN按run-1偏移，校验7×00+01结束marker；PCX仅8-bit-per-plane：3平面RGB、4平面RGBA、1平面按灰度，raw/RLE逐行解码，RLE标记字节后必跟数据字节，行长不小于宽度；带尾随256-color调色板的索引PCX明确拒绝而非按灰度误显，EGA(1/2/4-bit)不支持；共享有界输出预算与取消语义 | 真实320×180 QOI RGBA(RUN/RGB混合、恒定alpha128)与PCX 24-bit RGB、8-bit灰度RLE夹具全部逐像素比对；WinUI候选集成验证另记 |
| CUR/ANI | 内置纯 C# 流式decoder（`.ico`本身仍走Windows WIC，此处补齐图标家族）：ICO/CUR目录取第一项，仅BI_RGB DIB(1/4/8/24/32-bit，bottom-up，AND mask)；32-bit沿用Windows语义——alpha通道优先，alpha=0且mask不透明时恢复不透明（兼容旧版mask-only图标）；PNG压缩条目、BI_RLE压缩、EGA之外异常明确拒绝；`.ani`解析RIFF/ACON容器取第一帧静态显示，不播放动画序列 | 真实64×64 CUR 32-bit alpha与8-bit调色板、ANI首帧夹具全部逐像素比对；WinUI候选集成验证另记 |
| GIF | 原生BitmapImage路径保留动画能力；缩略图是静态首帧 | 单帧GIF实际显示；动画时序未验收 |
| SVG | WinUI secure static rendering，无脚本/交互/动画；16MiB输入上限，64KiB根头解析上限，禁止DTD/外部XML解析 | 本地320×180静态SVG实际WinUI显示及缩略图 |
| WebP/HEIF/AVIF/DDS/JXL/JP2/J2K/JPX/JPF/PSD/MPO/相机RAW | 通过已安装Windows imaging codec解码；JPEG XL、JPEG 2000、PSD、MPO与其他平台格式同样依赖已安装codec，缺少时明确失败；具体变体、相机型号、OS版本可能不支持，显示首帧，不自动安装codec | 本机缺少WebP编码器，未生成样本；HEIF/AVIF/DDS/JXL/JPEG 2000/PSD/MPO/RAW未实测 |
| MP4/ASF/WMV/MKV/MOV/AVI/WebM/MPEG/TS/MTS/M2TS/3GP/3G2/VOB等 | 首选Windows MediaPlayer/Media Foundation；初始打开失败后仅一次lazy FFmpegInteropX fallback。容器、音视频codec和变体仍须受所选引擎支持 | H.264 MP4及真ASF/WMV原生打开/解码；其他组合未全部验证，候选fallback集成另测 |
| MP4V/3GPP/3GP2 | Microsoft MPEG-4 File Source明确登记的扩展别名，同样Windows-first；这些后缀不是新的codec | 本机Windows编码真实H.264 MP4（`ftyp=mp42`，`.mp4v`别名）及MediaTranscoder编码真实3GP（`ftyp=3gp7`，`.3gpp`）；`.3gp2`只有文档依据，无真实3GPP2编码夹具，不声称已验证 |
| FLV/F4V/OGV/OGM/RM/RMVB/QT/M2T/DIVX | 识别FFmpeg支持的容器家族/后缀：FLV、ISO BMFF/F4V、Ogg视频、RealMedia、QuickTime、MPEG-2 TS、AVI/DivX；按上述失败后lazy fallback，不保证所有codec组合、历史变体、菜单/附加数据 | 已用本地H.264/AAC MP4实际stream-copy生成真FLV和Matroska MKV，640×480/3.033秒，重新demux核对91视频包及130音频包；候选实际播放/缩略图仍待独立测试，其他新增后缀无本地真实组合夹具 |
| MXF/DV/AMV/NSV/EVO/VRO/M2P/MK3D/TP/TRP/MOD/TOD/WTV/IVF/Y4M/MJPG/MJPEG/FLI/FLC/H264/264/H265/265/HEVC/OBU | FFmpeg demuxer覆盖的容器/裸流家族：广播交换(MXF、WTV)、DV、AMV/NSV、HD DVD EVO、DVD-VR VRO、MPEG-PS M2P、Matroska 3D、MPEG-TS TP/TRP、摄像机MOD/TOD、原始码流IVF/Y4M/MJPG/MJPEG、Autodesk FLIC动画、H.264/HEVC/AV1基本流(.h264/.264/.h265/.265/.hevc/.obu)；首选Windows MediaPlayer，初始失败后lazy fallback，不保证所有codec组合；`.mod`/`.tod`为摄像机MPEG-2录制，但`.mod`同时是tracker音频后缀 | 无本地真实组合夹具，识别依据FFmpeg上游格式清单；候选播放另测 |

SVG源尺寸缺失时使用viewBox，仍缺失时300×150回退。Raster预览长边≤2560，缩略图≤192；矢量可上采样到相同预算。此处预算为应用输出，不保证第三方decoder内部从未分配原图。

TGA/Netpbm/QOI/PCX路径与第三方decoder不同：仅分配有界BGRA输出、最长2560项的横/纵采样表和16KiB输入缓冲，不分配源RGB数组、不整文件读取；输出采用nearest-neighbour降采样，不上采样，非高质量照片缩放/色彩管理路径。BGRA输出长边最高2560（方图约25MiB），192缩略图最高144KiB。源轴≤65535、像素≤100,000,000、输入≤512MiB、头≤64KiB；异常尺寸、超长token、无效sample、截断与RLE越界显式失败，解析/读取/逐行循环可取消。QOI与PCX的RLE压缩长度不可预测，不做原始栅格长度预检，靠流式输入字节上限与逐行解码约束。唯一例外是ICO/CUR条目栅格：目录条目尺寸为单字节(0=256)，结构上限256×256，整块读入不超过约264KiB。

Binary P4/P5/P6最后一个头token之后严格只消耗规范定义的一个whitespace字节（也支持紧跟token的`#`注释到行末，再消耗该行末字节）。不跳过额外空白/注释，以免误吞首个像素的LF、CR、space或`#`。因此raw文件若写CRLF作为两个字节分隔符，LF会作为像素；应按Netpbm规范写单LF。P7 ENDHDR之后同样只消耗一个换行字节，容忍CR LF成对作为该换行。PNM按sample数值直接重标度为8-bit，不执行BT.709/sRGB gamma转换；TGA32/grayscale16仅descriptor声明8 alpha bits时使用alpha，否则当opaque；PAM按PAM规范0=黑（与PBM相反），QOI解析但忽略sRGB/linear色彩空间标记（不执行gamma转换），新增格式的alpha均经sink预乘。

视频fallback固定依赖`FFmpegInteropX 2.1.0.81200`及其`FFmpegInteropX.Desktop.FFmpeg 8.1.2` decoder-only runtime，随应用分发，不安装系统codec。只有Windows初始打开失败才创建FFmpeg媒体源，并创建新的MediaPlayer隔离旧引擎的错误事件；每次加载最多尝试一次fallback，不把已成功打开后出现的错误无限重试。普通库启动与Windows成功视频路径不创建FFmpeg源/初始化native FFmpeg；fallback所需native内存/启动成本仍须单独实测，不声称全格式无额外成本。

## 0.4.0 实际候选集成

DLL `EA6D45617C6B598A6965A5BBBBB48C976DF4B45A17A18065F27FFE3EECBBA9B0`：8 个原有真格式、13 个新增夹具均通过 WinUI 媒体打开/尺寸/初始焦点验证；包含 TGA 三种变体、P1–P6、PNM、JFIF、MP4V 和真正编码的 3GPP。21 个原版/紧凑/影院/工作台及主题窄宽组合，各成功绑定13个该目录缩略图，设置SHA256未变化。

真实 FLV 在正常打开与纯媒体预览两种模式均触发一次 FFmpeg 回退，实际 MediaPlayer 打开640×480，然后应用自身关闭并退出码0。MP4 和真 Matroska MKV 两种模式均走 Windows；MP4 的进程原生模块清单无FFmpeg。报告分别在 `artifacts/format-launch/6ebaaece5aff484c94d1bb00631db450/results.json`、`1646ceacc73a477f93f23c4cab1e8b87/results.json`、`artifacts/video-backends/c6f2c1a795cf4457830e4dbb1138a168/results.json`。这些不证明所有codec组合、物理按键或每个视频帧的视觉质量；FLV缩略图仍由系统Shell能力决定，无对应handler时显示占位。

扩展引擎当前需官方 Visual C++ x64 Runtime；未捆绑CRT、未测试缺少它的干净机器。所有新增后缀的未测组合仍按上表限制；新增 `.ogv/.rmvb` 等不能写成已实测。当前候选仅在本机验证，完整发行依赖与对应源码 gate 见 THIRD-PARTY-NOTICES.md。

`.qt`/`.m2t`/`.divx`是相关容器家族的识别别名，不代表Windows已登记这些后缀；`.f4v`归ISO BMFF而非把所有F4V当FLV；`.ogv`/`.ogm`取决于其真正的Ogg流与codec，`.rm`/`.rmvb`取决于RealMedia及具体RealVideo/RealAudio变体。扩展名、FFmpeg上游格式能力和本机真实fixture/播放结果分开记录。H.264 `.mp4v`夹具不证明MPEG-4 Part2、所有QuickTime/3GPP2变体；H.264/AAC不能仅改成`.ogv`就证明OGV支持。

官方依据：[BitmapDecoder](https://learn.microsoft.com/en-us/uwp/api/windows.graphics.imaging.bitmapdecoder)、[WinUI SvgImageSource](https://learn.microsoft.com/en-us/windows/windows-app-sdk/api/winrt/microsoft.ui.xaml.media.imaging.svgimagesource)、[Windows媒体codec列表](https://learn.microsoft.com/en-us/windows/uwp/audio-video-camera/supported-codecs)。不添加来源不明codec包，不改变用户默认应用。

新增路径依据：[Microsoft MPEG-4 File Source登记扩展及媒体类型](https://learn.microsoft.com/en-us/windows/win32/medfound/mpeg-4-file-source)、[Windows ContainerEncodingProperties.Subtype](https://learn.microsoft.com/en-us/uwp/api/windows.media.mediaproperties.containerencodingproperties.subtype)、[Netpbm PBM](https://netpbm.sourceforge.net/doc/pbm.html)、[PGM](https://netpbm.sourceforge.net/doc/pgm.html)、[PPM](https://netpbm.sourceforge.net/doc/ppm.html)、[PAM](https://netpbm.sourceforge.net/doc/pam.html)、[QOI规范](https://github.com/phoboslab/QOI)、[ZSoft PCX技术参考手册](http://bespin.org/~neumann/pcx/pcx.txt)。这些文档说明格式/容器边界，不代替本机实际解码。

视频扩展依据：[FFmpeg上游格式/codec清单](https://ffmpeg.org/general.html#File-Formats)、[FFmpeg demuxer说明](https://ffmpeg.org/ffmpeg-formats.html#Demuxers)、[FFmpegInteropX上游](https://github.com/ffmpeginteropx/FFmpegInteropX)。上游格式列表不等于本包所有外部decoder或所有媒体组合可用；以固定包构建配置与候选真实结果为准。

复验：`.tools/dotnet/dotnet.exe run --project tests/FormatFixtures/FormatFixtures.csproj -c Release` 生成本地真实编码样本；`scripts/test-formats.ps1` 启动本工作区候选并核对尺寸/焦点，无键盘注入。报告见 `docs/evidence/format-fixtures-030.json`、`format-launch-030.json`。

扩展夹具：在仓库根运行`.tools/dotnet/dotnet.exe run --project tests/ExtendedFormatFixtures/ExtendedFormatFixtures.csproj -c Release`。仅新建`artifacts/extended-format-fixtures-032/<GUID>`，依赖旧夹具manifest校验JPEG/PNG来源；纯decoder回归也先运行。已生成13份真实夹具并通过纯像素验证，首次manifest为`artifacts/extended-format-fixtures-032/16111613c259437d82c7933fb166ffe8/manifest.json`；`created`视频条目此处仅表示实际编码/品牌与Windows尺寸/时长元数据验证，实际MediaPlayer打开、WinUI渲染/缩略图需独立候选测试。Optional编码失败保存`optionalUnsupported`，不会改名其他容器冒充。

真实视频扩展夹具：`tests/ExtendedVideoFixtures/build.ps1`仅用已有本地MP4和固定FFmpeg runtime真实FLV/Matroska muxer做encoded-packet stream-copy（不重新编码/伪造音轨）。最终manifest：`artifacts/extended-video-fixtures/410abe65256f428985212e3c77f9170c/manifest.json`。签名分别为`FLV\x01`/Matroska EBML，H.264+AAC与所有音视频包数经重新demux保持一致；源3.01857秒与输出3.033秒因容器timebase精度略有不同。100MiB、20秒源时长、2000包、30秒测试child上限仅属于fixture CLI，不冒充应用对一般视频的限制；候选实际播放验收另记录。

## 0.4.x 格式扩展候选（2026-10-24）

清单新增图片 `.jif/.jps/.pns/.qoi/.pcx/.pam`（可解码）与 `.jxl/.jp2/.j2k/.jpx/.jpf/.psd/.mpo`（平台codec识别），视频 `.mxf/.dv/.amv/.nsv/.evo/.vro/.m2p/.mk3d/.tp/.trp/.mod/.tod/.wtv/.ivf/.y4m/.mjpg/.mjpeg/.fli/.flc/.h264/.264/.h265/.265/.hevc/.obu`。Rust测试限定小写字母/数字后缀，`.dvr-ms`因此不加入。内置decoder新增QOI全chunk类型、PCX真彩/灰度与Netpbm P7；实现过程中发现并修复两处真实缺陷（PCX `0xC1`重复一次时数据字节仍须跟读、PAM缺失EndHeader导致栅格受64KiB头限制），RLE PCX不做原始长度预检。真实编码夹具13→18份全部逐像素比对通过，manifest：`artifacts/extended-format-fixtures-032/036cb5170d5c4e8783eb194f30a8edcd/manifest.json`。新增视频后缀无本地夹具，依据FFmpeg上游格式清单识别；WinUI实际打开/缩略图/焦点候选验收待后续按`scripts/test-formats.ps1`执行。

补充（同日）：图标家族补齐 `.cur`（ICO/CUR目录第一项，BI_RGB DIB 1/4/8/24/32-bit，bottom-up+AND mask，32-bit沿用Windows的alpha优先/mask回退语义；PNG压缩条目拒绝）与 `.ani`（RIFF/ACON第一帧静态显示）；`.ico`本身维持Windows WIC路径不变。真实编码夹具18→21份（CUR 32-bit alpha、CUR 8-bit调色板、ANI首帧），manifest：`artifacts/extended-format-fixtures-032/8e0c749034704178b9a4f97449f9503a/manifest.json`。
