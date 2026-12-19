# PotPlayerNext · qireal

应用图标用一道透明斜切将播放三角分为两片，表达从照片切换到短片。仅用一种蓝色 `#3165F4`，不加底板、渐变、描边或投影。旧版 WinUI 的 `approved-logo-reference.png` 只作历史留档。

唯一矢量源为 [ui-ts/public/icon.svg](../../ui-ts/public/icon.svg)，画布为 256 × 256。首页、侧栏和浏览器标签直接引用该文件。脚本只读取带纯色 `fill` 的顶层 `path`；修改时请保留可由 WPF Geometry 解析的路径，避免位图、滤镜、字体和分组变换。

在 Windows 的 PowerShell 7 中从仓库根目录运行：

```powershell
./scripts/build-icon.ps1
./scripts/build-installer-art.ps1
```

第一步使用 WPF 超采样生成 `ui-ts/src-tauri/icons/icon.ico`，内含 16、20、24、32、40、48、64、96、128、256 像素的透明 PNG。第二步从最大图层生成安装器横幅和对话框位图；构建 MSI 时也会自动执行。修改 SVG 后应同步提交 ICO，并重新构建桌面应用。
