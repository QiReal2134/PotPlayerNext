using PotPlayerNext.Services;

public static class PreviewPresentationChecks
{
    public static int Run()
    {
        var count = 0;
        var original = new PreviewWindowBounds(-1440, 240, 960, 640);
        Check("Unadjusted quick preview retains its one-shot first-frame auto-fit", () =>
        {
            var placement = new PreviewInitialPlacement(original);
            // Delayed native initialization notifications report the same outer bounds;
            // XAML's initial SizeChanged is deliberately not an input to this state.
            placement.Observe(original);
            Require(placement.Complete(original, quickPreview: true, overlapped: true));
            Require(!placement.Complete(original, quickPreview: true, overlapped: true));
        });
        Check("Native move during first-frame load suppresses centering", () =>
        {
            var placement = new PreviewInitialPlacement(original);
            var moved = original with { X = -1300, Y = 300 };
            placement.Observe(moved);
            Require(!placement.Complete(moved, quickPreview: true, overlapped: true));
        });
        Check("Native resize during first-frame load suppresses image window fitting", () =>
        {
            var placement = new PreviewInitialPlacement(original);
            var resized = original with { Width = 1200, Height = 800 };
            placement.Observe(resized);
            Require(!placement.Complete(resized, quickPreview: true, overlapped: true));
        });
        Check("Move or resize followed by return to original bounds stays user-adjusted", () =>
        {
            foreach (var changed in new[] { original with { X = -1400 }, original with { Height = 700 } })
            {
                var placement = new PreviewInitialPlacement(original);
                placement.Observe(changed); placement.Observe(original);
                Require(placement.Adjusted);
                Require(!placement.Complete(original, quickPreview: true, overlapped: true));
            }
        });
        Check("First-frame placement samples bounds before queued native notifications", () =>
        {
            foreach (var changed in new[] { original with { Y = 400 }, original with { Width = 1100 } })
            {
                var placement = new PreviewInitialPlacement(original);
                Require(!placement.Complete(changed, quickPreview: true, overlapped: true));
            }
        });
        Check("Normal open and fullscreen retain their no-auto-fit conditions", () =>
        {
            Require(!new PreviewInitialPlacement(original).Complete(original, quickPreview: false, overlapped: true));
            Require(!new PreviewInitialPlacement(original).Complete(original, quickPreview: true, overlapped: false));
        });
        Check("Fullscreen gesture cannot restore pending first-frame auto-fit", () =>
        {
            var placement = new PreviewInitialPlacement(original);
            placement.MarkAdjusted();
            Require(!placement.Complete(original, quickPreview: true, overlapped: true));
        });
        Check("Application auto-fit notifications do not count as user adjustments", () =>
        {
            var placement = new PreviewInitialPlacement(original);
            Require(placement.Complete(original, quickPreview: true, overlapped: true));
            placement.Observe(original with { Width = 360 });
            placement.Observe(original with { X = -1140 });
            placement.MarkAdjusted();
            Require(!placement.Adjusted);
        });
        Check("Same-source detail upgrade leaves original geometry and pan anchors intact", () =>
        {
            var geometry = new PreviewMediaGeometry(6000, 4000);
            // Upgrading a decoded edge does not replace oriented original dimensions.
            Require(!geometry.Adopt(6000, 4000));
            Require(geometry.Width == 6000 && geometry.Height == 4000);
            Require(PreviewDecodePlan.DesiredEdge(geometry.Width, geometry.Height, 960, 640, 1, 1) == 1536);
        });
        Check("Edited source EXIF axes replace geometry before layout and decode demand", () =>
        {
            var geometry = new PreviewMediaGeometry(6000, 4000);
            Require(geometry.Adopt(4000, 6000));
            Require(geometry.Width == 4000 && geometry.Height == 6000);
            var size = PreviewGeometry.Fit(geometry.Width, geometry.Height, 960, 640);
            Require(Math.Abs(size.Width - 4000d * 640 / 6000) < .000001 && size.Height == 640);
            Require(PreviewDecodePlan.DesiredEdge(geometry.Width, geometry.Height, 960, 640, 1, 1) == 1024);
        });
        Check("Edited source dimensions invalidate image pan even at the same aspect ratio", () =>
        {
            var geometry = new PreviewMediaGeometry(6000, 4000);
            Require(geometry.Adopt(3000, 2000));
            Require(geometry.Width == 3000 && geometry.Height == 2000);
            Require(!geometry.Adopt(3000, 2000));
        });
        Check("Small replacement source uses its new original decode limit", () =>
        {
            var geometry = new PreviewMediaGeometry(6000, 4000);
            Require(geometry.Adopt(320, 180));
            Require(PreviewDecodePlan.DesiredEdge(geometry.Width, geometry.Height, 960, 640, 2, 8) == 320);
        });
        return count;

        void Check(string name, Action action) { action(); ++count; Console.WriteLine($"PASS: {name}"); }
    }

    private static void Require(bool condition)
    {
        if (!condition) throw new InvalidOperationException("Preview presentation assertion failed.");
    }
}
