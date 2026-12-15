<#
.SYNOPSIS
Checks native beta library templates, responsive layout, and bounded theme textures.
.DESCRIPTION
Starts only workspace executables with in-memory PPN_TEST_* environment overrides.
No GUI automation, input injection, screenshots, registry changes, or settings writes.
Only the Process objects created by this script may be terminated. Evidence is
code-level layout/render telemetry, not visual acceptance or a memory benchmark.
#>
param(
    [Parameter(Mandatory=$true)][string]$Executable,
    [Parameter(Mandatory=$true)][string]$Folder,
    [ValidateRange(400,900)][int]$NarrowWidth=640,
    [ValidateRange(901,1800)][int]$WideWidth=1800,
    [ValidateRange(10,90)][int]$RunTimeoutSeconds=30
)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
$root=[IO.Path]::GetFullPath((Split-Path $PSScriptRoot -Parent))
$rootPrefix=$root+[IO.Path]::DirectorySeparatorChar

function Get-WorkspacePath([string]$Value, [switch]$Directory) {
    $path=[IO.Path]::GetFullPath($(if ([IO.Path]::IsPathRooted($Value)) { $Value } else { Join-Path $root $Value }))
    if (!$path.StartsWith($rootPrefix,[StringComparison]::OrdinalIgnoreCase)) { throw "Only workspace paths are allowed: $path" }
    $kind=if ($Directory) { 'Container' } else { 'Leaf' }
    if (!(Test-Path -LiteralPath $path -PathType $kind)) { throw "Workspace $kind does not exist: $path" }
    $item=Get-Item -LiteralPath $path
    if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'Reparse-point test paths are not allowed.' }
    $parent=if ($Directory) { $item.Parent } else { $item.Directory }
    for (; $null -ne $parent -and !$parent.FullName.Equals($root,[StringComparison]::OrdinalIgnoreCase); $parent=$parent.Parent) {
        if (($parent.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'Reparse-point test ancestors are not allowed.' }
    }
    return $path
}

function Get-SettingsDigest {
    $path=Join-Path $env:LOCALAPPDATA 'PotPlayerNext/settings.json'
    if (Test-Path -LiteralPath $path -PathType Leaf) { return (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash }
    return $null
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
            # AppendAllText can expose only its last line partially during a live read.
            if ($Final -or $index -lt $lines.Length-1) { throw "Malformed JSONL: $Path, line $($index+1)" }
        }
    }
}

function Stop-OwnedProcess([Diagnostics.Process]$Process) {
    try {
        if (!$Process.HasExited) {
            $Process.Kill()
            if (!$Process.WaitForExit(5000)) { throw 'Owned child did not terminate within five seconds.' }
        }
    } finally { $Process.Dispose() }
}

function Assert([bool]$Condition, [string]$Message) {
    if (!$Condition) { throw $Message }
}

$templates=@{default='original'; compact='CompactMediaTemplate'; cinema='CinemaMediaTemplate'; workbench='WorkbenchMediaTemplate'}
$presets=@(
    @{id='mist-cyan'; name='雾岚青'; texture='contour-waves'},
    @{id='linen-ivory'; name='亚麻白'; texture='linen-weave'},
    @{id='night-indigo'; name='星夜蓝'; texture='sparse-constellation'},
    @{id='basalt-gray'; name='玄岩灰'; texture='fine-grain'},
    @{id='sunset-amber'; name='暮霞金'; texture='angled-rays'},
    @{id='plum-purple'; name='梅影紫'; texture='plum-arcs'}
)

function Get-ValidatedEvidence([object[]]$Events, [object]$Case, [int]$OwnerId) {
    foreach ($entry in $Events) {
        Assert ($entry.processId -eq $OwnerId) "Evidence belongs to another process for $($Case.name)."
        if ($entry.name -in @('operation-error','ui-unhandled-error','preview-error')) { throw "UI error in $($Case.name): $($entry | ConvertTo-Json -Compress -Depth 5)" }
        Assert ($entry.name -notin @('preview-activated','background-ready')) "Unexpected preview/background startup for $($Case.name)."
    }
    $styleEvents=@($Events | Where-Object name -eq 'library-ui-style')
    $themeEvents=@($Events | Where-Object name -eq 'library-theme')
    if (!$styleEvents.Count -or !$themeEvents.Count) { return $null }
    $workbench=$Case.style -eq 'workbench'
    foreach ($entry in $styleEvents) {
        Assert ($entry.data.effective -eq $Case.style -and $entry.data.experimental -eq ($Case.style -ne 'default')) "Wrong style opt-in for $($Case.name)."
        Assert ($entry.data.template -ceq $templates[$Case.style]) "Wrong native template for $($Case.name)."
        Assert ($entry.data.pane -eq $workbench) "Wrong actual pane visibility for $($Case.name)."
    }
    $laidOut=@($styleEvents | Where-Object { $_.data.width -gt 0 })
    if ($workbench -and !$laidOut.Count) { return $null }
    # Non-workbench styles emit their template evidence during construction; their
    # existing layout callback is workbench-only, so no measured width is claimed.
    $ui=if ($laidOut.Count) { $laidOut[-1].data } else { $styleEvents[-1].data }
    Assert (![double]::IsNaN([double]$ui.width) -and ![double]::IsInfinity([double]$ui.width) -and $ui.width -ge 0) "Invalid root width for $($Case.name)."
    $expectedSidebar=$workbench -and $ui.width -gt 900
    Assert ($ui.sidebarVisible -eq $expectedSidebar -and $ui.sidebar -eq $expectedSidebar) "Sidebar does not follow actual 900 DIP threshold for $($Case.name)."
    $expectedSidebarWidth=if ($expectedSidebar) { if ($ui.width -lt 1100) { 192 } else { 216 } } else { 0 }
    Assert ([Math]::Abs(([double]$ui.sidebarWidth)-$expectedSidebarWidth) -lt 0.5) "Incorrect arranged sidebar column for $($Case.name): $($ui.sidebarWidth)."

    $themeEnabled=$Case.theme -ne 'default'
    foreach ($entry in $themeEvents) {
        Assert ($entry.data.enabled -eq $themeEnabled) "Theme opt-in differs from request for $($Case.name)."
        Assert ($entry.data.shapeCount -ge 0 -and $entry.data.shapeCount -le 96) "Theme shape budget exceeded for $($Case.name)."
        if (!$themeEnabled -or $entry.data.highContrast) {
            Assert ($entry.data.effective -eq 'default' -and $entry.data.shapeCount -eq 0) "Disabled/high-contrast theme retains shapes for $($Case.name)."
        }
    }
    $theme=$themeEvents[-1].data
    if ($themeEnabled) {
        $preset=@($presets | Where-Object id -eq $Case.theme)[0]
        Assert ($theme.id -ceq $preset.id -and $theme.name -ceq $preset.name -and $theme.texture -ceq $preset.texture) "Theme metadata differs for $($Case.name)."
        if (!$theme.highContrast) {
            Assert ($theme.effective -ceq $Case.theme) "Wrong active theme for $($Case.name)."
            if ($theme.shapeCount -eq 0) { return $null }
        }
    }
    $catalog=@($Events | Where-Object { $_.name -eq 'library-catalog-ready' -and $_.data.count -ge 3 })
    $thumbnails=@($Events | Where-Object { $_.name -eq 'thumbnail-bound' -and $_.data.available })
    foreach ($entry in $Events | Where-Object name -eq 'thumbnail-bound') {
        Assert ($entry.data.entries -ge 0 -and $entry.data.entries -le 128 -and $entry.data.estimatedBytes -ge 0 -and $entry.data.estimatedBytes -le 12MB) "Thumbnail cache exceeds its count/byte budget for $($Case.name)."
    }
    if (!$catalog.Count -or $thumbnails.Count -lt 3) { return $null }
    return [pscustomobject]@{ui=$ui; theme=$theme; thumbnails=$thumbnails.Count; catalogCount=$catalog[-1].data.count}
}

$exe=Get-WorkspacePath $Executable
$folderPath=Get-WorkspacePath $Folder -Directory
$dll=Get-WorkspacePath (Join-Path ([IO.Path]::GetDirectoryName($exe)) 'PotPlayerNext.dll')
$artifacts=Get-WorkspacePath 'artifacts' -Directory
$directory=Join-Path $artifacts ('beta-ui/'+[guid]::NewGuid().ToString('N'))
[void](New-Item -ItemType Directory -Path $directory)
$before=Get-SettingsDigest
$identity=[ordered]@{executable=$exe; executableSha256=(Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash; dllSha256=(Get-FileHash -LiteralPath $dll -Algorithm SHA256).Hash}
$cases=[Collections.Generic.List[object]]::new()
foreach ($size in @(@{label='narrow'; width=$NarrowWidth},@{label='wide'; width=$WideWidth})) {
    foreach ($style in @('default','compact','cinema','workbench')) {
        $cases.Add([pscustomobject]@{name="$style-default-$($size.label)"; style=$style; theme='default'; size=$size.label; width=$size.width})
    }
    foreach ($preset in $presets) {
        $cases.Add([pscustomobject]@{name="workbench-$($preset.id)-$($size.label)"; style='workbench'; theme=$preset.id; size=$size.label; width=$size.width})
    }
}
# Prove the theme flag does not implicitly turn on experimental UI.
$cases.Add([pscustomobject]@{name='default-mist-cyan-wide'; style='default'; theme='mist-cyan'; size='wide'; width=$WideWidth})
$runs=[Collections.Generic.List[object]]::new()
$failure=$null
try {
    foreach ($case in $cases) {
        $eventsPath=Join-Path $directory ($case.name+'.jsonl')
        $info=[Diagnostics.ProcessStartInfo]::new($exe)
        $info.UseShellExecute=$false; $info.WorkingDirectory=$root
        $info.ArgumentList.Add('--'); $info.ArgumentList.Add($folderPath)
        foreach ($key in @($info.Environment.Keys | Where-Object { $_ -like 'PPN_TEST_*' })) { [void]$info.Environment.Remove($key) }
        $info.Environment['PPN_TEST_EVENTS']=$eventsPath
        $info.Environment['PPN_TEST_UI_STYLE']=$case.style
        $info.Environment['PPN_TEST_THEME']=$case.theme
        $info.Environment['PPN_TEST_WINDOW_WIDTH']=[string]$case.width
        $process=[Diagnostics.Process]::Start($info)
        try {
            $watch=[Diagnostics.Stopwatch]::StartNew(); $ready=$null
            while ($watch.Elapsed.TotalSeconds -lt $RunTimeoutSeconds) {
                if ($process.HasExited) { throw "$($case.name) exited before acceptance: $($process.ExitCode)." }
                $events=@(Read-Evidence $eventsPath)
                $ready=Get-ValidatedEvidence $events $case $process.Id
                if ($null -ne $ready) { break }
                Start-Sleep -Milliseconds 100
            }
            if ($null -eq $ready) { throw "Missing template/layout/theme/catalog/three-thumbnail evidence for $($case.name): $eventsPath" }
            Start-Sleep -Milliseconds 500
            if ($process.HasExited) { throw "$($case.name) exited after loading." }
            $events=@(Read-Evidence $eventsPath)
            $ready=Get-ValidatedEvidence $events $case $process.Id
            Assert ($null -ne $ready) "Evidence did not remain ready for $($case.name)."
            $process.Refresh()
            $extendedModules=@($process.Modules | Where-Object ModuleName -Match '^(avcodec|avformat|avutil|swscale|swresample|FFmpegInteropX\.dll)' | ForEach-Object ModuleName)
            Assert ($extendedModules.Count -eq 0) "Library startup unnecessarily initialized the extended video engine for $($case.name)."
            $runs.Add([ordered]@{
                name=$case.name; passed=$true; style=$case.style; theme=$case.theme; size=$case.size
                requestedPhysicalWidth=$case.width; actualRootWidth=$ready.ui.width; actualWidthValidated=($case.style -eq 'workbench')
                template=$ready.ui.template; pane=$ready.ui.pane; sidebarVisible=$ready.ui.sidebarVisible; sidebarWidth=$ready.ui.sidebarWidth
                texture=$ready.theme.texture; themeName=$ready.theme.name; shapeCount=$ready.theme.shapeCount; highContrast=$ready.theme.highContrast
                catalogCount=$ready.catalogCount; successfulThumbnails=$ready.thumbnails; processId=$process.Id; events=$eventsPath
                privateBytes=$process.PrivateMemorySize64; workingSetBytes=$process.WorkingSet64
                extendedNativeModules=$extendedModules
            })
            Write-Output "PASS: $($case.name), $($ready.thumbnails) thumbnails, root $($ready.ui.width) DIP, sidebar $($ready.ui.sidebarVisible), $($ready.theme.shapeCount) shapes."
        } catch {
            $runs.Add([ordered]@{name=$case.name; passed=$false; style=$case.style; theme=$case.theme; size=$case.size; events=$eventsPath; error=$_.Exception.Message})
            throw
        } finally { Stop-OwnedProcess $process }
        Assert ((Get-SettingsDigest) -eq $before) "User settings SHA256 changed during $($case.name)."
    }
    $workbenchRuns=@($runs | Where-Object { $_.passed -and $_.style -eq 'workbench' })
    Assert (@($workbenchRuns | Where-Object sidebarVisible -eq $true).Count -gt 0 -and @($workbenchRuns | Where-Object sidebarVisible -eq $false).Count -gt 0) 'Requested narrow/wide physical sizes did not cover both sides of the actual 900 DIP threshold; no responsive coverage is claimed.'
    Assert ((Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash -eq $identity.executableSha256 -and (Get-FileHash -LiteralPath $dll -Algorithm SHA256).Hash -eq $identity.dllSha256) 'Executable or DLL changed during the test.'
} catch { $failure=$_.Exception.Message }
finally {
    $after=Get-SettingsDigest
    $settingsUnchanged=$before -eq $after
    if (!$settingsUnchanged) { $failure='User settings SHA256 changed during the read-only beta UI test.' }
    $report=[ordered]@{
        passed=($null -eq $failure); timestampUtc=[DateTimeOffset]::UtcNow.ToString('o'); identity=$identity
        scope='Code-level native template/layout/theme/thumbnail evidence only; measured responsive width is asserted for workbench. No GUI automation, input, screenshots, settings/registry mutation, visual acceptance, or memory benchmark.'
        settingsUnchanged=$settingsUnchanged; settingsSha256Before=$before; settingsSha256After=$after
        expectedRuns=$cases.Count; completedRuns=$runs.Count; failure=$failure; runs=$runs
    }
    $report | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $directory 'results.json')
    Write-Output "Beta UI report: $directory/results.json"
}
if ($null -ne $failure) { throw $failure }
