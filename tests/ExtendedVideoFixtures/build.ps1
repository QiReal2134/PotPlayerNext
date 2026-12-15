param([string]$InputFile = '')
$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
$native = Join-Path $env:USERPROFILE '.nuget/packages/ffmpeginteropx.desktop.ffmpeg/8.1.2/runtimes/win-x64/native'
$include = Join-Path $env:USERPROFILE '.nuget/packages/ffmpeginteropx.desktop.ffmpeg/8.1.2/include'
if (!(Test-Path -LiteralPath $native) -or !(Test-Path -LiteralPath $include)) { throw 'Verified FFmpeg 8.1.2 headers/native package is required; this helper does not install it.' }
if (!$InputFile) {
    $report = Get-Content -LiteralPath (Join-Path $root 'artifacts/media-smoke/results.json') -Raw | ConvertFrom-Json
    if (!$report.passed) { throw 'Existing source fixture evidence did not pass.' }
    $file = ($report.evidence | Where-Object test -eq 'Local H.264 fixture').file
    $InputFile = Join-Path $root ('artifacts/media-smoke/' + $file)
}
$input = [IO.Path]::GetFullPath($InputFile)
$inputRoot = [IO.Path]::GetFullPath((Join-Path $root 'artifacts/media-smoke')) + [IO.Path]::DirectorySeparatorChar
if (!$input.StartsWith($inputRoot, [StringComparison]::OrdinalIgnoreCase) -or !(Test-Path -LiteralPath $input -PathType Leaf)) { throw 'Only an existing workspace media-smoke fixture is allowed.' }
if ((Get-Item -LiteralPath $input).Length -gt 100MB) { throw 'Source fixture exceeds 100 MiB.' }
$run = [guid]::NewGuid().ToString('N')
$output = Join-Path $root ('artifacts/extended-video-fixtures/' + $run)
[void](New-Item -ItemType Directory -Path $output)
$nativeEvidence = foreach ($name in @('avcodec-62.dll','avdevice-62.dll','avfilter-11.dll','avformat-62.dll','avutil-60.dll','swresample-6.dll','swscale-9.dll')) {
    $path = Join-Path $native $name
    if (!(Test-Path -LiteralPath $path -PathType Leaf)) { throw "Missing native dependency: $name" }
    @{ name=$name; sha256=(Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash; bytes=(Get-Item -LiteralPath $path).Length }
}
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio/Installer/vswhere.exe'
if (!(Test-Path -LiteralPath $vswhere)) { throw 'Existing Visual Studio Build Tools are required.' }
$vs = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (!$vs) { throw 'Existing x64 MSVC installation is required.' }
# Changes only this build process environment, never persistent user/system PATH.
& (Join-Path $vs 'Common7/Tools/Launch-VsDevShell.ps1') -Arch amd64 -HostArch amd64 -SkipAutomaticLocation
$exe = Join-Path $output 'fixture.exe'
$object = Join-Path $output 'fixture.obj'
& cl.exe /nologo /std:c++20 /EHsc /O2 /W4 /WX /MD /utf-8 "/external:I$include" /external:W0 (Join-Path $PSScriptRoot 'fixture.cpp') "/Fo$object" "/Fe$exe" /link /INCREMENTAL:NO
if ($LASTEXITCODE) { throw 'Independent fixture helper compilation failed.' }
$fixtures = @()
foreach ($plan in @(@{format='FLV';muxer='flv';extension='.flv'}, @{format='Matroska MKV';muxer='matroska';extension='.mkv'})) {
    $path = Join-Path $output ('fixture-' + $run + $plan.extension)
    $stdout = Join-Path $output ($plan.muxer + '.json')
    $stderr = Join-Path $output ($plan.muxer + '.stderr.log')
    $info = [Diagnostics.ProcessStartInfo]::new($exe)
    $info.UseShellExecute=$false; $info.CreateNoWindow=$true
    $info.RedirectStandardOutput=$true; $info.RedirectStandardError=$true
    foreach ($arg in @($root,$native,$input,$path,$plan.muxer)) { $info.ArgumentList.Add($arg) }
    $process = [Diagnostics.Process]::Start($info)
    $outTask=$process.StandardOutput.ReadToEndAsync(); $errTask=$process.StandardError.ReadToEndAsync()
    try {
        if (!$process.WaitForExit(30000)) { $process.Kill($true); $process.WaitForExit(); throw 'Local fixture remux child exceeded 30 seconds.' }
        $text=$outTask.GetAwaiter().GetResult(); $errorText=$errTask.GetAwaiter().GetResult()
        $text | Set-Content -LiteralPath $stdout -Encoding utf8
        $errorText | Set-Content -LiteralPath $stderr -Encoding utf8
        if ($process.ExitCode -ne 0) { throw "Remux child failed ($($process.ExitCode)): $errorText" }
        $metadata=$text | ConvertFrom-Json
        if (!$metadata.passed -or $metadata.width -ne 640 -or $metadata.height -ne 480 -or $metadata.videoPackets -lt 1 -or $metadata.audioPackets -lt 1) { throw 'Audio/video packet round-trip evidence is incomplete.' }
        $file=[IO.File]::OpenRead($path)
        try { $signature=[byte[]]::new(4); $file.ReadExactly($signature) } finally { $file.Dispose() }
        $valid=if ($plan.muxer -eq 'flv') { $signature[0] -eq 0x46 -and $signature[1] -eq 0x4c -and $signature[2] -eq 0x56 -and $signature[3] -eq 1 } else { $signature[0] -eq 0x1a -and $signature[1] -eq 0x45 -and $signature[2] -eq 0xdf -and $signature[3] -eq 0xa3 }
        if (!$valid) { throw 'Output does not have the true container signature.' }
        $fixtures += @{format=$plan.format;extension=$plan.extension;required=$true;status='created';path=$path;width=640;height=480;sha256=(Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash;bytes=(Get-Item -LiteralPath $path).Length;signatureVerified=$true;encoder='None: lossless encoded-packet stream copy';muxer=$plan.muxer;decoder='FFmpeg demuxer packet round trip only; application playback separately required';durationSeconds=$metadata.durationSeconds;videoCodec=$metadata.videoCodec;audioCodec=$metadata.audioCodec;videoPackets=$metadata.videoPackets;audioPackets=$metadata.audioPackets;packetRoundTrip=$metadata;stdout=$stdout;stderr=$stderr}
        Write-Output "CREATED: true $($plan.format), H.264 + $($metadata.audioCodec), $($metadata.videoPackets) video and $($metadata.audioPackets) audio packets."
    } catch {
        $fixtures += @{format=$plan.format;extension=$plan.extension;required=$true;status='failed';path=$path;reason=$_.Exception.Message;stdout=$stdout;stderr=$stderr}
        Write-Output "FAILED: $($plan.format): $($_.Exception.Message)"
    } finally { if (!$process.HasExited) { $process.Kill($true); $process.WaitForExit() }; $process.Dispose() }
}
$passed=@($fixtures | Where-Object status -ne 'created').Count -eq 0
$manifest=Join-Path $output 'manifest.json'
@{schemaVersion=1;passed=$passed;timestampUtc=[DateTimeOffset]::UtcNow.ToString('o');run=$run;output=$output;scope='Workspace-only actual FLV/Matroska encoded-packet remuxing and demuxer packet round trip; no transcoding or playback claims';source=@{path=$input;sha256=(Get-FileHash -LiteralPath $input -Algorithm SHA256).Hash};helperSha256=(Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash;ffmpeg=@{package='FFmpegInteropX.Desktop.FFmpeg';version='8.1.2';nativeDirectory=$native;dlls=$nativeEvidence};limits=@{inputMiB=100;durationSeconds=20;packets=2000;childTimeoutSeconds=30};fixtures=$fixtures;exclusions=@('No source downloads','No encoder or track synthesis','No OGV renamed from incompatible H.264/AAC','No global PATH or system configuration changes','No UI input or application launch')} | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $manifest -Encoding utf8
Write-Output "Manifest: $manifest"
if (!$passed) { throw 'One or more real container fixtures failed.' }
