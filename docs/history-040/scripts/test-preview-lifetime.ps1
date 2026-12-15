<#
.SYNOPSIS
Measures repeated real PNG preview processes and verifies opt-in graceful self-close.
.DESCRIPTION
Build tests/PreviewFixture first, or supply its workspace manifest. Only workspace
executables/fixtures and this harness's child processes are used. No input is injected.
The legacy baseline may be terminated after a bounded decoded observation interval;
that is recorded separately and is not presented as a graceful-disposal result.
#>
param(
    [Parameter(Mandatory=$true)][string]$Executable,
    [string]$BaselineExecutable='artifacts/release-030/PotPlayerNext.exe',
    [string]$FixtureManifest='',
    [string]$FixtureGenerator='tests/PreviewFixture/bin/Release/net8.0-windows10.0.19041.0/win-x64/PreviewFixture.exe',
    [ValidateRange(1,10)][int]$Repetitions=5,
    [ValidateSet('preview','open')][string[]]$Modes=@('preview','open'),
    [ValidateRange(800,10000)][int]$CloseAfterMs=1500,
    [ValidateRange(10,90)][int]$RunTimeoutSeconds=20,
    [ValidateRange(64,4096)][int]$MaximumDecodeEdge=2560
)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
$root=[IO.Path]::GetFullPath((Split-Path $PSScriptRoot -Parent))
$rootPrefix=$root+[IO.Path]::DirectorySeparatorChar

function Get-WorkspaceFile([string]$Value) {
    $path=[IO.Path]::GetFullPath($(if ([IO.Path]::IsPathRooted($Value)) { $Value } else { Join-Path $root $Value }))
    if (!$path.StartsWith($rootPrefix,[StringComparison]::OrdinalIgnoreCase)) { throw "Only workspace paths are allowed: $path" }
    if (!(Test-Path -LiteralPath $path -PathType Leaf)) { throw "Workspace file does not exist: $path" }
    $item=[IO.FileInfo]::new($path)
    if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'Reparse-point test files are not allowed.' }
    for ($parent=$item.Directory; $null -ne $parent -and !$parent.FullName.Equals($root,[StringComparison]::OrdinalIgnoreCase); $parent=$parent.Parent) {
        if (($parent.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'Reparse-point test directories are not allowed.' }
    }
    return $path
}

function Get-Identity([string]$Path) {
    $dll=Get-WorkspaceFile (Join-Path ([IO.Path]::GetDirectoryName($Path)) 'PotPlayerNext.dll')
    return [ordered]@{
        executable=$Path; executableSha256=(Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash
        dll=$dll; dllSha256=(Get-FileHash -LiteralPath $dll -Algorithm SHA256).Hash
        executableLastWriteUtc=[IO.File]::GetLastWriteTimeUtc($Path).ToString('o')
        dllLastWriteUtc=[IO.File]::GetLastWriteTimeUtc($dll).ToString('o')
        fileVersion=[Diagnostics.FileVersionInfo]::GetVersionInfo($Path).FileVersion
    }
}

function Read-Evidence([string]$Path, [switch]$Final) {
    if (!(Test-Path -LiteralPath $Path -PathType Leaf)) { return }
    $stream=[IO.FileStream]::new($Path,[IO.FileMode]::Open,[IO.FileAccess]::Read,([IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete))
    try {
        $reader=[IO.StreamReader]::new($stream)
        try { $content=$reader.ReadToEnd() } finally { $reader.Dispose() }
    } finally { $stream.Dispose() }
    $lines=$content.Split([char]10)
    for ($index=0; $index -lt $lines.Length; ++$index) {
        $line=$lines[$index].Trim()
        if (!$line) { continue }
        try { $line | ConvertFrom-Json -ErrorAction Stop }
        catch {
            # Only the final in-flight line can be incomplete during an AppendAllText.
            if ($Final -or $index -lt $lines.Length-1) { throw "Malformed evidence JSONL: $Path, line $($index+1)" }
        }
    }
}

function Get-Stats([object[]]$Values) {
    $sorted=@($Values | Sort-Object)
    if ($sorted.Count -eq 0) { return $null }
    $middle=[int][Math]::Floor($sorted.Count/2)
    $median=if ($sorted.Count % 2) { [double]$sorted[$middle] } else { ([double]$sorted[$middle-1]+[double]$sorted[$middle])/2 }
    return [ordered]@{
        count=$sorted.Count; minBytes=[long]$sorted[0]; maxBytes=[long]$sorted[-1]
        medianBytes=[long]$median; meanBytes=[long](($sorted | Measure-Object -Average).Average)
    }
}

function Get-SettingDigest {
    $path=Join-Path $env:LOCALAPPDATA 'PotPlayerNext/settings.json'
    if (Test-Path -LiteralPath $path -PathType Leaf) { return (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash }
    return $null
}

function Stop-OwnedProcess([Diagnostics.Process]$Process) {
    if (!$Process.HasExited) {
        $Process.Kill()
        if (!$Process.WaitForExit(5000)) { throw 'Owned child did not terminate within the cleanup bound.' }
    }
}

$current=Get-WorkspaceFile $Executable
$baseline=if ($BaselineExecutable) { Get-WorkspaceFile $BaselineExecutable } else { $null }
if ($baseline -and $current.Equals($baseline,[StringComparison]::OrdinalIgnoreCase)) { throw 'Current and baseline executable paths must differ.' }
$directory=Join-Path $root ('artifacts/preview-lifetime/'+[guid]::NewGuid().ToString('N'))
[void](New-Item -ItemType Directory -Path $directory)
$started=[DateTimeOffset]::UtcNow
$before=Get-SettingDigest
$runs=[Collections.Generic.List[object]]::new()
$identities=[ordered]@{ current=(Get-Identity $current); baseline=$(if ($baseline) { Get-Identity $baseline } else { $null }) }
$fixture=$null; $failure=$null; $passed=$false; $settingsUnchanged=$null

function Invoke-PreviewRun([string]$Variant, [string]$Mode, [string]$Exe, [int]$Repetition) {
    $eventPath=Join-Path $directory "$Variant-$Mode-$Repetition.jsonl"
    $run=[ordered]@{
        variant=$Variant; mode=$Mode; repetition=$Repetition; executable=$Exe
        eventPath=$eventPath; startedUtc=[DateTimeOffset]::UtcNow.ToString('o')
        passed=$false; processId=$null; exitCode=$null; termination=$null
        decodeObservedMs=$null; decoded=$null; autoCloseEvent=$null
        privateBytes=$null; workingSetBytes=$null; handles=$null
        samples=[Collections.Generic.List[object]]::new(); failure=$null
    }
    $info=[Diagnostics.ProcessStartInfo]::new($Exe)
    $info.UseShellExecute=$false; $info.WorkingDirectory=$root
    if ($Mode -eq 'preview') { $info.ArgumentList.Add('--preview') }
    $info.ArgumentList.Add('--'); $info.ArgumentList.Add($fixture.path)
    $info.Environment['PPN_TEST_EVENTS']=$eventPath
    [void]$info.Environment.Remove('PPN_TEST_CLOSE_AFTER_MS')
    if ($Variant -eq 'current') { $info.Environment['PPN_TEST_CLOSE_AFTER_MS']=$CloseAfterMs.ToString([Globalization.CultureInfo]::InvariantCulture) }
    [void]$info.Environment.Remove('PPN_TEST_UI_STYLE')
    $process=[Diagnostics.Process]::Start($info)
    $run.processId=$process.Id
    $clock=[Diagnostics.Stopwatch]::StartNew()
    $decodeTime=$null; $lastDecode=$null
    try {
        while ($clock.Elapsed.TotalSeconds -lt $RunTimeoutSeconds) {
            $events=@(Read-Evidence $eventPath)
            if ($events | Where-Object name -in @('preview-error','operation-error','ui-unhandled-error','library-window-created','splash-started')) {
                throw 'Preview process reported an error or entered the library/splash path.'
            }
            $decodes=@($events | Where-Object { $_.name -eq 'image-decoded' -and $_.data.width -eq $fixture.width -and $_.data.height -eq $fixture.height })
            if ($decodes.Count -gt 0) {
                $lastDecode=$decodes[-1]
                if ($null -eq $decodeTime) { $decodeTime=$clock.Elapsed.TotalMilliseconds; $run.decodeObservedMs=[Math]::Round($decodeTime,3) }
                $closeObserved=@($events | Where-Object name -eq 'preview-test-closed').Count -gt 0
                if (!$process.HasExited -and !$closeObserved) {
                    try {
                        $process.Refresh()
                        if (!$process.HasExited) {
                            $run.samples.Add([pscustomobject]@{
                                timestampUtc=[DateTimeOffset]::UtcNow.ToString('o')
                                elapsedMs=[Math]::Round($clock.Elapsed.TotalMilliseconds,3)
                                sinceDecodedMs=[Math]::Round($clock.Elapsed.TotalMilliseconds-$decodeTime,3)
                                privateBytes=$process.PrivateMemorySize64; workingSetBytes=$process.WorkingSet64
                                handles=$process.HandleCount; cpuSeconds=$process.TotalProcessorTime.TotalSeconds
                            })
                        }
                    } catch { if (!$process.HasExited) { throw } }
                }
            }
            if ($process.HasExited) { break }
            if ($Variant -eq 'baseline' -and $null -ne $decodeTime -and $clock.Elapsed.TotalMilliseconds-$decodeTime -ge $CloseAfterMs) {
                # Only this Process.Start result is ever terminated. Legacy 0.3.0 has no test timer.
                Stop-OwnedProcess $process; $run.termination='legacy-forced'; break
            }
            Start-Sleep -Milliseconds 100
        }
        if (!$process.HasExited) { throw "Preview did not exit within $RunTimeoutSeconds seconds." }
        $process.WaitForExit()
        $run.exitCode=$process.ExitCode
        $events=@(Read-Evidence $eventPath -Final)
        if ($events | Where-Object { $_.processId -ne $run.processId }) { throw 'Evidence contains another process ID.' }
        if ($events | Where-Object name -in @('preview-error','operation-error','ui-unhandled-error','library-window-created','splash-started')) { throw 'Final preview evidence contains an error or incorrect startup path.' }
        $activated=@($events | Where-Object { $_.name -eq 'preview-activated' -and $_.data.fileToken -eq $fixture.fileToken })
        $decodes=@($events | Where-Object { $_.name -eq 'image-decoded' -and $_.data.width -eq $fixture.width -and $_.data.height -eq $fixture.height })
        if ($activated.Count -eq 0 -or $decodes.Count -eq 0 -or $run.samples.Count -eq 0) { throw 'Actual activation, fixture decode, and live post-decode memory samples are all required.' }
        $lastDecode=$decodes[-1]
        $run.decoded=$lastDecode.data
        $closed=@($events | Where-Object name -eq 'preview-test-closed')
        if ($closed.Count -gt 0) {
            $run.autoCloseEvent=$closed[-1]
            $closedAt=[DateTimeOffset]::Parse($closed[-1].timestampUtc,[Globalization.CultureInfo]::InvariantCulture)
            $beforeClose=[Collections.Generic.List[object]]::new()
            foreach ($sample in $run.samples) {
                if ([DateTimeOffset]::Parse($sample.timestampUtc,[Globalization.CultureInfo]::InvariantCulture) -lt $closedAt) { $beforeClose.Add($sample) }
            }
            $run.samples=$beforeClose
            if ($run.samples.Count -eq 0) { throw 'No memory snapshot preceded graceful-close evidence.' }
        }
        if ($Variant -eq 'current') {
            if ($run.exitCode -ne 0 -or $closed.Count -eq 0) { throw 'Current preview must self-close gracefully with exit code 0 and preview-test-closed evidence.' }
            $decodedWidth=[long]$lastDecode.data.decodedWidth; $decodedHeight=[long]$lastDecode.data.decodedHeight
            $edge=[long]$lastDecode.data.edge
            if ($decodedWidth -le 0 -or $decodedHeight -le 0 -or $edge -le 0 -or $edge -gt $MaximumDecodeEdge -or
                $decodedWidth -gt $edge -or $decodedHeight -gt $edge -or $decodedWidth -gt $fixture.width -or $decodedHeight -gt $fixture.height) {
                throw 'Current decoded pixel dimensions violate the recorded bounded decode contract.'
            }
            $run.termination='graceful-self-close'
        } elseif (!$run.termination) {
            if ($run.exitCode -ne 0 -or $closed.Count -eq 0) { throw 'Baseline exited unexpectedly without graceful-close evidence.' }
            $run.termination='graceful-self-close'
        }
        $run.privateBytes=Get-Stats @($run.samples | ForEach-Object privateBytes)
        $run.workingSetBytes=Get-Stats @($run.samples | ForEach-Object workingSetBytes)
        $run.handles=@{ min=($run.samples.handles | Measure-Object -Minimum).Minimum; max=($run.samples.handles | Measure-Object -Maximum).Maximum }
        $run.passed=$true
        Write-Output "PASS: $Variant $Mode #$Repetition; $($run.termination); post-decode private peak=$($run.privateBytes.maxBytes), working-set peak=$($run.workingSetBytes.maxBytes)."
    } catch {
        $run.failure=$_.Exception.Message
        throw
    } finally {
        if (!$process.HasExited) {
            Stop-OwnedProcess $process; $run.termination='owned-child-failure-cleanup-kill'
        }
        if ($null -eq $run.exitCode) { $run.exitCode=$process.ExitCode }
        $run.completedUtc=[DateTimeOffset]::UtcNow.ToString('o')
        $run.elapsedMs=[Math]::Round($clock.Elapsed.TotalMilliseconds,3)
        $process.Dispose()
        $runs.Add([pscustomobject]$run)
    }
}

try {
    if (!$FixtureManifest) {
        $generator=Get-WorkspaceFile $FixtureGenerator
        $fixtureDirectory=Join-Path $directory 'fixture'
        [void](New-Item -ItemType Directory -Path $fixtureDirectory)
        $info=[Diagnostics.ProcessStartInfo]::new($generator)
        $info.UseShellExecute=$false; $info.CreateNoWindow=$true; $info.WorkingDirectory=$root
        $info.RedirectStandardOutput=$true; $info.RedirectStandardError=$true
        $bundledRuntime=Join-Path $root '.tools/dotnet'
        if (Test-Path -LiteralPath (Join-Path $bundledRuntime 'dotnet.exe') -PathType Leaf) {
            # Framework-dependent fixture helper uses the existing workspace runtime only.
            $info.Environment['DOTNET_ROOT']=$bundledRuntime; $info.Environment['DOTNET_ROOT_X64']=$bundledRuntime
        }
        $info.ArgumentList.Add($fixtureDirectory)
        $child=[Diagnostics.Process]::Start($info)
        $stdout=$child.StandardOutput.ReadToEndAsync(); $stderr=$child.StandardError.ReadToEndAsync()
        try {
            if (!$child.WaitForExit(90000)) { throw 'Bounded PNG fixture generator timed out.' }
            $stdout.GetAwaiter().GetResult() | Set-Content -LiteralPath (Join-Path $directory 'fixture-stdout.txt')
            $stderr.GetAwaiter().GetResult() | Set-Content -LiteralPath (Join-Path $directory 'fixture-stderr.txt')
            if ($child.ExitCode -ne 0) { throw "PNG fixture generator exited $($child.ExitCode)." }
        } finally { Stop-OwnedProcess $child; $child.Dispose() }
        $FixtureManifest=Join-Path $fixtureDirectory 'manifest.json'
    }
    $manifestPath=Get-WorkspaceFile $FixtureManifest
    $fixture=Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
    if (!$fixture.passed -or $fixture.format -ne 'PNG') { throw 'A successful actual PNG fixture manifest is required.' }
    $fixture.path=Get-WorkspaceFile $fixture.path
    $pixels=[long]$fixture.width*[long]$fixture.height
    if ($fixture.width -lt 1 -or $fixture.height -lt 1 -or $fixture.width -gt 8000 -or $fixture.height -gt 8000 -or $pixels -lt 16000000 -or $pixels -gt 64000000) { throw 'Resource fixture must be a bounded 16-64MP PNG, each axis at most 8000.' }
    if ((Get-FileHash -LiteralPath $fixture.path -Algorithm SHA256).Hash -ne $fixture.sha256) { throw 'Fixture SHA256 differs from its manifest.' }
    $header=[byte[]]::new(24)
    $input=[IO.FileStream]::new($fixture.path,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
    try { $input.ReadExactly($header) } finally { $input.Dispose() }
    $signature=@(137,80,78,71,13,10,26,10)
    for ($i=0; $i -lt 8; ++$i) { if ($header[$i] -ne $signature[$i]) { throw 'Fixture has no PNG signature.' } }
    if ([Text.Encoding]::ASCII.GetString($header,12,4) -ne 'IHDR') { throw 'Fixture has no PNG IHDR header.' }
    $width=[long]$header[16]*16777216+[long]$header[17]*65536+[long]$header[18]*256+$header[19]
    $height=[long]$header[20]*16777216+[long]$header[21]*65536+[long]$header[22]*256+$header[23]
    if ($width -ne $fixture.width -or $height -ne $fixture.height) { throw 'PNG header dimensions differ from the manifest.' }
    $token=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($fixture.path)))
    $fixture | Add-Member -NotePropertyName fileToken -NotePropertyValue $token
    $fixture | Add-Member -NotePropertyName manifestPath -NotePropertyValue $manifestPath
    for ($iteration=1; $iteration -le $Repetitions; ++$iteration) {
        foreach ($mode in @($Modes | Select-Object -Unique)) {
            # Alternate launch order to expose, rather than hide, local cache-order effects.
            $variants=if ($iteration % 2) { @('baseline','current') } else { @('current','baseline') }
            foreach ($variant in $variants) {
                if ($variant -eq 'baseline' -and !$baseline) { continue }
                Invoke-PreviewRun $variant $mode $(if ($variant -eq 'current') { $current } else { $baseline }) $iteration
            }
        }
    }
    $passed=$true
} catch {
    $failure=$_.Exception.Message
    throw
} finally {
    $settingsUnchanged=($before -eq (Get-SettingDigest))
    $summaries=[Collections.Generic.List[object]]::new()
    foreach ($variant in @('baseline','current')) {
        foreach ($mode in @($Modes | Select-Object -Unique)) {
            $group=@($runs | Where-Object { $_.passed -and $_.variant -eq $variant -and $_.mode -eq $mode })
            if ($group.Count -eq 0) { continue }
            $summaries.Add([pscustomobject]@{
                variant=$variant; mode=$mode; repetitions=$group.Count
                postDecodePrivatePeak=Get-Stats @($group | ForEach-Object { $_.privateBytes.maxBytes })
                postDecodeWorkingSetPeak=Get-Stats @($group | ForEach-Object { $_.workingSetBytes.maxBytes })
                gracefulCloses=@($group | Where-Object termination -eq 'graceful-self-close').Count
                ownedLegacyKills=@($group | Where-Object termination -eq 'legacy-forced').Count
            })
        }
    }
    $comparisons=@(foreach ($mode in @($Modes | Select-Object -Unique)) {
        $old=@($summaries | Where-Object { $_.variant -eq 'baseline' -and $_.mode -eq $mode })
        $new=@($summaries | Where-Object { $_.variant -eq 'current' -and $_.mode -eq $mode })
        if ($old.Count -gt 0 -and $new.Count -gt 0) {
            [pscustomobject]@{
                mode=$mode
                privateMedianPeakDeltaBytes=$new[0].postDecodePrivatePeak.medianBytes - $old[0].postDecodePrivatePeak.medianBytes
                workingSetMedianPeakDeltaBytes=$new[0].postDecodeWorkingSetPeak.medianBytes - $old[0].postDecodeWorkingSetPeak.medianBytes
            }
        }
    })
    $report=[ordered]@{
        schemaVersion=1; passed=($passed -and $settingsUnchanged); failure=$failure
        startedUtc=$started.ToString('o'); completedUtc=[DateTimeOffset]::UtcNow.ToString('o')
        osVersion=[Environment]::OSVersion.Version.ToString(); logicalProcessors=[Environment]::ProcessorCount
        identities=$identities; fixture=$fixture; settingsUnchanged=$settingsUnchanged
        protocol=@{ repetitions=$Repetitions; modes=$Modes; closeAfterMs=$CloseAfterMs; legacyDecodedObservationMs=$CloseAfterMs; runTimeoutSeconds=$RunTimeoutSeconds; sampleIntervalMs=100; maximumDecodeEdge=$MaximumDecodeEdge; forcedGc=$false }
        scope='Fresh real workspace WinUI PNG processes; observed activation and decode; live post-decode private/working-set snapshots; current opt-in graceful self-close; no computer input, registry/defaults/settings mutation, or external fixtures.'
        limitations=@('One local machine/session, not a universal benchmark or visual acceptance test.', 'Working set includes shared pages; GPU allocations are not counted.', 'Separate fresh processes do not prove absence of a within-process managed/native leak.', 'Legacy baseline termination is not evidence of graceful resource disposal.', 'Sampling is post-decode, not peak decoder transient allocation; launch-order/cache effects remain possible.')
        summaries=$summaries.ToArray(); comparisons=$comparisons; runs=$runs.ToArray()
    }
    $report | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath (Join-Path $directory 'results.json')
    Write-Output "Preview lifetime/resource report: $directory/results.json"
    if (!$settingsUnchanged) { throw 'User settings changed during the read-only preview lifetime test.' }
}
