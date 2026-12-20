param([string]$Destination='artifacts/tauri-app')
$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot -Parent
$folder=if ([IO.Path]::IsPathRooted($Destination)) {$Destination} else {Join-Path $root $Destination}
$files=foreach ($name in 'PotPlayerNext.exe','PreviewHost.exe','LICENSE.txt','THIRD-PARTY-NOTICES.md','DEPENDENCIES.txt') {
    $path=Join-Path $folder $name
    if (!(Get-Item -LiteralPath $path).Length) {throw "Empty payload: $name"}
    @{name=$name;sha256=(Get-FileHash -LiteralPath $path).Hash}
}
$notices=Get-Content -Raw -LiteralPath (Join-Path $folder 'DEPENDENCIES.txt')
foreach ($id in 'tauri','image','rune','rune-image','@tauri-apps/api','@tauri-apps/plugin-dialog') {
    if (!$notices.Contains("===== $id ")) {throw "Missing dependency: $id"}
}
@{files=$files;scope='Static payload check only. WebView and optional FFmpeg require separate runtime tests.'}|ConvertTo-Json -Depth 4
