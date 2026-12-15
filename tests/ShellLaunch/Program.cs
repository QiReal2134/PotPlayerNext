using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

if (args.Length != 1) throw new ArgumentException("Pass the installed executable path.");
var executable = Path.GetFullPath(args[0]);
var directory = Path.GetFullPath("artifacts/shell-launch"); Directory.CreateDirectory(directory);
var fixtures = Path.GetFullPath("artifacts/media-smoke");
var evidence = new List<object>();
var original = Environment.GetEnvironmentVariable("PPN_SMOKE_MEDIA");
var directOnly = Environment.GetEnvironmentVariable("PPN_TEST_DIRECT_ONLY") == "1";
var quick = Environment.GetEnvironmentVariable("PPN_TEST_QUICK_PREVIEW") == "1";
try
{
    // 42 is emitted only after WebView confirms the path, mode and nonzero dimensions.
    Environment.SetEnvironmentVariable("PPN_SMOKE_MEDIA", "any");
    foreach (var (extension, progId) in new[] { (".bmp", "PotPlayerNext.Image"), (".mp4", "PotPlayerNext.Video") })
    {
        var path = Path.Combine(directory, "媒体 空格 %1 & fixture" + extension);
        var existing = Directory.Exists(fixtures) ? Directory.GetFiles(fixtures, "*" + extension).FirstOrDefault() : null;
        if (existing is not null)
        {
            File.Copy(existing, path, overwrite: true);
        }
        else if (extension == ".bmp")
        {
            // Self-contained minimal 2x2 24-bit BMP so installer/upgrade tests work on a fresh checkout.
            File.WriteAllBytes(path, CreateMinimalBmp());
        }
        else
        {
            continue;
        }
        foreach (var shell in directOnly ? new[] { false } : new[] { false, true })
        {
            using var process = shell ? Shell.OpenWithClass(path, progId) : LaunchDirect(executable, path, quick);
            if (!process.WaitForExit(45000))
            {
                if (!shell) process.Kill(entireProcessTree: true);
                throw new TimeoutException($"No WebView frame: {extension}, shell={shell}");
            }
            if (process.ExitCode != 42) throw new InvalidDataException($"Unexpected media result: {process.ExitCode}");
            evidence.Add(new { extension, registeredClass = shell, quick = quick && !shell, decoded = true });
        }
    }
}
finally { Environment.SetEnvironmentVariable("PPN_SMOKE_MEDIA", original); }
File.WriteAllText(Path.Combine(directory, "results.json"), JsonSerializer.Serialize(new
{
    passed = true, exeSha256 = Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(executable))),
    scope = "Tauri direct and optional explicit ProgID launch. Not UserChoice, focus, or physical input.", evidence
}, new JsonSerializerOptions { WriteIndented = true }));
Console.WriteLine($"PASS: {evidence.Count} media launch checks.");
return 0;

static byte[] CreateMinimalBmp()
{
    // 2x2 24-bit uncompressed BMP (14-byte file header + 40-byte DIB header + 16-byte padded pixel data = 70 bytes).
    return new byte[]
    {
        0x42, 0x4D, 70, 0, 0, 0, 0, 0, 0, 0, 54, 0, 0, 0,
        40, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 1, 0, 24, 0,
        0, 0, 0, 0, 16, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        0, 0, 0, 0, 0, 0, 0, 0,
        0xE0, 0x80, 0x20, 0x20, 0xC0, 0x60, 0, 0,
        0x40, 0x40, 0xE0, 0xF0, 0xD0, 0x30, 0, 0
    };
}

static Process LaunchDirect(string executable, string path, bool quickPreview)
{
    var info = new ProcessStartInfo(executable) { UseShellExecute = false };
    if (quickPreview) info.ArgumentList.Add("--preview");
    info.ArgumentList.Add("--"); info.ArgumentList.Add(path);
    return Process.Start(info) ?? throw new InvalidOperationException("No child process.");
}

static class Shell
{
    // This invokes a registered handler without altering the user's real default application.
    public static Process OpenWithClass(string file, string? progId)
    {
        var info = new ExecuteInfo { Size = Marshal.SizeOf<ExecuteInfo>(), Mask = (progId is null ? 0u : 0x1u) | 0x40u | 0x100u, Verb = "open", File = file, Class = progId, Show = 1 };
        if (!ShellExecuteEx(ref info)) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
        if (info.Process == IntPtr.Zero) throw new InvalidOperationException("Shell did not return a new process handle.");
        try { return Process.GetProcessById(checked((int)GetProcessId(info.Process))); }
        finally { CloseHandle(info.Process); }
    }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct ExecuteInfo
    {
        public int Size; public uint Mask; public IntPtr Window;
        public string? Verb, File, Parameters, Directory;
        public int Show; public IntPtr Instance, IdList;
        public string? Class; public IntPtr ClassKey; public uint HotKey;
        public IntPtr Icon, Process;
    }
    [DllImport("shell32.dll", CharSet = CharSet.Unicode, SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool ShellExecuteEx(ref ExecuteInfo info);
    [DllImport("kernel32.dll")] private static extern uint GetProcessId(IntPtr process);
    [DllImport("kernel32.dll")] [return: MarshalAs(UnmanagedType.Bool)] private static extern bool CloseHandle(IntPtr handle);
}
