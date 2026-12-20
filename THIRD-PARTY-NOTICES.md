# PotPlayerNext 0.5.1 notices

Original application code: GPL-3.0-only. See LICENSE (LICENSE.txt in the binary distribution). PotPlayer and ImageGlass are not bundled.

The desktop viewer uses Tauri 2, tauri-plugin-dialog, the Rust image crate, tempfile and their dependencies. DEPENDENCIES.txt is generated from the locked Windows Cargo dependency graph and the installed @tauri-apps/api and @tauri-apps/plugin-dialog runtime packages. It includes the declared license identifiers and available package-root notices. The source archive contains both Cargo lockfiles and the npm lockfile.

Windows WebView2 Runtime and the system .NET Framework used by PreviewHost are platform prerequisites, not bundled installers. FFmpeg is an optional separately supplied executable. This binary distribution does not include FFmpeg, FFmpegInteropX, Windows App SDK or a .NET runtime. Historical WinUI notices are retained under docs/history-040 in the source tree.

## Rune (native image quick preview)

Source: https://github.com/anomalyco/rune/tree/efabe33d6a5978d30e3e839a8b57e0c567672205

MIT License

Copyright (c) 2026 Anomaly

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
