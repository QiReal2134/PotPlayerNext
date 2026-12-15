# PotPlayerNext 0.5.0 notices

Original application code: GPL-3.0-only. See LICENSE (LICENSE.txt in the binary distribution). PotPlayer and ImageGlass are not bundled.

The desktop viewer uses Tauri 2, tauri-plugin-dialog, the Rust image crate, tempfile and their dependencies. DEPENDENCIES.txt is generated from the locked Windows Cargo dependency graph and the installed @tauri-apps/api and @tauri-apps/plugin-dialog runtime packages. It includes the declared license identifiers and available package-root notices. The source archive contains both Cargo lockfiles and the npm lockfile.

Windows WebView2 Runtime and the system .NET Framework used by PreviewHost are platform prerequisites, not bundled installers. FFmpeg is an optional separately supplied executable. This binary distribution does not include FFmpeg, FFmpegInteropX, Windows App SDK or a .NET runtime. Historical WinUI notices are retained under docs/history-040 in the source tree.
