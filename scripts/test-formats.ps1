param([string]$Executable='artifacts/tauri-app/PotPlayerNext.exe',[Parameter(Mandatory)][string]$Manifest)
$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot -Parent
$manifestPath = if ([IO.Path]::IsPathRooted($Manifest)) { $Manifest } else { Join-Path $root $Manifest }
$fixtures=Get-Content -LiteralPath $manifestPath -Raw|ConvertFrom-Json
if (!$fixtures.passed) {throw 'Fixture creation failed.'}
$dimensions=@{}
$paths=@(foreach ($item in $fixtures.fixtures|Where-Object status -eq 'created') {
    $path=[IO.Path]::GetFullPath($item.path)
    if (!$path.StartsWith($root+'\',[StringComparison]::OrdinalIgnoreCase)) {throw 'Fixture must be local.'}
    if ((Get-FileHash -LiteralPath $path).Hash -ne $item.sha256) {throw "Fixture changed: $path"}
    $dimensions[$path]="$($item.width)x$($item.height)"
    $path
})
if (!$paths.Count) {throw 'No media fixtures to test.'}
& "$PSScriptRoot/test-tauri.ps1" -Executable $Executable -ExtraMedia $paths -Dimensions $dimensions
