param([string]$OutputDirectory = 'artifacts/installer')
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$root = Split-Path $PSScriptRoot -Parent
$output = Join-Path $root $OutputDirectory
New-Item -ItemType Directory -Path $output -Force | Out-Null
$icoBytes = [System.IO.File]::ReadAllBytes((Join-Path $root 'ui-ts/src-tauri/icons/icon.ico'))
if ($icoBytes.Length -lt 6 -or [BitConverter]::ToUInt16($icoBytes, 0) -ne 0 -or [BitConverter]::ToUInt16($icoBytes, 2) -ne 1) {
    throw 'Invalid ICO header in ui-ts/src-tauri/icons/icon.ico'
}
$count = [BitConverter]::ToUInt16($icoBytes, 4)
$best = $null
for ($i = 0; $i -lt $count; $i++) {
    $entryOff = 6 + $i * 16
    if ($entryOff + 16 -gt $icoBytes.Length) { break }
    $w = if ($icoBytes[$entryOff] -eq 0) { 256 } else { [int]$icoBytes[$entryOff] }
    $size = [BitConverter]::ToUInt32($icoBytes, $entryOff + 8)
    $off = [BitConverter]::ToUInt32($icoBytes, $entryOff + 12)
    if ($off + $size -gt $icoBytes.Length -or $size -lt 8) { continue }
    if ($icoBytes[$off] -eq 0x89 -and $icoBytes[$off+1] -eq 0x50 -and $icoBytes[$off+2] -eq 0x4E -and $icoBytes[$off+3] -eq 0x47) {
        if ($null -eq $best -or $w -gt $best.Width) { $best = @{ Width=$w; Offset=[int]$off; Size=[int]$size } }
    }
}
if ($null -eq $best) { throw 'No PNG-encoded icon entry found in ui-ts/src-tauri/icons/icon.ico' }
$ms = [System.IO.MemoryStream]::new($icoBytes, $best.Offset, $best.Size)
$iconBmp = [System.Drawing.Bitmap]::FromStream($ms)
try {
    foreach ($kind in @('dialog','banner')) {
        $height = if ($kind -eq 'dialog') { 312 } else { 58 }
        $bmp = [Drawing.Bitmap]::new(493,$height,[Drawing.Imaging.PixelFormat]::Format24bppRgb)
        $g = [Drawing.Graphics]::FromImage($bmp)
        $g.SmoothingMode = [Drawing.Drawing2D.SmoothingMode]::AntiAlias
        $g.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $g.TextRenderingHint = [Drawing.Text.TextRenderingHint]::AntiAliasGridFit
        $g.Clear([Drawing.Color]::White)
        try {
            if ($kind -eq 'dialog') {
                $brush = [Drawing.Drawing2D.LinearGradientBrush]::new([Drawing.Rectangle]::new(0,0,164,312),[Drawing.ColorTranslator]::FromHtml('#102b44'),[Drawing.ColorTranslator]::FromHtml('#087f88'),[single]70)
                $g.FillRectangle($brush,0,0,164,312); $brush.Dispose()
                $pen = [Drawing.Pen]::new([Drawing.Color]::FromArgb(25,255,255,255),1)
                foreach ($r in @(100,160,220)) { $g.DrawEllipse($pen,82-$r/2,100-$r/2,$r,$r) }; $pen.Dispose()
                $g.DrawImage($iconBmp,[Drawing.Rectangle]::new(42,58,80,80))
                $font = [Drawing.Font]::new('Segoe UI',12,[Drawing.FontStyle]::Bold,[Drawing.GraphicsUnit]::Pixel)
                $g.DrawString('PotPlayerNext',$font,[Drawing.Brushes]::White,24,159); $font.Dispose()
                $font = [Drawing.Font]::new('Segoe UI',10,[Drawing.FontStyle]::Regular,[Drawing.GraphicsUnit]::Pixel)
                $g.DrawString("IMAGES + VIDEO`nTAURI + RUST",$font,[Drawing.Brushes]::White,25,190)
                $g.DrawString('OPEN SOURCE / GPL-3.0',$font,[Drawing.Brushes]::White,17,280); $font.Dispose()
            } else {
                $g.DrawImage($iconBmp,[Drawing.Rectangle]::new(442,9,40,40))
                $pen = [Drawing.Pen]::new([Drawing.ColorTranslator]::FromHtml('#dce9ed'),1)
                $g.DrawLine($pen,0,57,493,57); $pen.Dispose()
            }
            $bmp.Save((Join-Path $output "$kind.bmp"),[Drawing.Imaging.ImageFormat]::Bmp)
        } finally { $g.Dispose(); $bmp.Dispose() }
    }
} finally { $iconBmp.Dispose(); $ms.Dispose() }
Write-Host 'Generated project-owned installer branding (493x312 / 493x58).'
