param([string]$OutputFile='artifacts/tauri-app/DEPENDENCIES.txt')
$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot -Parent
$manifest=Join-Path $root 'ui-ts/src-tauri/Cargo.toml'
$graph=cargo metadata --format-version 1 --filter-platform x86_64-pc-windows-msvc --locked --manifest-path $manifest
if ($LASTEXITCODE) {throw 'Cargo metadata failed'}
$packages=if ($PSVersionTable.PSVersion.Major -ge 6) { ($graph|ConvertFrom-Json -AsHashtable -Depth 100).packages } else { ($graph|ConvertFrom-Json).packages }
$writer=[IO.StreamWriter]::new([IO.Path]::GetFullPath($OutputFile),$false,[Text.UTF8Encoding]::new($false))
try {
    $writer.WriteLine('PotPlayerNext | Cargo dependency inventory (including build dependencies) + npm runtime modules')
    $entries=@(foreach ($p in $packages) {
        if ($p.source) {
            $lic = if ($p.license) { $p.license } elseif ($p.license_file) { "SEE $($p.license_file)" } else { 'UNKNOWN' }
            @{id="$($p.name) $($p.version)";license=$lic;licenseFile=$p.license_file;dir=(Split-Path $p.manifest_path)}
        }
    })
    $uiPkg=Get-Content (Join-Path $root 'ui-ts/package.json') -Raw | ConvertFrom-Json
    foreach ($dep in $uiPkg.dependencies.PSObject.Properties.Name) {
        $dir=Join-Path $root "ui-ts/node_modules/$dep"
        if (!(Test-Path -LiteralPath "$dir/package.json")) { throw "Missing npm runtime dependency: $dep" }
        $p=Get-Content "$dir/package.json" -Raw | ConvertFrom-Json
        $lic = if ($p.license) { $p.license } else { 'UNKNOWN' }
        $entries+=@{id="$($p.name) $($p.version)";license=$lic;licenseFile=$null;dir=$dir}
    }
    foreach ($entry in $entries | Sort-Object { $_.id }) {
        $writer.WriteLine("`n===== $($entry.id) | $($entry.license) =====")
        $noticeFiles=@(Get-ChildItem -LiteralPath $entry.dir -File | Where-Object Name -Match '^(LICENSE|COPYING|NOTICE|UNLICENSE)([-.]|$)' | Sort-Object Name)
        if ($entry.licenseFile) {
            $lf = Join-Path $entry.dir $entry.licenseFile
            if ((Test-Path -LiteralPath $lf -PathType Leaf) -and !($noticeFiles | Where-Object FullName -eq (Get-Item -LiteralPath $lf).FullName)) {
                $noticeFiles += Get-Item -LiteralPath $lf
            }
        }
        foreach ($file in $noticeFiles) {
            $writer.WriteLine($file.Name)
            $writer.WriteLine([IO.File]::ReadAllText($file.FullName))
        }
    }
} finally { $writer.Dispose() }
