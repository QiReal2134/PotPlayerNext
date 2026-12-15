# 0.5.0 验证入口

- scripts/build.ps1 -TestOnly：根 Rust 核心、独立 Tauri workspace、严格 Clippy、npm 锁定安装、Node 逻辑测试、TypeScript/Vite、生产按键锁测试及后台助手编译。旧 docs/history-040/tests-CoreLogic/ 中的 WinUI 专属测试源仅作迁移参考，不属于本版通过项。
- scripts/build.ps1 -Publish 后执行 scripts/test-tauri.ps1：真实 WebView 使用隐藏窗口打开带中文、空格和特殊字符的 PNG 与 QOI，检查加载、尺寸、模式和 QOI 回退。可传 -ExtraMedia 路径数组。测试子进程使用隔离目录；退出 42 表示帧断言匹配，43 为失败，超时失败。
- scripts/test-background.ps1：独立命名空间，验证隐藏、单例、关闭和重启；此模式不注册物理按键桥。因此不能代替资源管理器实窗验收。
- 额外 ABI 测试：cargo build --release --locked 后运行 dotnet run --project tests/NativeSmoke -c Release。tests/Adapters 是兼容测试辅助代码，不是桌面播放器的生产路径。
- 扩展夹具：完成前端构建后在 ui-ts/src-tauri 下执行 cargo build --release --locked --features tauri/custom-protocol --example check_raster；回根目录依次运行 dotnet run --project tests/FormatFixtures -c Release、dotnet run --project tests/ExtendedFormatFixtures -c Release。后者直接对 Rust 输出作逐像素比较。用 scripts/test-formats.ps1 -Manifest 相对路径进行实际 WebView 验证。
- 视频：设置 PPN_FFMPEG 和 PPN_VIDEO_FIXTURE 后，在 ui-ts/src-tauri 下执行 cargo test --release --locked --features tauri/custom-protocol media::tests::real_video -- --ignored。该可选测试不计入默认通过数。
- 归档在 docs/history-040/scripts/ 中的 test-beta-ui、test-preview-lifetime、test-video-backends、test-splash、test-ui-variants 需要旧 WinUI 遥测，仅适用于历史产物。0.4.0 的证据见 history-040，不是新版测试结果。

离线 MSI 检查不是安装。升级、双击、物理输入、高 DPI、性能和干净机器部署仍应在独立 Windows 测试机验证。
