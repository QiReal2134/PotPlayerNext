param([string]$Executable = 'artifacts/tauri-app/PotPlayerNext.exe')
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$exe = (Resolve-Path -LiteralPath $(if ([IO.Path]::IsPathRooted($Executable)) { $Executable } else { Join-Path $root $Executable })).Path
if (!$exe.StartsWith($root + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'Use a workspace test executable.' }
$dir = Join-Path $root ('artifacts/rune-smoke/' + [guid]::NewGuid().ToString('N'))
[void](New-Item -ItemType Directory $dir)
Add-Type -AssemblyName System.Drawing
if (!('RunePreviewTest' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class RunePreviewTest {
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int left, top, right, bottom; }
    [StructLayout(LayoutKind.Sequential)] struct Point { public int x, y; }
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr h, out Rect r);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out Rect r);
    [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr h, ref Point p);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point p);
    [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr h);
    [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr h, IntPtr dc);
    [DllImport("gdi32.dll")] static extern int GetPixel(IntPtr dc, int x, int y);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder name, int n);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int idx);
    [DllImport("user32.dll")] static extern uint MapVirtualKey(uint key, uint mode);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint message, uint key, IntPtr data);
    public static void CheckWindow(IntPtr h) {
        var name = new StringBuilder(128);
        GetClassName(h, name, name.Capacity);
        if (name.ToString() != "RuneWindow") throw new Exception("Unexpected window: " + name);
        if ((GetWindowLong(h, -20) & 8) == 0) throw new Exception("Window is not topmost");
        // Rune retains WS_CAPTION for DWM but removes its non-client area via WM_NCCALCSIZE.
        Rect r; var origin = new Point();
        if (!GetWindowRect(h, out r) || !ClientToScreen(h, ref origin) || origin.y - r.top > 4)
            throw new Exception("Unexpected title bar");
    }
    public static bool HasFixture(IntPtr h) {
        Rect r;
        if (!GetClientRect(h, out r)) return false;
        var p = new Point { x = r.right / 2, y = r.bottom / 2 };
        if (!ClientToScreen(h, ref p) || WindowFromPoint(p) != h) return false;
        // Sample only the synthetic fixture's center, never capture the desktop.
        IntPtr dc = GetDC(IntPtr.Zero);
        try {
            int c = GetPixel(dc, p.x, p.y);
            return Math.Abs((c & 255) - 26) < 12 && Math.Abs(((c >> 8) & 255) - 120) < 12
                && Math.Abs(((c >> 16) & 255) - 222) < 12;
        } finally { ReleaseDC(IntPtr.Zero, dc); }
    }
    public static void SendKey(IntPtr h, uint key) {
        int data = (int)(MapVirtualKey(key, 0) << 16) | 1;
        if (!PostMessage(h, 0x100, key, new IntPtr(data)) ||
            !PostMessage(h, 0x101, key, new IntPtr(data | unchecked((int)0xc0000000))))
            throw new Exception("Targeted key message failed");
    }
}
'@
}
$png = Join-Path $dir '快捷 预览.png'
$bitmap = [Drawing.Bitmap]::new(1920,1080)
$graphics = [Drawing.Graphics]::FromImage($bitmap)
try {
    $graphics.Clear([Drawing.Color]::FromArgb(26,120,222))
    $bitmap.Save($png, [Drawing.Imaging.ImageFormat]::Png)
} finally { $graphics.Dispose(); $bitmap.Dispose() }
foreach ($action in 'Esc','Space','WM_CLOSE') {
    $info = [Diagnostics.ProcessStartInfo]::new($exe)
    $info.UseShellExecute = $false
    $info.WindowStyle = [Diagnostics.ProcessWindowStyle]::Hidden
    $info.Arguments = '--preview -- "' + $png + '"'
    $info.Environment['LOCALAPPDATA'] = $dir
    [void]$info.Environment.Remove('PPN_SMOKE_MEDIA')
    $watch = [Diagnostics.Stopwatch]::StartNew()
    $p = [Diagnostics.Process]::Start($info)
    try {
        do {
            Start-Sleep -Milliseconds 40
            $p.Refresh()
            if ($p.HasExited) { throw "Preview exited before showing the image: $($p.ExitCode)" }
            $h = $p.MainWindowHandle
            if ($watch.Elapsed.TotalSeconds -gt 15) { throw "No visible fixture in preview (HWND $h)" }
        } until ($h -ne [IntPtr]::Zero -and [RunePreviewTest]::HasFixture($h))
        $visibleMs = $watch.ElapsedMilliseconds
        [RunePreviewTest]::CheckWindow($h)
        $watch.Restart()
        switch ($action) {
            'Esc'      { [RunePreviewTest]::SendKey($h,27) }
            'Space'    { [RunePreviewTest]::SendKey($h,32) }
            'WM_CLOSE' { if (!$p.CloseMainWindow()) { throw 'Could not post WM_CLOSE' } }
        }
        if (!$p.WaitForExit(5000) -or $p.ExitCode -ne 0) { throw "Preview did not exit cleanly: $action" }
        Write-Output "PASS: Rune, rendered fixture by ${visibleMs}ms, borderless, topmost, $action exited in $($watch.ElapsedMilliseconds)ms."
    } finally {
        if (!$p.HasExited) { $p.Kill(); $p.WaitForExit() }
        $p.Dispose()
    }
}
