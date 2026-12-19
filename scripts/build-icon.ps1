$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$path = Join-Path $root 'ui-ts/src-tauri/icons/icon.ico'
New-Item -ItemType Directory -Path (Split-Path $path -Parent) -Force | Out-Null
# The SVG is the source of truth. Its path data also parses as WPF Geometry.
# Render at 4x the largest size, then downsample for crisp small shell icons.
Add-Type -AssemblyName PresentationCore, WindowsBase
[xml]$svg = Get-Content -Raw (Join-Path $root 'ui-ts/public/icon.svg')
$scene = [Windows.Media.DrawingVisual]::new()
$dc = $scene.RenderOpen()
try {
    $dc.PushTransform([Windows.Media.ScaleTransform]::new(4,4))
    foreach ($shape in $svg.svg.path) {
        # Only solid geometry: keep the transparent cut between the two halves.
        $fill = [Windows.Media.SolidColorBrush]::new([Windows.Media.ColorConverter]::ConvertFromString($shape.fill))
        $dc.DrawGeometry($fill,$null,[Windows.Media.Geometry]::Parse($shape.d))
    }
    $dc.Pop()
} finally { $dc.Close() }
$raster = [Windows.Media.Imaging.RenderTargetBitmap]::new(1024,1024,96,96,[Windows.Media.PixelFormats]::Pbgra32)
$raster.Render($scene)
$images = @()
foreach ($size in @(16,20,24,32,40,48,64,96,128,256)) {
    $scale = [Windows.Media.ScaleTransform]::new($size / 1024, $size / 1024)
    $frame = [Windows.Media.Imaging.TransformedBitmap]::new($raster,$scale)
    $encoder = [Windows.Media.Imaging.PngBitmapEncoder]::new()
    $encoder.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($frame))
    $png = [IO.MemoryStream]::new()
    try {
        $encoder.Save($png)
        $images += @{Size=$size; Bytes=$png.ToArray()}
    } finally { $png.Dispose() }
}
$stream = [IO.File]::Open($path,[IO.FileMode]::Create)
$writer = [IO.BinaryWriter]::new($stream)
try {
    $writer.Write([uint16]0); $writer.Write([uint16]1); $writer.Write([uint16]$images.Count)
    $offset = 6 + 16 * $images.Count
    foreach ($image in $images) {
        $dimension = if ($image.Size -eq 256) { 0 } else { $image.Size }
        $writer.Write([byte]$dimension); $writer.Write([byte]$dimension); $writer.Write([byte]0); $writer.Write([byte]0)
        $writer.Write([uint16]1); $writer.Write([uint16]32); $writer.Write([uint32]$image.Bytes.Length); $writer.Write([uint32]$offset)
        $offset += $image.Bytes.Length
    }
    foreach ($image in $images) { $writer.Write([byte[]]$image.Bytes) }
} finally { $writer.Dispose() }
Write-Host "Generated multi-resolution icon: $path"
