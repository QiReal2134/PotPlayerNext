# Actual local MediaPlayer open + backend selection + graceful lifetime evidence.
# No input injection, system changes, or termination of processes not created here.
param([Parameter(Mandatory=$true)][string]$Executable,
      [string]$Manifest='artifacts/extended-video-fixtures/410abe65256f428985212e3c77f9170c/manifest.json')
$ErrorActionPreference='Stop'
$root=[IO.Path]::GetFullPath((Split-Path $PSScriptRoot -Parent))
function WorkspacePath([string]$Value) {
    $path=[IO.Path]::GetFullPath($(if ([IO.Path]::IsPathRooted($Value)) { $Value } else { Join-Path $root $Value }))
    if (!$path.StartsWith($root+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)) { throw 'Only workspace test files are allowed.' }
    if (!(Test-Path -LiteralPath $path -PathType Leaf)) { throw "Missing test file: $path" }
    return $path
}
function SettingsHash {
    $path=Join-Path $env:LOCALAPPDATA 'PotPlayerNext/settings.json'
    if (Test-Path -LiteralPath $path) { return (Get-FileHash -LiteralPath $path).Hash }
    return $null
}
function Events([string]$Path) {
    if (Test-Path -LiteralPath $Path) {
        foreach ($line in Get-Content -LiteralPath $Path) { try { $line | ConvertFrom-Json } catch { } }
    }
}
$exe=WorkspacePath $Executable
$manifestData=Get-Content -LiteralPath (WorkspacePath $Manifest) -Raw | ConvertFrom-Json
if (!$manifestData.passed) { throw 'Fixture manifest failed.' }
$directory=Join-Path $root ('artifacts/video-backends/'+[guid]::NewGuid().ToString('N'))
[void](New-Item -ItemType Directory -Path $directory)
$before=SettingsHash
$fixtures=@([pscustomobject]@{path=$manifestData.source.path; sha256=$manifestData.source.sha256; format='MP4'; width=640; height=480}) + @($manifestData.fixtures | Where-Object status -eq 'created')
$runs=@(); $failure=$null
try {
    foreach ($fixture in $fixtures) {
        $path=WorkspacePath $fixture.path
        if ((Get-FileHash -LiteralPath $path).Hash -ne $fixture.sha256) { throw 'Fixture digest differs.' }
        foreach ($quick in @($false,$true)) {
            $eventsPath=Join-Path $directory ([guid]::NewGuid().ToString('N')+'.jsonl')
            $info=[Diagnostics.ProcessStartInfo]::new($exe); $info.UseShellExecute=$false
            foreach ($key in @($info.Environment.Keys | Where-Object { $_ -like 'PPN_TEST_*' })) { [void]$info.Environment.Remove($key) }
            if ($quick) { $info.ArgumentList.Add('--preview') }
            $info.ArgumentList.Add('--'); $info.ArgumentList.Add($path)
            $info.Environment['PPN_TEST_EVENTS']=$eventsPath
            $info.Environment['PPN_TEST_CLOSE_AFTER_MS']='1500'
            $process=[Diagnostics.Process]::Start($info)
            try {
                $watch=[Diagnostics.Stopwatch]::StartNew(); $opened=$null; $modules=@()
                while ($watch.Elapsed.TotalSeconds -lt 30 -and !$process.HasExited) {
                    $events=@(Events $eventsPath)
                    if ($events | Where-Object name -in @('preview-error','operation-error','ui-unhandled-error','library-window-created','splash-started')) { throw 'Unexpected error or library startup.' }
                    $opened=$events | Where-Object name -eq 'video-opened' | Select-Object -Last 1
                    if ($opened) {
                        $process.Refresh()
                        $modules=@($process.Modules | Where-Object ModuleName -Match '^(avcodec|avformat|avutil|swscale|swresample|FFmpegInteropX\.dll)' | ForEach-Object ModuleName)
                        break
                    }
                    Start-Sleep -Milliseconds 50
                }
                if (!$opened -or $opened.data.width -ne $fixture.width -or $opened.data.height -ne $fixture.height) { throw 'No correctly sized actual MediaPlayer open.' }
                if ($fixture.format -eq 'MP4' -and ($opened.data.engine -ne 'windows' -or $modules.Count)) { throw 'System MP4 unnecessarily loaded the extended native engine.' }
                if ($fixture.extension -eq '.flv' -and ($opened.data.engine -ne 'ffmpeg' -or !$modules.Count)) { throw 'Real FLV did not prove the extended backend.' }
                if (!$process.WaitForExit(10000) -or $process.ExitCode -ne 0) { throw 'Video window did not exit gracefully.' }
                $events=@(Events $eventsPath)
                if (!($events | Where-Object name -eq 'preview-test-closed') -or ($events | Where-Object name -in @('preview-error','operation-error','ui-unhandled-error'))) { throw 'Missing graceful cleanup or late media failure.' }
                if (@($events | Where-Object name -eq 'video-fallback-started').Count -gt 1) { throw 'More than one fallback attempt.' }
                $runs+=@{format=$fixture.format; quickPreview=$quick; passed=$true; engine=$opened.data.engine; nativeModules=$modules; exitCode=$process.ExitCode; events=$eventsPath}
                Write-Output "PASS: $($fixture.format), preview=$quick, $($opened.data.engine), graceful exit 0."
            } finally { if (!$process.HasExited) { $process.Kill(); [void]$process.WaitForExit(5000) }; $process.Dispose() }
        }
    }
} catch { $failure=$_.Exception.Message }
finally {
    $after=SettingsHash
    if ($before -ne $after) { $failure='User settings changed.' }
    @{passed=($null -eq $failure); dllSha256=(Get-FileHash (Join-Path ([IO.Path]::GetDirectoryName($exe)) 'PotPlayerNext.dll')).Hash; settingsUnchanged=($before -eq $after); scope='Real local backend selection/native module load and graceful independent-process lifetimes, not visual/keyboard/clean-machine acceptance'; failure=$failure; runs=$runs} | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $directory 'results.json')
    Write-Output "Video backend report: $directory/results.json"
}
if ($failure) { throw $failure }
