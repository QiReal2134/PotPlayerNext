param([string]$Tag='')
$ErrorActionPreference='Stop'
$ui=Join-Path $PSScriptRoot '../ui-ts'
$version=(Get-Content -Raw (Join-Path $ui 'package.json') | ConvertFrom-Json).version
$lockRaw=Get-Content -Raw (Join-Path $ui 'package-lock.json')
if ($PSVersionTable.PSVersion.Major -ge 6) {
    $lockObj=$lockRaw | ConvertFrom-Json -AsHashtable
    $lock=$lockObj.packages[''].version
} else {
    Add-Type -AssemblyName System.Web.Extensions
    $ser=New-Object System.Web.Script.Serialization.JavaScriptSerializer
    $ser.MaxJsonLength=[int]::MaxValue
    $lockObj=$ser.DeserializeObject($lockRaw)
    $lock=$lockObj['packages']['']['version']
}
$config=(Get-Content -Raw (Join-Path $ui 'src-tauri/tauri.conf.json')|ConvertFrom-Json).version
$crate=Get-Content -Raw (Join-Path $ui 'src-tauri/Cargo.toml')
if ($version -notmatch '^\d+\.\d+\.\d+$' -or $version -ne $config -or $version -ne $lock -or $version -ne $lockObj.version -or
    $crate -notmatch '(?ms)^\[package\]\s.*?^version\s*=\s*"([^"]+)"' -or $Matches[1] -ne $version) {
    throw 'package.json, package-lock.json, Cargo.toml and tauri.conf.json must agree on a three-part version.'
}
if ($Tag -and $Tag -cne "v$version") {throw "Expected v$version, got $Tag"}
$version
