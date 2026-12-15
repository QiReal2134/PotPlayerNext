using PotPlayerNext.Services;

var keys = new PreviewKeyLatch();
foreach (int key in new[] { 0x20, 0x1b })
{
    if (!keys.BeginDown(key) || keys.BeginDown(key) || keys.IsSuppressed(key))
        throw new Exception("Repeated key-down must not start another session.");
    keys.Suppress(key);
    if (!keys.IsSuppressed(key) || !keys.EndUp(key) || keys.EndUp(key))
        throw new Exception("Exactly one matching release must be suppressed.");
    if (!keys.BeginDown(key) || keys.EndUp(key))
        throw new Exception("A fresh press must not inherit suppression.");
    // Simulate a missed key-up (UIPI/UAC focus switch): after >1.5s, a fresh press must recover.
    if (!keys.BeginDown(key, 1000))
        throw new Exception("Initial timed press must succeed.");
    keys.Suppress(key);
    if (keys.BeginDown(key, 1100) || !keys.IsSuppressed(key))
        throw new Exception("Immediate key repeat must remain suppressed.");
    if (!keys.BeginDown(key, 3000) || keys.IsSuppressed(key))
        throw new Exception("Stale latch after missed key-up must recover for a fresh press.");
    keys.EndUp(key);
}
Console.WriteLine("PASS: production preview host Space/Esc latch.");
