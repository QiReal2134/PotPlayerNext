using System.Diagnostics;
using PotPlayerNext.Services;

internal static class CacheAllocationChecks
{
    public static int Run()
    {
        var count = 0;
        void Check(string name, Action test)
        {
            test(); ++count; Console.WriteLine($"PASS: {name}");
        }

        Check("LRU refresh preserves full capacity and becomes most recently used", () =>
        {
            var cache = new LruCache<string, int>(2);
            cache.Set("a", 1); cache.Set("b", 2); cache.Set("a", 3);
            Require(cache.Count == 2 && cache.Weight == 2 && cache.TryGet("a", out var value) && value == 3);
            cache.Set("c", 4);
            Require(cache.Count == 2 && !cache.TryGet("b", out _) && cache.TryGet("a", out _));
        });
        Check("Heavier refresh evicts multiple other LRU entries, not its reused node", () =>
        {
            var cache = new LruCache<string, long>(4, 10, static bytes => bytes);
            cache.Set("a", 3); cache.Set("b", 3); cache.Set("c", 2); cache.Set("d", 2);
            cache.Set("b", 8);
            Require(cache.Count == 2 && cache.Weight == 10 && !cache.TryGet("a", out _) && !cache.TryGet("c", out _));
            Require(cache.TryGet("d", out var d) && d == 2 && cache.TryGet("b", out var b) && b == 8);
            cache.Set("e", 2);
            Require(cache.Count == 2 && cache.Weight == 10 && !cache.TryGet("d", out _) && cache.TryGet("b", out _));
        });
        Check("Case-insensitive refresh keeps original node keys consistent with byte accounting", () =>
        {
            var cache = new LruCache<string, long>(3, 10, static bytes => bytes, StringComparer.OrdinalIgnoreCase);
            cache.Set("FILE", 6); cache.Set("other", 4); cache.Set("file", 2);
            Require(cache.Count == 2 && cache.Weight == 6);
            cache.Set("third", 4); Require(cache.Count == 3 && cache.Weight == 10);
            Require(cache.TryGet("File", out var value) && value == 2);
            cache.Set("fourth", 5);
            Require(cache.Count == 2 && cache.Weight == 7 && !cache.TryGet("other", out _) && !cache.TryGet("third", out _));
            Require(cache.Remove("fIlE") && cache.Count == 1 && cache.Weight == 5);
        });
        Check("Over-budget refresh removes its prior key and leaves valid ordering nodes", () =>
        {
            var cache = new LruCache<int, long>(2, 10, static bytes => bytes);
            cache.Set(1, 4); cache.Set(2, 4); cache.Set(1, 11);
            Require(cache.Count == 1 && cache.Weight == 4 && !cache.TryGet(1, out _) && cache.TryGet(2, out _));
            cache.Set(1, 6); cache.Set(3, 4);
            Require(cache.Count == 2 && cache.Weight == 10 && !cache.TryGet(2, out _) && cache.TryGet(1, out _));
        });
        Check("Invalid refresh leaves its previous value, weight and ordering untouched", () =>
        {
            var cache = new LruCache<int, long>(2, 10, static bytes => bytes);
            cache.Set(1, 4); cache.Set(2, 4);
            ExpectArgumentError(() => cache.Set(1, -1));
            Require(cache.Count == 2 && cache.Weight == 8);
            cache.Set(3, 4);
            Require(!cache.TryGet(1, out _) && cache.TryGet(2, out var value) && value == 4);
        });
        Check("Zero-weight refresh never evicts an entry merely because count is full", () =>
        {
            var cache = new LruCache<int, long>(128, 1, static bytes => bytes);
            for (var i = 0; i < 128; i++) cache.Set(i, 0);
            for (var i = 0; i < 8_192; i++) cache.Set(i & 127, 0);
            Require(cache.Count == 128 && cache.Weight == 0);
            cache.Set(100, 0); cache.Set(128, 0);
            Require(cache.Count == 128 && cache.Weight == 0 && !cache.TryGet(0, out _) && cache.TryGet(100, out _));
        });
        Check("Reused-node refresh handles long.MaxValue weight without overflow", () =>
        {
            var cache = new LruCache<int, long>(2, long.MaxValue, static bytes => bytes);
            cache.Set(1, long.MaxValue - 1); cache.Set(2, 1); cache.Set(2, long.MaxValue);
            Require(cache.Count == 1 && cache.Weight == long.MaxValue && !cache.TryGet(1, out _));
            cache.Set(2, 1); cache.Set(3, long.MaxValue - 1); cache.Set(3, long.MaxValue);
            Require(cache.Count == 1 && cache.Weight == long.MaxValue && !cache.TryGet(2, out _) && cache.TryGet(3, out _));
        });
        Check("Clear releases reused nodes and weight without allocating", () =>
        {
            var cache = new LruCache<int, long>(128, 512, static bytes => bytes);
            for (var i = 0; i < 128; i++) cache.Set(i, 1);
            for (var i = 0; i < 4_096; i++) cache.Set(i & 127, 2);
            // Warm Clear itself before recording managed allocations.
            cache.Clear();
            for (var i = 0; i < 128; i++) cache.Set(i, 2);
            var before = GC.GetAllocatedBytesForCurrentThread();
            cache.Clear();
            var allocated = GC.GetAllocatedBytesForCurrentThread() - before;
            Require(allocated == 0 && cache.Count == 0 && cache.Weight == 0);
            cache.Set(7, 3); cache.Set(7, 4);
            Require(cache.Count == 1 && cache.Weight == 4 && cache.TryGet(7, out var value) && value == 4);
        });
        Check("100,000 existing-key refreshes allocate no nodes versus the legacy Set baseline", () =>
        {
            const int iterations = 100_000;
            var cache = new LruCache<int, long>(128, 512, static bytes => bytes);
            var legacy = new LegacyRefreshingCache(128, 512, static bytes => bytes);
            for (var i = 0; i < 128; i++) { cache.Set(i, 1); legacy.Set(i, 1); }
            // Warm generic comparer, monitor, selectors and both measurement loops.
            Measure(cache, 8_192); Measure(legacy, 8_192);
            var current = Measure(cache, iterations);
            var baseline = Measure(legacy, iterations);
            Require(cache.Count == 128 && cache.Weight == 320 && legacy.Count == 128 && legacy.Weight == 320);
            Require(current.Allocated == 0 && baseline.Allocated >= iterations * 32L);
            for (var i = 0; i < 128; i++) Require(cache.TryGet(i, out var value) && value == 1 + (i & 3));
            Console.WriteLine($"BENCH: {iterations:N0} refreshes / 128 existing keys; legacy {baseline.Allocated:N0} B, {Milliseconds(baseline.Ticks):0.00} ms; reused node {current.Allocated:N0} B, {Milliseconds(current.Ticks):0.00} ms. Allocations cover Set calls only, not image/value construction.");
        });
        return count;
    }

    private static (long Allocated, long Ticks) Measure(LruCache<int, long> cache, int iterations)
    {
        var before = GC.GetAllocatedBytesForCurrentThread();
        var started = Stopwatch.GetTimestamp();
        for (var i = 0; i < iterations; i++) cache.Set(i & 127, 1 + (i & 3));
        var elapsed = Stopwatch.GetTimestamp() - started;
        return (GC.GetAllocatedBytesForCurrentThread() - before, elapsed);
    }

    private static (long Allocated, long Ticks) Measure(LegacyRefreshingCache cache, int iterations)
    {
        var before = GC.GetAllocatedBytesForCurrentThread();
        var started = Stopwatch.GetTimestamp();
        for (var i = 0; i < iterations; i++) cache.Set(i & 127, 1 + (i & 3));
        var elapsed = Stopwatch.GetTimestamp() - started;
        return (GC.GetAllocatedBytesForCurrentThread() - before, elapsed);
    }

    // Test-only baseline reproduces the previous production Set algorithm, including
    // its lock, selector, weighted limits and fresh LinkedListNode on every refresh.
    private sealed class LegacyRefreshingCache
    {
        private readonly object sync = new();
        private readonly int capacity;
        private readonly long maxWeight;
        private readonly Func<long, long> weightSelector;
        private readonly Dictionary<int, (long Value, long Weight, LinkedListNode<int> Node)> items = new();
        private readonly LinkedList<int> order = new();
        private long weight;

        public LegacyRefreshingCache(int capacity, long maxWeight, Func<long, long> weightSelector)
        {
            this.capacity = capacity; this.maxWeight = maxWeight; this.weightSelector = weightSelector;
        }

        public int Count { get { lock (sync) { return items.Count; } } }
        public long Weight { get { lock (sync) { return weight; } } }

        public void Set(int key, long value)
        {
            var itemWeight = weightSelector(value);
            if (itemWeight < 0) throw new ArgumentOutOfRangeException(nameof(value));
            lock (sync)
            {
                RemoveCore(key);
                if (itemWeight > maxWeight) return;
                while (items.Count >= capacity || weight > maxWeight - itemWeight)
                    RemoveCore(order.Last!.Value);
                items.Add(key, (value, itemWeight, order.AddFirst(key)));
                weight += itemWeight;
            }
        }

        private bool RemoveCore(int key)
        {
            if (!items.Remove(key, out var item)) return false;
            order.Remove(item.Node); weight -= item.Weight; return true;
        }
    }

    private static double Milliseconds(long ticks) => ticks * 1000d / Stopwatch.Frequency;
    private static void Require(bool condition) { if (!condition) throw new InvalidOperationException("Cache allocation regression failed."); }
    private static void ExpectArgumentError(Action action)
    {
        try { action(); } catch (ArgumentOutOfRangeException) { return; }
        throw new InvalidOperationException("Expected ArgumentOutOfRangeException.");
    }
}
