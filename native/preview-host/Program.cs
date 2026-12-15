global using System;
global using System.IO;
global using System.Linq;
global using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

namespace PotPlayerNext.Services;

// Separate .NET Framework STA, not a hidden WebView. Keep the existing Explorer
// selection bridge out of normal library and file-open processes.
internal static class Program
{
    [STAThread]
    static int Main(string[] args)
    {
        if (args.Length != 2) return 2;
        try { return Run(args[0], Path.GetFullPath(args[1])); }
        catch (Exception e) { Trace.WriteLine(e.Message); return 1; }
    }

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

    static int Run(string mode, string player)
    {
        string sid;
        using (var identity = WindowsIdentity.GetCurrent())
            sid = identity.User!.Value;
        var events = Environment.GetEnvironmentVariable("PPN_TEST_EVENTS");
        if (events != null && Guid.TryParse(Environment.GetEnvironmentVariable("PPN_TEST_BACKGROUND_SCOPE"), out var test))
            sid += ".Test." + test.ToString("N");
        else events = null;

        using var mutex = new Mutex(false, @"Local\PotPlayerNext.Preview." + sid);
        using var stop = new EventWaitHandle(false, EventResetMode.AutoReset, @"Local\PotPlayerNext.Preview.Stop." + sid);
        if (mode is "--enable" or "--disable")
        {
            bool enable = mode == "--enable";
            using var prefs = Registry.CurrentUser.CreateSubKey(@"Software\PotPlayerNext\Preferences");
            using var run = Registry.CurrentUser.CreateSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run");
            if (prefs == null || run == null) return 1;
            if (enable)
            {
                run.SetValue("PotPlayerNextPreview", "\"" + player + "\" --background");
                Process.Start(new ProcessStartInfo(player, "--background") { UseShellExecute = false })?.Dispose();
            }
            else run.DeleteValue("PotPlayerNextPreview", false);
            prefs.SetValue("ExplorerPreviewEnabled", enable ? 1 : 0, RegistryValueKind.DWord);
            if (enable) return 0;
            mode = "--stop-background";
        }
        bool stopping = mode == "--stop-background";
        if (!stopping && mode != "--background") return 2;
        if (stopping) stop.Set();
        bool acquired;
        try { acquired = mutex.WaitOne(stopping ? 10000 : 0); }
        catch (AbandonedMutexException) { acquired = true; }
        if (!acquired)
        {
            if (events != null) File.WriteAllText(events, "{\"name\":\"background-duplicate\"}\n");
            return stopping ? 1 : 0;
        }
        try
        {
            if (stopping) return 0;
            stop.Reset();
            using var dispatcher = new Control();
            _ = dispatcher.Handle;
            void Post(Action action)
            {
                try { if (!dispatcher.IsDisposed) dispatcher.BeginInvoke(action); }
                catch (ObjectDisposedException) { }
                catch (InvalidOperationException) { }
            }
            Process? viewer = null;
            int viewerPid = 0;
            IntPtr owner = IntPtr.Zero;
            void Close(bool synchronous = false)
            {
                if (viewer == null) return;
                var pending = viewer;
                viewer = null;
                viewerPid = 0;
                bool closed = false;
                try { closed = pending.HasExited || pending.CloseMainWindow(); }
                catch (InvalidOperationException) { closed = true; }
                catch (Win32Exception) { closed = true; }
                if (!closed)
                {
                    // The initial WebView may not have shown its window yet.
                    if (synchronous)
                    {
                        try
                        {
                            bool gracefullyClosed = false;
                            for (int i = 0; i < 20 && !pending.HasExited; ++i)
                            {
                                pending.Refresh();
                                if (pending.CloseMainWindow()) { gracefullyClosed = true; break; }
                                Thread.Sleep(100);
                            }
                            if (!gracefullyClosed && !pending.HasExited) pending.Kill();
                        }
                        catch (InvalidOperationException) { }
                        catch (Win32Exception) { }
                        finally { pending.Dispose(); }
                    }
                    else
                    {
                        ThreadPool.QueueUserWorkItem(_ => {
                            try {
                                bool gracefullyClosed = false;
                                for (int i = 0; i < 50 && !pending.HasExited; ++i)
                                {
                                    pending.Refresh();
                                    if (pending.CloseMainWindow()) { gracefullyClosed = true; break; }
                                    Thread.Sleep(100);
                                }
                                if (!gracefullyClosed && !pending.HasExited) pending.Kill();
                            }
                            catch (InvalidOperationException) { }
                            catch (Win32Exception) { }
                            finally { pending.Dispose(); }
                        });
                    }
                }
                else pending.Dispose();
            }
            static string QuoteArg(string value)
            {
                string escaped = value.Replace("\"", "\\\"");
                if (escaped.EndsWith("\\", StringComparison.Ordinal)) escaped += "\\";
                return "\"" + escaped + "\"";
            }
            void Open(string path, IntPtr source)
            {
                Close();
                owner = source;
                viewer = Process.Start(new ProcessStartInfo(player, "--preview -- " + QuoteArg(path)) { UseShellExecute = false });
                viewerPid = viewer?.Id ?? 0;
            }
            Action? Dismiss(IntPtr foreground)
            {
                var current = viewer;
                int pid = viewerPid;
                if (current == null || pid == 0 || foreground == IntPtr.Zero) return null;
                try { if (current.HasExited) return null; }
                catch (InvalidOperationException) { return null; }
                catch (Win32Exception) { return null; }
                if (foreground != owner)
                {
                    GetWindowThreadProcessId(foreground, out uint fgPid);
                    if (fgPid != (uint)pid) return null;
                }
                return () => { if (viewer == current) Close(); };
            }
            // Isolated lifecycle checks don't observe user input.
            using var bridge = events == null ? new ExplorerSpacePreview(Post, Open, Dismiss) : null;
            var wait = ThreadPool.RegisterWaitForSingleObject(stop, (_, _) => Post(Application.ExitThread), null, -1, true);
            try
            {
                if (events != null) File.WriteAllText(events, "{\"name\":\"background-ready\",\"data\":{\"visible\":false,\"shownInSwitchers\":false}}\n");
                Application.Run();
            }
            finally
            {
                using (var waitDone = new ManualResetEvent(false))
                {
                    if (wait.Unregister(waitDone)) waitDone.WaitOne(1000);
                }
                Close(synchronous: true);
            }
            return 0;
        }
        finally { mutex.ReleaseMutex(); }
    }
}
