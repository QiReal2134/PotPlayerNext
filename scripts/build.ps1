param([switch]$Publish,[switch]$TestOnly,[string]$OutputDirectory='artifacts/tauri-app',[string]$Version='')
$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot -Parent
$current=& "$PSScriptRoot/get-version.ps1"
if ($Version -and $Version -ne $current) {throw "Expected version $current"}
if ($TestOnly -and $Publish) {throw 'Choose either -TestOnly or -Publish'}
if (!(Get-Command cargo -ErrorAction SilentlyContinue)) { $env:Path="$env:USERPROFILE\.cargo\bin;$env:Path" }
$dotnet = Join-Path $root '.tools/dotnet/dotnet.exe'
if (!(Test-Path $dotnet)) { $dotnet = (Get-Command dotnet -ErrorAction Stop).Source }
function Run([string]$command,[string[]]$parameters) {
    Write-Host "> $command $parameters"
    & $command @parameters
    if ($LASTEXITCODE) {throw "$command $parameters failed: $LASTEXITCODE"}
}
Push-Location $root
try {
    Run cargo @('fmt','--all','--','--check')
    Run cargo @('test','--locked')
    Run cargo @('clippy','--locked','--all-targets','--','-D','warnings')
    Push-Location ui-ts
    try {
        Run npm.cmd @('ci','--no-audit','--no-fund')
        Run npm.cmd @('test')
        Run npm.cmd @('run','build')
        Set-Location src-tauri
        Run cargo @('fmt','--all','--','--check')
        $release=@('--locked','--release','--features','tauri/custom-protocol')
        Run cargo (@('test','--workspace') + $release + @('--lib'))
        Run cargo (@('clippy','--workspace') + $release + @('--all-targets','--','-D','warnings'))
        if (!$TestOnly) {
            Run cargo (@('build') + $release)
            $metaRaw = cargo metadata --format-version 1 --no-deps --locked
            if ($LASTEXITCODE) {throw 'Could not resolve Cargo target directory'}
            $target=($metaRaw | ConvertFrom-Json).target_directory
        }
    } finally { Pop-Location }
    Run $dotnet @('run','--project','tests/CoreLogic','-c','Release')
    $hostDir=Join-Path $root 'artifacts/preview-host'
    & "$PSScriptRoot/build-preview-host.ps1" -Destination $hostDir
    if ($TestOnly) {return}
    $exe=Join-Path $target 'release/potplayer-next-tauri.exe'
    if (!$Publish) {
        Copy-Item "$hostDir/PreviewHost.exe" (Split-Path $exe) -Force
        Write-Host "Built $exe"
        return
    }
    $out=[IO.Path]::GetFullPath($(if ([IO.Path]::IsPathRooted($OutputDirectory)) { $OutputDirectory } else { Join-Path $root $OutputDirectory }))
    if (!$out.StartsWith($root+'\',[StringComparison]::OrdinalIgnoreCase)) {throw 'Publish inside this checkout.'}
    $payload=@('PotPlayerNext.exe','PreviewHost.exe','LICENSE.txt','THIRD-PARTY-NOTICES.md','DEPENDENCIES.txt')
    if ((Test-Path $out) -and (Get-ChildItem $out -Force | Where-Object Name -NotIn $payload)) {
        throw 'Publish directory contains unrelated or legacy files; choose an empty OutputDirectory.'
    }
    [void](New-Item -ItemType Directory -Force $out)
    Copy-Item $exe "$out/PotPlayerNext.exe" -Force
    Copy-Item "$hostDir/PreviewHost.exe" $out -Force
    Copy-Item LICENSE "$out/LICENSE.txt" -Force
    Copy-Item THIRD-PARTY-NOTICES.md $out -Force
    & "$PSScriptRoot/collect-notices.ps1" -OutputFile "$out/DEPENDENCIES.txt"
    foreach ($name in $payload) { if (!(Get-Item -LiteralPath "$out/$name").Length) {throw "Empty payload: $name"} }
    & "$PSScriptRoot/verify-media-runtime.ps1" -Destination $out | Set-Content (Join-Path $root 'artifacts/media-runtime-verification.json')
    Write-Host "Published Tauri $current to $out"
} finally { Pop-Location }
