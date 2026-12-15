# Extended decoder provenance and distribution gates

This records the local candidate's pinned dependencies, not a completed public-release audit.

## Exact package/source pins

| Package | Version | Source commit |
| --- | --- | --- |
| FFmpegInteropX | 2.1.0.81200 | Desktop selector; wrapper repository below |
| FFmpegInteropX.Desktop.Lib | 2.1.0 | `841fc8e79346a235906f1dbd45be53034b2e2f52` |
| FFmpegInteropX.Desktop.FFmpeg | 8.1.2 | `38b88335f99e76ed89ff3c93f877fdefce736c13` |

The wrapper and native FFmpeg commits above are taken from the restored packages' repository metadata, retained as `PACKAGE-METADATA.nuspec` beside these notices. The FFmpeg package is independently versioned: do not substitute the wrapper's FFmpeg gitlink for the package's declared FFmpeg commit.

- Wrapper source: https://github.com/ffmpeginteropx/FFmpegInteropX/tree/841fc8e79346a235906f1dbd45be53034b2e2f52
- Native FFmpeg source: https://github.com/FFmpeg/FFmpeg/tree/38b88335f99e76ed89ff3c93f877fdefce736c13
- Official pinned build recipe: https://github.com/ffmpeginteropx/FFmpegInteropX/blob/841fc8e79346a235906f1dbd45be53034b2e2f52/Build-FFmpeg.ps1
- Wrapper recipe: https://github.com/ffmpeginteropx/FFmpegInteropX/blob/841fc8e79346a235906f1dbd45be53034b2e2f52/Build-FFmpegInteropX.ps1
- Recipe submodules: https://github.com/ffmpeginteropx/FFmpegInteropX/blob/841fc8e79346a235906f1dbd45be53034b2e2f52/.gitmodules
- Build instructions: https://github.com/ffmpeginteropx/FFmpegInteropX/blob/841fc8e79346a235906f1dbd45be53034b2e2f52/README-BUILD.md
- Distribution guidance: https://ffmpeg.org/legal.html

The official recipe supports explicitly selecting `FFmpegCommit`. The links record a reproducible source snapshot/recipe reference; the NuGet metadata does not independently attest the producer's exact compiler/toolchain revisions, transitive library versions or command invocation. Rebuilding a byte-identical package from that recipe has not been demonstrated here.

## Observed binary configuration

The published x64 `avcodec-62.dll` was activated in a bounded headless local probe. `avcodec_license()` returned `LGPL version 2.1 or later`. `avcodec_configuration()` returned:

```text
--toolchain=msvc --disable-doc --arch=x86_64 --enable-shared --enable-cross-compile --enable-debug --enable-zlib --enable-bzlib --enable-lzma --enable-libxml2 --enable-iconv --enable-libdav1d --enable-openssl --enable-hwaccels --enable-d3d11va --disable-dxva2 --disable-gpl --disable-version3 --target-os=win32 --pkg-config=/c/Source/FFmpegInteropX/Intermediate/pkg-config.exe --prefix=/c/Source/FFmpegInteropX/Output/FFmpegDesktop/x64 --disable-encoders --disable-programs --disable-devices --extra-cflags='-MD -DLZMA_API_STATIC -D_WINDLL -wd"4267" -wd"4133" -wd"4334" -wd"4101" ' --extra-cxxflags='-MD -DLZMA_API_STATIC -D_WINDLL -wd"4267" -wd"4133" -wd"4334" -wd"4101" ' --extra-ldflags=' -APPCONTAINER:NO -MACHINE:x64 Ws2_32.lib Advapi32.lib User32.lib dxguid.lib'
```

All eight package component license texts are copied byte-for-byte, including any text that applies to source tools rather than proving a compiled feature. The native build enables zlib, bzip2, lzma, libxml2, iconv, dav1d and OpenSSL. Before binary distribution, resolve the exact corresponding source/patches for those embedded dependencies as well as FFmpeg; the wrapper snapshot's gitlinks alone must not be misrepresented as verified native-package dependency versions.

## Replacement and relinking

- The libraries remain separate DLLs rather than being statically linked into PotPlayerNext: `avcodec-62.dll`, `avdevice-62.dll`, `avfilter-11.dll`, `avformat-62.dll`, `avutil-60.dll`, `swresample-6.dll`, `swscale-9.dll` and `FFmpegInteropX.dll`.
- Keep LGPL notices, complete license text and required exact corresponding library source/build material available with the distributed binary under the applicable license terms. A generic upstream home page is not a corresponding-source archive.
- Users can rebuild and replace ABI-compatible app-local DLLs. Preserve architecture, filenames and exported ABI; major-version ABI changes may also require rebuilding the Apache-licensed wrapper and the GPL-licensed application from their available source.
- PotPlayerNext does not checksum-lock these libraries at runtime, prohibit modified-library debugging or impose an EULA preventing the replacement/relinking rights required by LGPL. The build verification hash check verifies the candidate's provenance; it is not enforced against a recipient's modified runtime.
- If FFmpeg or embedded LGPL libraries are changed, retain the changes and the build/relink material required by those licenses. If linkage or build flags are changed, re-evaluate the obligations; do not assume this shared, non-GPL configuration still applies.

## Runtime and release limitations

The fallback activated and decoded a local MP4 on this development host. The native CRT imports include `MSVCP140.dll`, `CONCRT140.dll`, `VCRUNTIME140_1.dll` and `VCRUNTIME140.dll`; the host has the official runtime. A clean machine without that runtime was not validated. The self-contained .NET/Windows App SDK publish does not imply these native prerequisites are included.

This candidate does not copy, download or install CRT binaries. The optional fallback requires the official supported x64 Visual C++ runtime on the destination machine; the normal Windows media path does not initialize FFmpeg. License reference documents are not proof of CRT redistribution entitlement. Before a public binary release, complete the corresponding-source material and deployment/license checks rather than treating this local probe as release approval.
