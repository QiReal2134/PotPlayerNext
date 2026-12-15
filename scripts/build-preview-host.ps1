param([Parameter(Mandatory)][string]$Destination)
$ErrorActionPreference='Stop'
# Compile against Windows' inbox .NET Framework, without requiring WinUI or a .NET 8 runtime.
$root = Split-Path $PSScriptRoot -Parent
$dotnet = Join-Path $root '.tools/dotnet/dotnet.exe'
if (!(Test-Path $dotnet)) { $dotnet = (Get-Command dotnet -ErrorAction Stop).Source }
$framework = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319'
$sdk = & $dotnet --version
if ($LASTEXITCODE -or !$sdk) { throw 'Failed to query .NET SDK version' }
$sdks = & $dotnet --list-sdks
if ($LASTEXITCODE) { throw 'Failed to list .NET SDKs' }
$line = $sdks | Where-Object { $_.StartsWith("$sdk [") } | Select-Object -First 1
if (!$line) { throw 'Missing .NET SDK compiler' }
$compiler=Join-Path ($line -split '\[',2)[1].TrimEnd(']') "$sdk/Roslyn/bincore/csc.dll"
$refs = @('mscorlib','System','System.Core','Microsoft.CSharp','System.Windows.Forms','System.Drawing') |
    ForEach-Object { '/reference:' + (Join-Path $framework "$_.dll") }
$files = Get-ChildItem (Join-Path $PSScriptRoot '../native/preview-host/*.cs') | ForEach-Object FullName
New-Item -ItemType Directory -Force -Path $Destination | Out-Null
& $dotnet $compiler /nologo /noconfig /nostdlib /nullable:enable /langversion:latest /target:winexe /platform:x64 /deterministic /optimize+ @refs "/out:$Destination/PreviewHost.exe" @files
if ($LASTEXITCODE) { throw 'Preview host compilation failed.' }
