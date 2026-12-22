# 0.5.1 验证入口

- scripts/build.ps1 -TestOnly：根 Rust 核心、独立 Tauri workspace、严格 Clippy、npm 锁定安装、Node 逻辑测试、TypeScript/Vite、生产按键锁测试及后台助手编译。旧 docs/history-040/tests-CoreLogic/ 中的 WinUI 专属测试源仅作迁移参考，不属于本版通过项。
- scripts/build.ps1 -Publish 后执行 scripts/test-tauri.ps1：真实 WebView 使用隐藏窗口打开带中文、空格和特殊字符的 PNG、QOI 与 PCM WAV，分别检查普通和快捷模式下的图片尺寸、QOI 回退与音频播放时间大于零。可传 -ExtraMedia 路径数组，用 -ExpectFallback 指定必须触发回退的样本。退出时检查临时媒体文件已释放。批量验证可用 -KeepGoing 收集所有失败，任一失败仍使脚本报错。测试子进程使用隔离目录；退出 42 表示媒体断言匹配，43 为失败，超时失败。
- scripts/test-rune-preview.ps1：在已解锁的交互式 Windows 桌面运行。用 1920×1080 单色 PNG 打开独立窗口，检查 Rune 窗口类型、图像中心颜色、客户区顶边和置顶状态，分别定向发送 Esc、空格和系统关窗并确认进程退出。脚本会短暂显示窗口，不发送全局按键。上面的 WebView 测试通过 `PPN_SMOKE_MEDIA` 单独覆盖兼容路径。
- scripts/test-background.ps1：独立命名空间，验证隐藏、单例、关闭和重启；此模式不注册物理按键桥。因此不能代替资源管理器实窗验收。
- 额外 ABI 测试：cargo build --release --locked 后运行 dotnet run --project tests/NativeSmoke -c Release。tests/Adapters 是兼容测试辅助代码，不是桌面播放器的生产路径。
- 扩展夹具：完成前端构建后在 ui-ts/src-tauri 下执行 cargo build --release --locked --features tauri/custom-protocol --example check_raster；回根目录依次运行 dotnet run --project tests/FormatFixtures -c Release、dotnet run --project tests/ExtendedFormatFixtures -c Release。后者直接对 Rust 输出作逐像素比较。用 scripts/test-formats.ps1 -Manifest 相对路径进行实际 WebView 验证。
- 音视频：将 PPN_FFMPEG 设为 ffmpeg.exe 绝对路径，PPN_VIDEO_FIXTURE 设为视频样本路径，在 ui-ts/src-tauri 下执行 `cargo test --release --locked --features tauri/custom-protocol --lib media::tests::real_ -- --ignored`。验证视频首帧及 AIFF、CAF、AC3 转码后的非静音 PCM。仅验证音频时使用 real_audio，无需视频样本。这些可选测试不计入默认通过数。
- 归档在 docs/history-040/scripts/ 中的 test-beta-ui、test-preview-lifetime、test-video-backends、test-splash、test-ui-variants 需要旧 WinUI 遥测，仅适用于历史产物。0.4.0 的证据见 history-040，不是新版测试结果。

离线 MSI 检查不是安装。升级、双击、物理输入、高 DPI、性能和干净机器部署仍应在独立 Windows 测试机验证。

### 可选界面回归与浏览器计时

Windows 上使用已安装的 Edge。测试在独立配置下读取本地生产构建，不启动 HTTP 服务。Playwright 仅供测试，可通过 `PW_CORE` 指定已有的 `playwright-core` 目录。以下示例将它单独安装在 `artifacts` 中。

```powershell
npm.cmd install --prefix ./artifacts/browser-tests --no-save --no-package-lock --no-audit --no-fund playwright-core@1.62.1
$env:PW_CORE = (Resolve-Path ./artifacts/browser-tests/node_modules/playwright-core).Path
Push-Location ui-ts
try {
    npm.cmd ci
    npm.cmd run build
    npm.cmd run test:ui
    $env:PPN_TOUCH = '1'
    try { npm.cmd run test:ui } finally { Remove-Item Env:PPN_TOUCH }
    $env:PPN_ROUNDS = '20'
    npm.cmd run bench:ui -- dist ../artifacts/browser-results.json
} finally { Pop-Location }
```

`test:ui` 覆盖 320–1440 CSS 像素宽度、四种布局、浅色和深色文字对比度、高对比度开关、中文输入法合成事件、后台排序、连续导入、键盘与虚拟滚动。设置 `PPN_TOUCH=1` 可在 125% 设备缩放下模拟触控，检查常用按钮、筛选和进度条的触控尺寸。测试会生成带已知颜色的 WebM，核对跨页和切换布局后的缩略图像素。若将 `PPN_VIDEO_FIXTURE` 设为可由 Edge 播放的本地视频绝对路径（例如 10 秒 H.264 MP4），还会验证暂停、进度拖动、静音、临时倍速和播放器关闭后的资源释放。

`bench:ui` 接受构建目录和可选的 JSON 输出路径。每轮使用 2 万个音频文件对象和 1000 张 SVG，记录拖放、搜索、下一帧回调、方向键、预览、挂载条目和对象 URL 数量。样本创建、文件选择器和磁盘访问不计入浏览器导入时间。同一次运行会复用浏览器进程。如需单测首次导入，将 `PPN_ROUNDS` 设为 `1`，每次另启 `bench:ui` 并使用不同的输出文件名。桌面目录扫描、原生解码和计时边界另见[性能与界面复查](PERFORMANCE-051.md)。

### 可选桌面版计时

先用 `./scripts/build.ps1 -Publish` 生成 Release 程序。沿用上节的 `PW_CORE`，显示区域需能容纳右侧预览栏。

在 `ui-ts` 目录运行 `npm.cmd run test:launch -- ../artifacts/tauri-app/PotPlayerNext.exe`，验证用命令行直开目录时跳过首页插图，路径不存在时能在首页重新选择目录。这项检查无需 FFmpeg。

回到项目根目录，将 `PPN_FFMPEG` 指向本机可执行文件，用来生成 4000 × 3000 的 JPEG 测试图。

```powershell
$env:PPN_FFMPEG = (Resolve-Path 'D:\Tools\ffmpeg.exe').Path
$env:PPN_ROUNDS = '20'
$env:PPN_BENCH_VIDEO = '1'
Push-Location ui-ts
try {
    npm.cmd run bench:desktop -- ../artifacts/tauri-app/PotPlayerNext.exe ../artifacts/desktop-results.json
} finally { Pop-Location }
```

脚本在 `artifacts` 下创建独立目录，生成 21,001 个空 WAV 和 100 份同图 JPEG。它仅连接自己启动的隐藏 WebView2 测试进程，核对截断、搜索命中、选中位置及图片尺寸，结束时清理临时目录。JSON 包含程序和样图的 SHA-256、运行环境、逐次耗时与分位数。轮数范围为 1–30。比较两个版本时，使用同一脚本、机器和窗口尺寸，串行运行并避开编译任务。

`PPN_BENCH_VIDEO=1` 会额外生成含 AAC 音轨的 H.264 和 MPEG-2 视频，分别测量封装转换与强制转码，再检查临时文件是否释放。需要本机 FFmpeg 支持 libx264、mpeg2video 和 AAC。可省略这个变量，只测目录、搜索和图片。

### 视频网格内存

沿用上节的 `PW_CORE` 和 `PPN_FFMPEG`。本测试还需要 PowerShell 7（`pwsh.exe`）。在项目根目录运行以下命令。

```powershell
Push-Location ui-ts
try {
    npm.cmd run bench:grid -- ../artifacts/tauri-app/PotPlayerNext.exe ../artifacts/video-grid.json
} finally { Pop-Location }
```

脚本在独立实例中等首页首次内容绘制完成，再等 2 秒，打开 100 份相同的 3 秒 H.264 / AAC 视频。标准列表等待 3 秒，切到影院网格等待 4 秒，随后每秒向下滚动一屏，共 6 次。最后一次滚动后等 4 秒取样，再空闲 60 秒取样。每个阶段都检查可见缩略图是否已挂载画布或有可用视频帧。画布像素另由 `test:ui` 检查。

内存按主程序及其 WebView2 实例各进程的 `PrivateMemorySize64` 求和，单位为 MiB。结果包含 GPU 进程的私有内存，并非独占显存或物理工作集。请在同一机器、显示比例和窗口尺寸下串行比较，避免同时运行多个测试。脚本在检查完成后释放测试目录。

### 带音轨的视频回退回归

WebView2 有时能读出音轨但无法显示视频，也不会触发错误。用带 AAC 音轨的 MPEG-2 视频验证：普通和快捷模式均须取得 160×128 画面，不能只靠音频进度通过。在仓库根目录配置好 `PPN_FFMPEG` 并发布后运行：

```powershell
$clip = Join-Path (Resolve-Path artifacts) ("mpeg2-aac-" + [guid]::NewGuid().ToString("N") + ".mp4")
& $env:PPN_FFMPEG -nostdin -n -v error -f lavfi -i testsrc2=size=160x128:rate=25 -f lavfi -i anullsrc=r=48000:cl=stereo -t 1 -c:v mpeg2video -c:a aac $clip
if ($LASTEXITCODE) { throw '无法生成回归样本' }
./scripts/test-tauri.ps1 -ExtraMedia @($clip) -Dimensions @{ $clip = '160x128' }
```
