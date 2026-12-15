using System.Runtime.InteropServices;

namespace PotPlayerNext.Services;

/// <summary>Tracks physical press/release pairs even when closing changes foreground HWND.</summary>
public sealed class PreviewKeyLatch
{
    private const long StaleRepeatMs = 1500;
    private readonly Dictionary<int, long> heldSinceMs = new();
    private readonly HashSet<int> suppressed = new();

    public bool BeginDown(int key) => BeginDown(key, unchecked((long)GetTickCount64()));

    [DllImport("kernel32.dll")]
    private static extern ulong GetTickCount64();

    public bool BeginDown(int key, long nowMs)
    {
        if (heldSinceMs.TryGetValue(key, out long lastMs))
        {
            long elapsed = unchecked(nowMs - lastMs);
            if (elapsed >= 0 && elapsed < StaleRepeatMs)
            {
                heldSinceMs[key] = nowMs;
                return false;
            }
            // Key-up was lost (e.g. UIPI/UAC/lock screen): recover cleanly for a fresh press.
            suppressed.Remove(key);
        }
        heldSinceMs[key] = nowMs;
        return true;
    }

    public bool IsSuppressed(int key) => suppressed.Contains(key);
    public void Suppress(int key) => suppressed.Add(key);
    public bool EndUp(int key)
    {
        heldSinceMs.Remove(key);
        return suppressed.Remove(key);
    }
}
