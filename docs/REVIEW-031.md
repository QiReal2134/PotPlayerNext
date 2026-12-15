# 0.3.1 审查修复

2026-10-11；用户要求修复只读全仓审查发现的三项问题。没有实施功能建议，也没有推送、发布或更换用户现有安装。

## 修复

- `Services/ImageLoader.cs`：SVG raster size 的 `int` 经过预算约束后 checked 转 `uint`，修复 `LoadedImage` 解码尺寸参数的编译错误。
- `PreviewWindow.xaml.cs` / `PreviewMediaGeometry.cs`：每次发布解码源都同步原始 EXIF 尺寸并重算布局；几何变化清除旧图片平移锚点，不重置用户窗口或缩放、不打断正在进行的窗口拖动。
- `PreviewWindow.xaml.cs` / `PreviewInitialPlacement.cs`：初始居中之后观察 native bounds；首帧适配同步复查并完成一次性 gate。加载中移动或拉伸（包括移动后返回原位置）会跳过自动居中/尺寸调整，应用自身后续适配通知不再改变决定。

## 验证

- Rust 13 项、fmt/Clippy、真实 Rust DLL/C# ABI 和 WinUI 自包含发布通过；Windows symlink fixture 的权限限制仍不作为实际 symlink 成功证明。
- 111 项生产逻辑检查通过，包含新增 12 项 placement/geometry 回归。旧 0.3.1 构建失败记录保留，不用其逻辑测试通过代替 WinUI 编译。
- PNG/JPEG/GIF/TIFF/BMP/JPEG XR/SVG/ASF-WMV 八种真实 fixture 的 WinUI 解码、原始尺寸和首次键盘目标检查通过；不证明所有安装 codec、动画帧或视觉质量。
- 正常打开及快捷预览各 3 轮图片/视频，共 12 次文件路径、启动路径、解码、焦点和窗口属性检查通过。
- 同一 6000×4000 PNG，正常/快捷各 5 个独立进程，共 10 次 opt-in self-close，关闭后事件与退出码 0 通过，用户设置摘要未变化；首帧实际 1536×1024，原始尺寸保留 6000×4000。没有强制 GC 或裁剪 working set，没有旧版对照，不宣称整体内存改善或同进程不存在泄漏。
- 复用唯一只读审查员，确认三项在代码层面闭环，未发现修复引入的高置信度新问题；审查员没有构建、运行测试或修改文件。

受测 DLL SHA256：`A79F984C26B16E4204974ED518714E7DCBE1EF68BFD20BC6BEF6F5904E656A6B`。候选目录 `artifacts/release-031-fixes`；构建、格式、两种启动和生命周期证据位于 `artifacts/fixes-031`，报告绑定同一 DLL。

## 未验证

未恢复停止的 Computer Use、未注入输入、不操作真实安装/后台/Run/UserChoice。加载期间的物理拖动、原地编辑 EXIF 后实际缩放、关闭中正在解码、同一后台进程重复预览、多 DPI/多屏、Explorer 实际 Space/Esc 和新 MSI 安装维护仍需实窗或独立环境验收。
