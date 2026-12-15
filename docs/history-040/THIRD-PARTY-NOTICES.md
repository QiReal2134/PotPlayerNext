# PotPlayerNext notices

Original application source is licensed under GPL-3.0-only; the full text is included in LICENSE.txt.
The accompanying source archive contains the application, native core, installer authoring and build scripts.
PotPlayer and ImageGlass binaries or source are not included.

Runtime dependencies retain their own licenses:

Full package license/notice documents are copied from the restored NuGet packages and locked Rust dependencies into the accompanying `licenses` directory by `scripts/collect-notices.ps1`.

- Microsoft .NET 8: MIT, https://github.com/dotnet/runtime/blob/main/LICENSE.TXT
  and third-party notices: https://github.com/dotnet/runtime/blob/release/8.0/THIRD-PARTY-NOTICES.TXT
- Microsoft Windows App SDK / WinUI: https://github.com/microsoft/WindowsAppSDK/blob/main/LICENSE
  and https://github.com/microsoft/microsoft-ui-xaml/blob/main/LICENSE
  NuGet package license/redist terms also apply to their distributed Windows runtime files.
- Rust serde / serde_json: MIT OR Apache-2.0,
  https://github.com/serde-rs/serde and https://github.com/serde-rs/json

Windows system codecs and APIs are supplied by the operating system, not bundled codecs from PotPlayer.
WiX is a build-time installer authoring dependency; it is not a runtime dependency of the player.

## Optional extended video decoder

The ordinary Windows media path does not initialize the FFmpeg engine. The optional fallback uses these independently versioned, pinned packages:

- `FFmpegInteropX` **2.1.0.81200**: Desktop package selector.
- `FFmpegInteropX.Desktop.Lib` **2.1.0**: Apache-2.0. The complete license is included at `licenses/FFmpegInteropX.Desktop.Lib-2.1.0/LICENSE.txt`. The wrapper source is [commit 841fc8e79346a235906f1dbd45be53034b2e2f52](https://github.com/ffmpeginteropx/FFmpegInteropX/tree/841fc8e79346a235906f1dbd45be53034b2e2f52).
- `FFmpegInteropX.Desktop.FFmpeg` **8.1.2**: package metadata declares `LGPL-2.1-or-later AND Zlib AND MIT`. Its FFmpeg source is [commit 38b88335f99e76ed89ff3c93f877fdefce736c13](https://github.com/FFmpeg/FFmpeg/tree/38b88335f99e76ed89ff3c93f877fdefce736c13). The complete, unmodified package component license files (FFmpeg, bzip2, dav1d, iconv, liblzma, libxml2, OpenSSL and zlib) are included recursively under `licenses/FFmpegInteropX.Desktop.FFmpeg-8.1.2/licenses`.

The native x64 binary reports `LGPL version 2.1 or later`, `--enable-shared`, `--disable-gpl`, `--disable-version3`, and disabled encoders/programs/devices. Full observed configuration, pinned source/build links, dependency provenance and replacement/relinking conditions are retained in `licenses/FFmpegInteropX.Desktop.FFmpeg-8.1.2/SOURCE.md`. Package license files are preserved as supplied; a license file's filename alone does not establish which portions were compiled into the binary.

FFmpeg and the wrapper remain separate app-local DLLs. Recipients may rebuild and replace compatible library DLLs, and debug such modifications as required by their applicable licenses; PotPlayerNext imposes no anti-replacement restriction. Preserve the complete notices and provide the exact corresponding library source, patches and build material required by the applicable LGPL terms when distributing these binaries. Pinned repository links and this local candidate's build information are provenance, not a claim that a complete corresponding-source distribution has already been assembled. See [FFmpeg's distribution guidance](https://ffmpeg.org/legal.html).

## Visual C++ runtime deployment prerequisite

The optional FFmpeg fallback requires the official supported **Microsoft Visual C++ 2015-2022 x64 Runtime** on the destination machine unless a separately licensed, validated app-local runtime deployment is supplied. The native imports include `MSVCP140.dll`, `CONCRT140.dll`, `VCRUNTIME140_1.dll` and `VCRUNTIME140.dll`. .NET and Windows App SDK self-contained publishing does not by itself publish these CRT dependencies. The installer does **not** automatically download or install this prerequisite. Obtain it from [Microsoft's supported runtime page](https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist?view=msvc-170), not an individual-DLL download site.

No Visual C++ CRT binaries are copied from the build machine by this repository's scripts. `scripts/verify-media-runtime.ps1` performs read-only file, architecture, hash and notice verification; its report does not imply clean-machine activation or a fully self-contained FFmpeg deployment. The current candidate is locally validated, not a released distribution.

License reference documents and observed installed-redist provenance are retained under `licenses/Microsoft.VC.Runtime-14.44.35211`. These documents do not establish the publisher's entitlement to redistribute CRT files. Microsoft limits redistribution to appropriately licensed Visual Studio users under the applicable product terms; an installed BuildTools component or a valid DLL signature alone is not that evidence. The ordinary Windows media path remains independent of the optional decoder prerequisite. See [Microsoft's redistribution list](https://learn.microsoft.com/en-us/visualstudio/releases/2022/redistribution) and [app-local deployment guidance](https://learn.microsoft.com/en-us/cpp/windows/redistributing-visual-cpp-files?view=msvc-170).
