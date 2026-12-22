# PotPlayerNext 0.5.1

**qireal** · Windows x64 图片查看器和音视频播放器。独立静态图快捷预览使用 Rust + Rune，媒体库和兼容查看器使用 Tauri 2、TypeScript 和 WebView2。它不是 PotPlayer 或 ImageGlass 的源码分支，也不包含这两个产品的二进制。项目采用 GPL-3.0-only。

## 使用

- 运行 PotPlayerNext.exe。Ctrl+O 打开单个文件，Ctrl+Shift+O 打开文件夹，Ctrl+L 输入路径，Ctrl+F 搜索。目录只扫描第一层，最多列出 20,000 项；直开文件不扫描父目录。
- 在媒体库用方向键选择文件，Home / End 跳到首尾，Page Up / Down 翻页。影院网格的 ↑ / ↓ 按行移动。搜索后按 ↓ 回到结果列表，按 Enter 快捷预览首项。
- 列表中按空格快捷预览，双击或 Enter 正常打开。预览时 Esc 关闭，Page Up / Down 切换当前列表中的文件。滚轮缩放，拖动平移，R 适应窗口，双击图片或按 1 切换原始尺寸。
- **实况照片**：直接打开带短片的 JPEG、HEIC、HEIF 或 AVIF；分开导出的照片和短片放在同一文件夹并保持同名，如 `IMG_1234.HEIC` 与 `IMG_1234.MOV`。在带「实况」标记的照片上点击「播放实况」或按 **L**，再按一次返回照片，播完也会自动返回。默认静音，播放时按 **M** 切换声音。普通预览也可用空格播放；快捷预览仍用空格关闭。
- 媒体库可分别筛选图片、视频和音频。音频和视频正常打开时按空格播放或暂停，快捷预览时按空格关闭。←/A 后退，→/D 前进，长按 250ms 临时两倍速，F 全屏，M 静音。设置中调节步长、倍速和预览控制条。
- 默认标准列表、无色调。可选工作台、紧凑列表、影院网格和六种色调。兼容旧版 PascalCase 设置；关闭实验布局后不应用其候选样式。设置保存在 %LOCALAPPDATA%\PotPlayerNext\settings.json。
- MSI 为当前用户注册可选文件关联和资源管理器空格预览，不强制改变默认应用。可在设置中关闭登录启动。便携版需要保留同目录 PreviewHost.exe；只有明确开启后台集成时才写入其登录启动项。
- 命令行支持裸路径、`-- "路径"`、`--preview -- "路径"`、`--background` 和 `--stop-background`。快捷预览无标题栏并置顶。后台桥接仅处理预览按键，不记录按键内容。
- 资源管理器空格和 `--preview` 优先用 Rune 打开 PNG、BMP、QOI、普通 JPEG、GIF 和 WebP 等文件，包括受支持的 APNG 动画。JPEG 有同名短片或附加数据、超出原生解码预算或原生预览不可用时，转入兼容查看器。Esc 或空格关闭独立预览窗口。媒体库内预览关闭后仍回到列表。

**运行要求**：Windows 10 2004+ / Windows 11 x64，WebView2 Runtime；后台助手使用 Windows 自带 .NET Framework 4.x。FFmpeg 非必需、未随包分发。可识别 107 个视频、84 个音频和 64 个图片后缀，实际播放取决于编码和运行环境。若需扩展音视频支持，设置进程环境变量 PPN_FFMPEG 为 ffmpeg.exe 的绝对路径，或将自行准备的版本放在播放器旁，重启应用。见[格式与限制](docs/FORMATS.md)。

## 构建与验证

安装 Rust stable MSVC x64（含 rustfmt、Clippy）、VS C++ Build Tools 与 Windows SDK、Node 22.6+（建议 24）、.NET SDK 10 和 .NET 8 运行时。使用 PowerShell 7 在仓库根运行：

```powershell
./scripts/build.ps1 -TestOnly
./scripts/build.ps1 -Publish
./scripts/test-background.ps1
./scripts/test-tauri.ps1
./scripts/test-rune-preview.ps1
./scripts/build-installer.ps1 -SkipBuild
./scripts/inspect-installer.ps1
./scripts/package-release.ps1
```

桌面产物在 artifacts/tauri-app，安装器、便携包、源码和校验文件在 artifacts/installer。单独开发前端：进入 ui-ts，运行 npm ci 和 npm run tauri -- dev；浏览器模式需要同时选择配对文件或导入所在文件夹，不包含 Rust 解码和系统集成。更新应用图标时请先按[图标说明](docs/design/LOGO.md)生成 ICO。

[性能与界面复查](docs/PERFORMANCE-051.md) · [测试说明](docs/VALIDATION.md) · [发布说明](docs/RELEASING.md) · [第三方组件](THIRD-PARTY-NOTICES.md) · [历史 WinUI 版本记录](docs/history-040/README.md)
