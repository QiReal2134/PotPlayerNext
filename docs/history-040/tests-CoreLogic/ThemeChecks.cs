using PotPlayerNext.Services;

internal static class ThemeChecks
{
    public static int Run()
    {
        var directory = Path.GetFullPath(Path.Combine(TestPaths.Root, "themes", Guid.NewGuid().ToString("N")));
        Directory.CreateDirectory(directory);
        string TestPath(string name) => Path.Combine(directory, name + ".json");
        var count = 0;
        void Check(string name, Action test)
        {
            test(); ++count; Console.WriteLine($"PASS: {name}");
        }

        Check("Textured themes are opt-in for defaults and existing positional callers", () =>
        {
            foreach (var options in new[] { new PlaybackOptions(), new PlaybackOptions(3.5, false, true), new PlaybackOptions(4.5, true, false, false, true, LibraryUiStyles.Cinema) })
            {
                Require(!options.ExperimentalThemeEnabled && options.ThemePreset == LibraryThemes.DefaultPreset);
                Require(LibraryThemes.Effective(options) == LibraryThemes.Default);
            }
            foreach (var preset in LibraryThemes.Presets)
                Require(LibraryThemes.Effective(false, preset.Id) == LibraryThemes.Default);
        });
        Check("Six presets have exact three-character Chinese names and distinct textures", () =>
        {
            Require(LibraryThemes.Presets.Count == 6);
            var expected = new[] { "雾岚青", "亚麻白", "星夜蓝", "玄岩灰", "暮霞金", "梅影紫" };
            Require(LibraryThemes.Presets.Select(preset => preset.Name).SequenceEqual(expected));
            Require(LibraryThemes.Presets.Select(preset => preset.Id).Distinct(StringComparer.OrdinalIgnoreCase).Count() == 6);
            Require(LibraryThemes.Presets.Select(preset => preset.Texture).Distinct(StringComparer.Ordinal).Count() == 6);
            foreach (var preset in LibraryThemes.Presets)
            {
                Require(preset.Name.Length == 3 && preset.Name.All(character => character is >= '\u4e00' and <= '\u9fff'));
                Require("青白蓝灰金紫".Contains(preset.Name[^1]));
                foreach (var color in new[] { preset.LightTintArgb, preset.DarkTintArgb, preset.LightInkArgb, preset.DarkInkArgb })
                    Require((color >> 24) is > 0 and <= 64);
            }
            Require(LibraryThemes.Presets.Select(preset => preset.LightTintArgb).Distinct().Count() == 6);
            Require(LibraryThemes.Presets.Select(preset => preset.DarkInkArgb).Distinct().Count() == 6);
        });
        Check("Theme IDs normalize known values and invalid IDs fall back without opting in", () =>
        {
            foreach (var preset in LibraryThemes.Presets)
            {
                Require(LibraryThemes.Normalize(" " + preset.Id.ToUpperInvariant() + " ") == preset.Id);
                Require(LibraryThemes.Effective(true, preset.Id) == preset.Id);
            }
            foreach (var id in new string?[] { null, "", " ", "unknown", LibraryThemes.Default, "雾岚青" })
            {
                Require(LibraryThemes.Normalize(id) == LibraryThemes.DefaultPreset);
                var options = new PlaybackOptions(ThemePreset: id!).Normalize();
                Require(!options.ExperimentalThemeEnabled && options.ThemePreset == LibraryThemes.DefaultPreset);
                Require(LibraryThemes.Effective(options) == LibraryThemes.Default);
            }
            var enabled = new PlaybackOptions(ExperimentalThemeEnabled: true, ThemePreset: "unknown").Normalize();
            Require(enabled.ExperimentalThemeEnabled && enabled.ThemePreset == LibraryThemes.DefaultPreset);
        });
        Check("Legacy and null settings migrate with texture themes disabled", () =>
        {
            var path = TestPath("legacy");
            File.WriteAllText(path, "{\"SeekSeconds\":3.5,\"HoldDoubleSpeed\":false,\"ExperimentalUiEnabled\":true,\"UiStyle\":\"cinema\"}");
            var legacy = PlaybackSettings.Load(path);
            Require(legacy == new PlaybackOptions(3.5, false, ExperimentalUiEnabled: true, UiStyle: LibraryUiStyles.Cinema));
            Require(!legacy.ExperimentalThemeEnabled);
            File.WriteAllText(path, "{\"ThemePreset\":null}");
            Require(PlaybackSettings.Load(path) == new PlaybackOptions());
            File.WriteAllText(path, "{\"ThemePreset\":\"plum-purple\"}");
            Require(PlaybackSettings.Load(path) == new PlaybackOptions(ThemePreset: "plum-purple"));
            Require(LibraryThemes.Effective(PlaybackSettings.Load(path)) == LibraryThemes.Default);
        });
        Check("Themes opt out while retaining selection independently of UI styles", () =>
        {
            var options = new PlaybackOptions(ExperimentalUiEnabled: false, UiStyle: LibraryUiStyles.Cinema, ExperimentalThemeEnabled: true, ThemePreset: "linen-ivory");
            Require(LibraryThemes.Effective(options) == "linen-ivory" && LibraryUiStyles.Effective(options) == LibraryUiStyles.Default);
            options = (options with { ExperimentalThemeEnabled = false, ExperimentalUiEnabled = true }).Normalize();
            Require(LibraryThemes.Effective(options) == LibraryThemes.Default && options.ThemePreset == "linen-ivory");
            Require(LibraryUiStyles.Effective(options) == LibraryUiStyles.Cinema);
            Require(LibraryThemes.Effective(options with { ExperimentalThemeEnabled = true }) == "linen-ivory");
        });
        Check("Theme evidence overrides require a destination and a known ID", () =>
        {
            var options = new PlaybackOptions(4.5, false, true, false, true, LibraryUiStyles.Cinema);
            foreach (var destination in new string?[] { null, "", " " })
                Require(ReferenceEquals(options, LibraryThemes.TestOverride(options, destination, "sunset-amber")));
            foreach (var id in new string?[] { null, "", "unknown", "暮霞金" })
                Require(ReferenceEquals(options, LibraryThemes.TestOverride(options, "evidence.jsonl", id)));
            var amber = LibraryThemes.TestOverride(options, "evidence.jsonl", " SUNSET-AMBER ");
            Require(amber == (options with { ExperimentalThemeEnabled = true, ThemePreset = "sunset-amber" }));
            Require(LibraryThemes.TestOverride(amber, "evidence.jsonl", " DEFAULT ") == (amber with { ExperimentalThemeEnabled = false }));
            Require(!options.ExperimentalThemeEnabled && options.ExperimentalUiEnabled);
        });
        Check("All presets persist and retain their selection after opt-out", () =>
        {
            var path = TestPath("round-trip");
            foreach (var preset in LibraryThemes.Presets)
            {
                var options = new PlaybackOptions(3.5, false, true, false, true, LibraryUiStyles.Cinema, true, preset.Id);
                PlaybackSettings.Save(options, path);
                Require(PlaybackSettings.Load(path) == options);
                PlaybackSettings.Update(current => current with { ExperimentalThemeEnabled = false }, path);
                Require(PlaybackSettings.Load(path) == (options with { ExperimentalThemeEnabled = false }));
            }
        });
        Check("Playback, preview, UI style, and theme updates preserve independent preferences", () =>
        {
            var path = TestPath("independent");
            var options = new PlaybackOptions(2.5, true, false, false, true, LibraryUiStyles.Cinema, true, "night-indigo");
            PlaybackSettings.Save(options, path);
            PlaybackSettings.Update(current => current with { ShowPreviewControls = true }, path);
            PlaybackSettings.Update(current => current with { SeekSeconds = 4.5, HoldDoubleSpeed = false }, path);
            PlaybackSettings.Update(current => current with { ExperimentalUiEnabled = false, UiStyle = LibraryUiStyles.Compact }, path);
            Require(PlaybackSettings.Load(path) == (options with { ShowPreviewControls = true, SeekSeconds = 4.5, HoldDoubleSpeed = false, ExperimentalUiEnabled = false, UiStyle = LibraryUiStyles.Compact }));
            PlaybackSettings.Update(current => current with { ExperimentalThemeEnabled = false, ThemePreset = "plum-purple" }, path);
            Require(PlaybackSettings.Load(path).ThemePreset == "plum-purple" && !PlaybackSettings.Load(path).ExperimentalThemeEnabled);
        });
        Check("Concurrent UI, theme, and preview settings merges do not erase each other", () =>
        {
            var path = TestPath("concurrent");
            PlaybackSettings.Save(new PlaybackOptions(), path);
            Parallel.Invoke(
                () => { for (var i = 0; i < 12; ++i) PlaybackSettings.Update(current => current with { ExperimentalUiEnabled = true, UiStyle = LibraryUiStyles.Cinema }, path); },
                () => { for (var i = 0; i < 12; ++i) PlaybackSettings.Update(current => current with { ExperimentalThemeEnabled = true, ThemePreset = "basalt-gray" }, path); },
                () => { for (var i = 0; i < 12; ++i) PlaybackSettings.Update(current => current with { ShowPreviewControls = true, ExplorerPreviewEnabled = false }, path); });
            Require(PlaybackSettings.Load(path) == new PlaybackOptions(ShowPreviewControls: true, ExplorerPreviewEnabled: false, ExperimentalUiEnabled: true,
                UiStyle: LibraryUiStyles.Cinema, ExperimentalThemeEnabled: true, ThemePreset: "basalt-gray"));
            Require(Directory.GetFiles(directory, Path.GetFileName(path) + ".*.tmp").Length == 0);
        });
        return count;
    }

    private static void Require(bool condition)
    {
        if (!condition) throw new InvalidOperationException("Theme assertion failed.");
    }
}
