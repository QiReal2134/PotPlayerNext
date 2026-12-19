param([string]$Version = '')
$ErrorActionPreference = 'Stop'
if (!$Version) { $Version = & "$PSScriptRoot/get-version.ps1" }
$root = Split-Path $PSScriptRoot -Parent
if ($Version -ne (& "$PSScriptRoot/get-version.ps1")) {throw 'Source version mismatch'}
$output = Join-Path $root 'artifacts/installer'
New-Item -ItemType Directory -Path $output -Force | Out-Null
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$archivePath = Join-Path $output "PotPlayerNext-$Version-source.zip"
$stream = [IO.File]::Open($archivePath, [IO.FileMode]::Create, [IO.FileAccess]::Write)
$archive = [IO.Compression.ZipArchive]::new($stream, [IO.Compression.ZipArchiveMode]::Create)
try {
    foreach ($source in @('native','ui-ts/src','ui-ts/public','ui-ts/tests','ui-ts/index.html','ui-ts/package.json','ui-ts/package-lock.json','ui-ts/tsconfig.json','ui-ts/vite.config.ts','ui-ts/src-tauri/src','ui-ts/src-tauri/examples','ui-ts/src-tauri/icons','ui-ts/src-tauri/capabilities','ui-ts/src-tauri/Cargo.lock','ui-ts/src-tauri/Cargo.toml','ui-ts/src-tauri/build.rs','ui-ts/src-tauri/tauri.conf.json','formats','scripts','installer','tests','docs','.github','.gitignore','.gitattributes','Cargo.toml','Cargo.lock','LICENSE','README.md','THIRD-PARTY-NOTICES.md')) {
        $path = Join-Path $root $source
        $files = if (Test-Path $path -PathType Container) { Get-ChildItem $path -File -Recurse } else { Get-Item $path }
        foreach ($file in $files) {
            $relative = $file.FullName.Substring($root.Length).TrimStart('\', '/')
            if ($relative -match '(^|[\\/])(bin|obj)([\\/]|$)') { continue }
            [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $file.FullName, $relative.Replace('\','/'), [IO.Compression.CompressionLevel]::Optimal)
        }
    }
} finally { $archive.Dispose() }
$check=[IO.Compression.ZipFile]::OpenRead($archivePath)
try {
    foreach ($required in 'ui-ts/src/main.ts','ui-ts/public/icon.svg','ui-ts/src/motion.ts','ui-ts/src-tauri/src/motion.rs','ui-ts/src-tauri/src/lib.rs','ui-ts/src-tauri/Cargo.lock','ui-ts/package-lock.json','native/preview-host/Program.cs','formats/media-formats.json') {
        if (!$check.GetEntry($required)) {throw "Source archive missing $required"}
    }
    if ($check.Entries.FullName -match '(^|/)(target|node_modules|dist|bin|obj)/') {throw 'Source contains generated output.'}
} finally { $check.Dispose() }
$hash = (Get-FileHash -LiteralPath $archivePath -Algorithm SHA256).Hash.ToLowerInvariant()
[IO.File]::WriteAllText("$archivePath.sha256", "$hash  $([IO.Path]::GetFileName($archivePath))`n", [Text.UTF8Encoding]::new($false))
Write-Host "Source archive: $archivePath, SHA256 $hash"
