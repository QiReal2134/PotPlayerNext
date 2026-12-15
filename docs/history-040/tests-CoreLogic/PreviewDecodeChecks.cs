using PotPlayerNext.Services;

public static class PreviewDecodeChecks
{
    public static int Run()
    {
        var count = 0;
        Check("Initial preview decode uses bounded physical-pixel buckets", () =>
        {
            Require(PreviewDecodePlan.InitialEdge(300, 180, 1) == 512);
            Require(PreviewDecodePlan.InitialEdge(640, 480, 1) == 1024);
            Require(PreviewDecodePlan.InitialEdge(960, 640, 1) == 1536);
            Require(PreviewDecodePlan.InitialEdge(1600, 900, 1) == 2048);
            Require(PreviewDecodePlan.InitialEdge(1920, 1080, 1) == 2560);
            Require(PreviewDecodePlan.InitialEdge(7680, 4320, 1) == 2560);
        });
        Check("Preview DIP sizes account for display scale exactly once", () =>
        {
            Require(PreviewDecodePlan.InitialEdge(960, 640, .5) == 1024);
            Require(PreviewDecodePlan.InitialEdge(960, 640, 1.5) == 2048);
            Require(PreviewDecodePlan.InitialEdge(960, 640, 2) == 2560);
            Require(PreviewDecodePlan.DesiredEdge(4000, 2250, 640, 480, 1.5, 1) == 1536);
        });
        Check("Aspect fit distinguishes landscape, EXIF portrait and square sources", () =>
        {
            Require(PreviewDecodePlan.DesiredEdge(3200, 1800, 960, 640, 1, 1) == 1536);
            Require(PreviewDecodePlan.DesiredEdge(1800, 3200, 960, 640, 1, 1) == 1024);
            Require(PreviewDecodePlan.DesiredEdge(3000, 3000, 960, 640, 1, 1) == 1024);
            Require(PreviewDecodePlan.DesiredEdge(100000, 100, 960, 640, 1, 1) == 1536);
            Require(PreviewDecodePlan.DesiredEdge(100, 100000, 960, 640, 1, 1) == 1024);
        });
        Check("Known rasters are not upscaled; SVG logical dimensions do not cap detail", () =>
        {
            Require(PreviewDecodePlan.DesiredEdge(320, 180, 960, 640, 2, 8) == 320);
            Require(PreviewDecodePlan.DesiredEdge(1, 1, 960, 640, 1, 1) == 1);
            Require(PreviewDecodePlan.DesiredEdge(750, 500, 1920, 1080, 1, 1) == 750);
            Require(PreviewDecodePlan.DesiredEdge(320, 180, 960, 640, 1, 1, vector: true) == 1536);
            Require(PreviewDecodePlan.DesiredEdge(320, 180, 960, 640, 2, 8, vector: true) == 2560);
        });
        Check("Zoom targets increase monotonically, clamp 1..8 and never exceed 2560", () =>
        {
            Require(PreviewDecodePlan.DesiredEdge(6000, 4000, 640, 480, 1, 1) == 1024);
            Require(PreviewDecodePlan.DesiredEdge(6000, 4000, 640, 480, 1, 1.5) == 1536);
            Require(PreviewDecodePlan.DesiredEdge(6000, 4000, 640, 480, 1, 3) == 2560);
            Require(PreviewDecodePlan.DesiredEdge(6000, 4000, 640, 480, 1, .1) == 1024);
            Require(PreviewDecodePlan.DesiredEdge(6000, 4000, 640, 480, 1, 100) == 2560);
            uint previous = 0;
            for (var zoom = 1d; zoom <= 8; zoom += .125)
            {
                var edge = PreviewDecodePlan.DesiredEdge(6000, 4000, 640, 480, 1, zoom);
                Require(edge >= previous && edge <= PreviewDecodePlan.MaximumEdge);
                previous = edge;
            }
        });
        Check("Unmeasured or invalid viewports use a finite safe target", () =>
        {
            foreach (var invalid in new[] { 0d, -1d, double.NaN, double.NegativeInfinity, double.PositiveInfinity })
            {
                Require(PreviewDecodePlan.InitialEdge(invalid, 640, 1) == 512);
                Require(PreviewDecodePlan.InitialEdge(960, invalid, 1) == 512);
                Require(PreviewDecodePlan.DesiredEdge(3200, 1800, invalid, 640, 1, 8) == 512);
                Require(PreviewDecodePlan.DesiredEdge(3200, 1800, 960, invalid, 1, 8) == 512);
                Require(PreviewDecodePlan.DesiredEdge(128, 64, invalid, invalid, 1, 1) == 128);
            }
            Require(PreviewDecodePlan.DesiredEdge(0, 0, 960, 640, 1, 1) == 1536);
            Require(PreviewDecodePlan.DesiredEdge(0, 900, 960, 640, 1, 2) == 2560);
        });
        Check("Invalid scale and zoom fall back; finite arithmetic overflow saturates", () =>
        {
            foreach (var invalid in new[] { 0d, -1d, double.NaN, double.NegativeInfinity, double.PositiveInfinity })
            {
                Require(PreviewDecodePlan.InitialEdge(640, 480, invalid) == 1024);
                Require(PreviewDecodePlan.DesiredEdge(6000, 4000, 640, 480, invalid, 1) == 1024);
                Require(PreviewDecodePlan.DesiredEdge(6000, 4000, 640, 480, 1, invalid) == 1024);
            }
            Require(PreviewDecodePlan.InitialEdge(double.MaxValue, double.MaxValue, double.MaxValue) == 2560);
            Require(PreviewDecodePlan.DesiredEdge(uint.MaxValue, uint.MaxValue, double.MaxValue, double.MaxValue, double.MaxValue, 8) == 2560);
            Require(PreviewDecodePlan.InitialEdge(double.Epsilon, double.Epsilon, double.Epsilon) == 512);
        });
        Check("Discrete buckets avoid reload requests for small within-bucket resizes", () =>
        {
            foreach (var width in new[] { 640d, 641d, 642d, 650d })
                Require(PreviewDecodePlan.DesiredEdge(6000, 4000, width, 480, 1, 1) == 1024);
            foreach (var edge in new uint[] { 512, 1024, 1536, 2048 })
            {
                var threshold = edge / 1.1;
                Require(PreviewDecodePlan.InitialEdge(threshold - .001, 1, 1) == edge);
                Require(PreviewDecodePlan.InitialEdge(threshold + .001, 1, 1) == edge + 512);
            }
        });
        Check("Upgrade-only caller retains the current image when zoom decreases", () =>
        {
            var currentEdge = PreviewDecodePlan.DesiredEdge(6000, 4000, 640, 480, 1, 8);
            foreach (var zoom in new[] { 8d, 4d, 2d, 1d })
            {
                var desired = PreviewDecodePlan.DesiredEdge(6000, 4000, 640, 480, 1, zoom);
                if (desired > currentEdge) currentEdge = desired;
                Require(currentEdge == 2560);
            }
        });
        Check("Viewport buckets reduce decoded-pixel estimates without claiming process memory", () =>
        {
            var original = ImageDecodeBudget.Calculate(4000, 4000, 2560);
            var initialEdge = PreviewDecodePlan.InitialEdge(640, 480, 1);
            var initial = ImageDecodeBudget.Calculate(4000, 4000, (int)initialEdge);
            var oldPixels = (long)original.Width * original.Height;
            var newPixels = (long)initial.Width * initial.Height;
            Require(oldPixels == 6_553_600 && newPixels == 1_048_576);
            Require(newPixels * 100 / oldPixels == 16);
        });
        return count;

        void Check(string name, Action action) { action(); ++count; Console.WriteLine($"PASS: {name}"); }
    }

    private static void Require(bool condition)
    {
        if (!condition) throw new InvalidOperationException("Preview decode-plan assertion failed.");
    }
}
