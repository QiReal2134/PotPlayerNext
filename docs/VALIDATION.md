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

### 带音轨的视频回退回归

WebView2 有时能读出音轨但无法显示视频，也不会触发错误。用带 AAC 音轨的 MPEG-2 视频验证：普通和快捷模式均须取得 160×128 画面，不能只靠音频进度通过。在仓库根目录配置好 `PPN_FFMPEG` 并发布后运行：

```powershell
$clip = Join-Path (Resolve-Path artifacts) ("mpeg2-aac-" + [guid]::NewGuid().ToString("N") + ".mp4")
& $env:PPN_FFMPEG -nostdin -n -v error -f lavfi -i testsrc2=size=160x128:rate=25 -f lavfi -i anullsrc=r=48000:cl=stereo -t 1 -c:v mpeg2video -c:a aac $clip
if ($LASTEXITCODE) { throw '无法生成回归样本' }
./scripts/test-tauri.ps1 -ExtraMedia @($clip) -Dimensions @{ $clip = '160x128' }
```
