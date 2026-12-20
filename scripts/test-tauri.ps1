param([string]$Executable='artifacts/tauri-app/PotPlayerNext.exe',[string[]]$ExtraMedia=@(),[hashtable]$Dimensions=@{},[string[]]$MotionMedia=@(),[string[]]$ExpectFallback=@(),[switch]$KeepGoing)
$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot -Parent
$exe=(Resolve-Path $(if ([IO.Path]::IsPathRooted($Executable)) { $Executable } else { Join-Path $root $Executable })).Path
$base=Join-Path $root 'artifacts/tauri-smoke'
$dir=Join-Path $base ([guid]::NewGuid().ToString('N'))
[void](New-Item -Type Directory $dir)
Add-Type -AssemblyName System.Drawing
$png=Join-Path $dir '中文 %1 & 图.png'
$bmp=[Drawing.Bitmap]::new(32,16)
try { $bmp.Save($png,[Drawing.Imaging.ImageFormat]::Png) } finally {$bmp.Dispose()}
$qoi=Join-Path $dir '中文 %1 & 图.qoi'
[IO.File]::WriteAllBytes($qoi,[byte[]](113,111,105,102,0,0,0,2,0,0,0,1,3,0,254,255,0,0,192,0,0,0,0,0,0,0,1))
# One second of silence, mono PCM at 8 kHz. Exercise native audio without an FFmpeg dependency.
$wav = Join-Path $dir '中文 %1 & 音频.wav'
$writer = [IO.BinaryWriter]::new([IO.File]::Create($wav))
try {
    $writer.Write([Text.Encoding]::ASCII.GetBytes('RIFF'))
    $writer.Write(16036)
    $writer.Write([Text.Encoding]::ASCII.GetBytes('WAVEfmt '))
    $writer.Write(16)
    $writer.Write([int16]1)
    $writer.Write([int16]1)
    $writer.Write(8000)
    $writer.Write(16000)
    $writer.Write([int16]2)
    $writer.Write([int16]16)
    $writer.Write([Text.Encoding]::ASCII.GetBytes('data'))
    $writer.Write(16000)
    $writer.Write([byte[]]::new(16000))
} finally { $writer.Dispose() }
$runs=@()
$failures=@()
$motionPaths = @($MotionMedia | ForEach-Object { (Resolve-Path -LiteralPath $_).Path })
$fallbackPaths = @($ExpectFallback | ForEach-Object { (Resolve-Path -LiteralPath $_).Path })
foreach ($file in @($png,$qoi,$wav)+$ExtraMedia+$motionPaths) {
    $path=(Resolve-Path -LiteralPath $file).Path
    foreach ($quick in @($false,$true)) {
        $info=[Diagnostics.ProcessStartInfo]::new($exe)
        $info.UseShellExecute=$false
        $info.WindowStyle=[Diagnostics.ProcessWindowStyle]::Hidden
        $motion = $path -in $motionPaths
        if ($motion) { $info.Environment['PPN_SMOKE_MOTION']='1' }
        else { [void]$info.Environment.Remove('PPN_SMOKE_MOTION') }
        $info.Environment['PPN_SMOKE_MEDIA']=if($path -eq $png){'32x16'}elseif($path -eq $qoi){'2x1'}elseif($path -eq $wav){'audio'}elseif ($Dimensions.ContainsKey($path)) {$Dimensions[$path]}else{'any'}
        $info.Environment['WEBVIEW2_USER_DATA_FOLDER']=Join-Path $dir 'webview'
        $info.Environment['LOCALAPPDATA']=$dir
        $info.Environment['TEMP']=$dir
        $info.Environment['TMP']=$dir
        $requireFallback = $path -in $fallbackPaths -or $path -eq $qoi -or $path.EndsWith('.flv', [StringComparison]::OrdinalIgnoreCase)
        if ($requireFallback) { $info.Environment['PPN_SMOKE_FALLBACK']='1' }
        else { [void]$info.Environment.Remove('PPN_SMOKE_FALLBACK') }
        $escapedPath = $path.Replace('"', '\"')
        if ($escapedPath.EndsWith('\')) { $escapedPath += '\' }
        $info.Arguments = if ($quick) { "--preview -- `"$escapedPath`"" } else { "-- `"$escapedPath`"" }
        $p=[Diagnostics.Process]::Start($info)
        try {
            if (!$p.WaitForExit(45000)) {
                if ($PSVersionTable.PSVersion.Major -ge 6) { $p.Kill($true) } else { & taskkill.exe /PID $p.Id /T /F 2>$null | Out-Null }
                throw "Timed out waiting for decoded media: $path"
            }
            if ($p.ExitCode -ne 42) { throw "Expected matching decoded media (42), got $($p.ExitCode) for $path quick=$quick" }
            if (Get-ChildItem -LiteralPath $dir -Filter 'ppn-*.mp4' -File) { throw "Temporary media left behind: $path quick=$quick" }
            $runs+=@{file=[IO.Path]::GetFileName($path);quick=$quick;motion=$motion;requireFallback=$requireFallback;sha256=(Get-FileHash -LiteralPath $path).Hash;exit=$p.ExitCode}
            Write-Host "PASS: decoded $path quick=$quick motion=$motion"
        } catch {
            if (!$KeepGoing) { throw }
            $failures += @{file=[IO.Path]::GetFileName($path);quick=$quick;error=$_.Exception.Message}
            Write-Warning "$path quick=$quick : $($_.Exception.Message)"
        } finally { $p.Dispose() }
    }
}
@{exeSha256=(Get-FileHash $exe).Hash;runs=$runs;failures=$failures;scope='Hidden Tauri WebView: launch mode, image/video dimensions or audio currentTime > 0; motion requires playback to ended with currentTime > 0. No OS associations or physical keys.'}|ConvertTo-Json -Depth 5|Set-Content "$base/results.json"
if ($failures.Count) { throw "$($failures.Count) media checks failed; see $base/results.json" }
