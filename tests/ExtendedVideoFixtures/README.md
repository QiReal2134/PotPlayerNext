# 独立真实视频夹具

在仓库根运行 `./tests/ExtendedVideoFixtures/build.ps1`。只使用已有 `artifacts/media-smoke/results.json` 登记的本地 640×480 H.264/AAC MP4，以及已下载的 `FFmpegInteropX.Desktop.FFmpeg` 8.1.2 exact headers/native DLL；不安装或下载依赖。

`fixture.cpp` 动态加载 exact `avformat-62` / `avcodec-62` / `avutil-60`，核对完整 library version 和 decoder-only配置，按 [FFmpeg公开remux示例](https://ffmpeg.org/doxygen/8.0/remux_8c-example.html) 的API阶段复制 codec parameters、重标度timestamp并写入FLV/Matroska muxer。只stream-copy真实视频/音频包，不创建encoder、不补音轨、不把MP4改后缀冒充其他容器；H.264/AAC不尝试冒充OGV。

每次输出为 `artifacts/extended-video-fixtures/<GUID>`；输入/输出≤100MiB、源时长≤20秒、packet≤2000、内部20秒deadline、父进程30秒timeout。DLL search仅在测试child内限制为已下载包目录/System32；构建脚本MSVC环境仅影响当前shell，不修改持久PATH。

输出经真实demuxer再读取并核对音频/视频codec、尺寸和packet count，PowerShell额外核对`FLV\x01`/Matroska EBML签名及SHA256，生成兼容格式启动测试的manifest。`created`表示真实容器/streamcopy及demux packet回归通过；不等于WinUI MediaPlayer、FFmpegInteropX fallback或FrameGrabber已实测，应用播放由另一个测试验收。
