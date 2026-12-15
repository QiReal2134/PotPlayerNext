using System.Runtime.InteropServices;
using System.Text;

namespace PotPlayerNext.Services;

/// <summary>Opt-in Explorer bridge; only dismissing its own preview consumes a key.</summary>
public sealed class ExplorerSpacePreview : IDisposable
{
    private const int WhKeyboardLl = 13;
    private const int Space = 0x20;
    private const int Escape = 0x1B;
    private readonly HookProcedure callback;
    private readonly Action<Action> dispatch;
    private readonly Action<string, IntPtr> preview;
    private readonly Func<IntPtr, Action?> captureDismiss;
    private IntPtr hook;
    private readonly PreviewKeyLatch keys = new();
    private bool disposed;

    public ExplorerSpacePreview(Action<Action> dispatch, Action<string, IntPtr> preview, Func<IntPtr, Action?> captureDismiss)
    {
        this.dispatch = dispatch; this.preview = preview; this.captureDismiss = captureDismiss;
        callback = OnKeyboard;
        hook = SetWindowsHookEx(WhKeyboardLl, callback, GetModuleHandle(null), 0);
        if (hook == IntPtr.Zero) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
    }

    private IntPtr OnKeyboard(int code, IntPtr message, IntPtr data)
    {
        try
        {
            var key = code >= 0 ? Marshal.ReadInt32(data) : 0;
            if (!disposed && key is Space or Escape)
            {
                var keyMessage = message.ToInt64();
                if (keyMessage is 0x101 or 0x105)
                {
                    if (keys.EndUp(key)) return new IntPtr(1);
                }
                else if (keyMessage is 0x100 or 0x104)
                {
                    if (!keys.BeginDown(key))
                        return keys.IsSuppressed(key) ? new IntPtr(1) : CallNextHookEx(hook, code, message, data);
                    var window = GetForegroundWindow();
                    if (HasModifier()) return CallNextHookEx(hook, code, message, data);
                    var explorer = ClassName(window) is "CabinetWClass" or "ExploreWClass";
                    if (explorer && IsEditing(window)) return CallNextHookEx(hook, code, message, data);
                    // The HWND may remain on Explorer if first activation/focus was denied.
                    // Close the owned session before reading a new selection. Capture its
                    // generation now so a queued dismissal cannot close a later session.
                    if (captureDismiss(window) is { } dismiss)
                    {
                        keys.Suppress(key); dispatch(dismiss); return new IntPtr(1);
                    }
                    if (key == Space && explorer)
                        dispatch(() => ReadSelection(window));
                }
            }
        }
        catch (Exception error)
        {
            System.Diagnostics.Debug.WriteLine($"Keyboard hook: {error.Message}");
        }
        return CallNextHookEx(hook, code, message, data);
    }

    private void ReadSelection(IntPtr expectedWindow)
    {
        if (disposed || GetForegroundWindow() != expectedWindow || IsEditing(expectedWindow)) return;
        IntPtr activeTab = FindWindowEx(expectedWindow, IntPtr.Zero, "ShellTabWindowClass", null);
        object? shell = null, windows = null, window = null, document = null, selection = null, item = null;
        try
        {
            var type = Type.GetTypeFromProgID("Shell.Application");
            if (type is null) return;
            shell = Activator.CreateInstance(type);
            windows = ((dynamic)shell!).Windows();
            for (var index = 0; index < (int)((dynamic)windows).Count; index++)
            {
                window = ((dynamic)windows).Item(index);
                if (window is null) continue;
                if (new IntPtr((long)((dynamic)window).HWND) != expectedWindow) { Release(window); window = null; continue; }
                if (activeTab != IntPtr.Zero && TryGetTabWindow(window, out var tabHwnd) && tabHwnd != activeTab)
                {
                    Release(window); window = null; continue;
                }
                document = ((dynamic)window).Document;
                if (document is null) { Release(window); window = null; continue; }
                selection = ((dynamic)document).SelectedItems();
                if (selection is null || (int)((dynamic)selection).Count != 1)
                {
                    Release(selection); selection = null;
                    Release(document); document = null;
                    Release(window); window = null;
                    continue; // Check other tabs in Windows 11 Explorer with the same HWND
                }
                item = ((dynamic)selection).Item(0);
                if (item is null) return;
                string path = ((dynamic)item).Path;
                if (IsSupportedMediaFile(path)) preview(path, expectedWindow);
                return;
            }
        }
        catch (Exception error) { System.Diagnostics.Debug.WriteLine($"Explorer preview: {error.Message}"); }
        finally { Release(item); Release(selection); Release(document); Release(window); Release(windows); Release(shell); }
    }

    private static readonly Guid SidTopLevelBrowser = new("4C96BE40-915C-11CF-99D3-00AA004AE837");
    private static readonly Guid IidShellBrowser = new("000214E2-0000-0000-C000-000000000046");

    private static bool TryGetTabWindow(object shellWindow, out IntPtr tabHwnd)
    {
        tabHwnd = IntPtr.Zero;
        if (shellWindow is not IServiceProvider sp) return false;
        object? browser = null;
        try
        {
            var sid = SidTopLevelBrowser;
            var iid = IidShellBrowser;
            if (sp.QueryService(ref sid, ref iid, out browser) != 0 || browser is not IShellBrowser shellBrowser)
                return false;
            return shellBrowser.GetWindow(out tabHwnd) == 0 && tabHwnd != IntPtr.Zero;
        }
        catch { return false; }
        finally { Release(browser); }
    }

    private static readonly HashSet<string> SupportedExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ".jpg", ".jpeg", ".jpe", ".jfif", ".jif", ".png", ".bmp", ".dib", ".gif", ".tif", ".tiff", ".ico", ".cur", ".ani", ".svg", ".jxr", ".wdp", ".hdp", ".tga", ".pbm", ".pgm", ".ppm", ".pnm", ".pam", ".qoi", ".pcx", ".jps", ".pns",
        ".webp", ".heic", ".heif", ".heics", ".avif", ".avifs", ".dds", ".jxl", ".jp2", ".j2k", ".jpx", ".jpf", ".psd", ".mpo", ".arw", ".cr2", ".cr3", ".dng", ".erf", ".nef", ".nrw", ".orf", ".pef", ".raf", ".raw", ".rw2", ".rwl", ".srw", ".sr2", ".srf",
        ".mp4", ".mp4v", ".m4v", ".mkv", ".mk3d", ".mov", ".qt", ".avi", ".divx", ".wmv", ".asf", ".webm", ".flv", ".f4v", ".ogv", ".ogm", ".rm", ".rmvb", ".mpeg", ".mpg", ".mpe", ".m1v", ".m2v", ".mpv", ".ts", ".m2t", ".mts", ".m2ts", ".m2p", ".tp", ".trp", ".3gp", ".3gpp", ".3g2", ".3gp2", ".vob", ".vro", ".mxf", ".dv", ".amv", ".nsv", ".evo", ".mod", ".tod", ".wtv", ".ivf", ".y4m", ".mjpg", ".mjpeg", ".fli", ".flc", ".h264", ".264", ".h265", ".265", ".hevc", ".obu"
    };

    private static bool IsSupportedMediaFile(string? path)
    {
        if (string.IsNullOrWhiteSpace(path) || !File.Exists(path)) return false;
        string ext = Path.GetExtension(path);
        if (string.IsNullOrEmpty(ext) || !SupportedExtensions.Contains(ext)) return false;
        try { return (File.GetAttributes(path) & FileAttributes.ReparsePoint) == 0; }
        catch { return false; }
    }

    private static readonly StringBuilder ClassNameBuffer = new(256);
    private static void Release(object? value) { if (value is not null && Marshal.IsComObject(value)) Marshal.ReleaseComObject(value); }
    private static bool HasModifier() =>
        (GetAsyncKeyState(0x10) & 0x8000) != 0 ||
        (GetAsyncKeyState(0x11) & 0x8000) != 0 ||
        (GetAsyncKeyState(0x12) & 0x8000) != 0 ||
        (GetAsyncKeyState(0x5B) & 0x8000) != 0 ||
        (GetAsyncKeyState(0x5C) & 0x8000) != 0;
    private static string ClassName(IntPtr window) { ClassNameBuffer.Clear(); GetClassName(window, ClassNameBuffer, ClassNameBuffer.Capacity); return ClassNameBuffer.ToString(); }
    private static bool IsEditing(IntPtr window)
    {
        var info = new GuiThreadInfo { Size = (uint)Marshal.SizeOf<GuiThreadInfo>() };
        var thread = GetWindowThreadProcessId(window, out _);
        if (!GetGUIThreadInfo(thread, ref info)) return true;
        var name = ClassName(info.Focus);
        // Fail closed for known editor/XAML hosts; the Shell file pane is typically DirectUIHWND.
        return info.Caret != IntPtr.Zero || name.IndexOf("Edit", StringComparison.OrdinalIgnoreCase) >= 0
            || name.IndexOf("Rich", StringComparison.OrdinalIgnoreCase) >= 0 || name.IndexOf("Input", StringComparison.OrdinalIgnoreCase) >= 0;
    }

    public void Dispose() { disposed = true; if (hook != IntPtr.Zero) { UnhookWindowsHookEx(hook); hook = IntPtr.Zero; } }
    private delegate IntPtr HookProcedure(int code, IntPtr message, IntPtr data);
    [StructLayout(LayoutKind.Sequential)]
    private struct GuiThreadInfo
    {
        public uint Size, Flags;
        public IntPtr Active, Focus, Capture, MenuOwner, MoveSize, Caret;
        public int Left, Top, Right, Bottom;
    }
    [ComImport, Guid("6D5140C1-7436-11CE-8034-00AA006009FA"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IServiceProvider
    {
        [PreserveSig]
        int QueryService(ref Guid guidService, ref Guid riid, [MarshalAs(UnmanagedType.IUnknown)] out object? ppvObject);
    }

    [ComImport, Guid("000214E2-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellBrowser
    {
        [PreserveSig]
        int GetWindow(out IntPtr phwnd);
    }

    [DllImport("user32.dll", SetLastError = true)] private static extern IntPtr SetWindowsHookEx(int id, HookProcedure callback, IntPtr module, uint thread);
    [DllImport("user32.dll")] private static extern bool UnhookWindowsHookEx(IntPtr hook);
    [DllImport("user32.dll")] private static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr message, IntPtr data);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr GetModuleHandle(string? name);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr FindWindowEx(IntPtr parent, IntPtr childAfter, string? className, string? windowName);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr window, StringBuilder name, int max);
    [DllImport("user32.dll")] private static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll")] private static extern bool GetGUIThreadInfo(uint thread, ref GuiThreadInfo info);
}
