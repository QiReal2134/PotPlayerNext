using System.Buffers.Binary;
using System.Diagnostics;
using System.Runtime.InteropServices.WindowsRuntime;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

using Windows.Graphics.Imaging;
using Windows.Media.Editing;
using Windows.Media.MediaProperties;
using Windows.Media.Transcoding;
using Windows.Storage;

// Workspace-only fixture adapter. Pure raster fixtures are truly encoded, then fully decoded.
// Windows encoders are optional; no downloads, codec installation, WinUI, or input injection.
const int width = 320, height = 180;
var root = Path.GetFullPath(Directory.GetCurrentDirectory());
if (!File.Exists(Path.Combine(root, "formats", "media-formats.json")))
    throw new InvalidOperationException("Run this helper from the repository root.");
var run = Guid.NewGuid().ToString("N");
var output = Path.GetFullPath(args.Length == 0 ? Path.Combine(root, "artifacts", "extended-format-fixtures-032", run) : args[0]);
if (!output.StartsWith(root + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
    throw new InvalidOperationException("Fixture outputs must stay inside this workspace.");
Directory.CreateDirectory(output);
var targetDir = Environment.GetEnvironmentVariable("CARGO_TARGET_DIR");
var checker = Path.Combine(string.IsNullOrWhiteSpace(targetDir) ? Path.Combine(root, "ui-ts", "src-tauri", "target") : targetDir, "release", "examples", "check_raster.exe");
if (!File.Exists(checker)) throw new FileNotFoundException("Build the Rust check_raster example first.", checker);
var fixtures = new List<Fixture>();
var folder = await StorageFolder.GetFolderFromPathAsync(output);

CreateRaster("TGA raw24 bottom-right origin", ".tga", "tga-raw24", stream => WriteTga(stream, false, false, 0x10), (x, y) => Color(x, y));
CreateRaster("TGA RLE32 alpha top-left origin", ".tga", "tga-rle32", stream => WriteTga(stream, true, false, 0x28), (x, y) => Premultiply(Color(x, y), 128));
CreateRaster("TGA RLE grayscale16 alpha", ".tga", "tga-gray16", stream => WriteTga(stream, true, true, 0x28), (x, y) => Premultiply(new(Gray(x, y), Gray(x, y), Gray(x, y), 255), 128));
for (var type = 1; type <= 6; type++)
{
    var kind = type;
    var extension = type switch { 1 or 4 => ".pbm", 2 or 5 => ".pgm", _ => ".ppm" };
    CreateRaster($"Netpbm P{type}{(type is 2 or 5 or 6 ? " 16-bit" : "")}", extension, $"pnm-p{type}", stream => WritePnm(stream, kind),
        (x, y) => kind is 1 or 4 ? (Black(x, y) ? new(0, 0, 0, 255) : new(255, 255, 255, 255))
            : kind is 2 or 5 ? new(Gray(x, y), Gray(x, y), Gray(x, y), 255) : Color(x, y));
}
CreateRaster("Netpbm P6 generic PNM suffix", ".pnm", "pnm-generic", stream => WritePnm(stream, 6), (x, y) => Color(x, y));
CreateRaster("Netpbm P7 RGB depth-default tuple", ".pam", "pam-rgb", stream => WritePam(stream, 3, false), (x, y) => Color(x, y));
CreateRaster("Netpbm P7 RGB_ALPHA 16-bit", ".pam", "pam-rgba16", stream => WritePam(stream, 4, true), (x, y) => Premultiply(Color(x, y), 128));
CreateRaster("QOI RGBA run/RGB chunk mix with constant alpha", ".qoi", "qoi-rgba", WriteQoi, (x, y) => Premultiply(Color(x, y), 128));
CreateRaster("PCX 24-bit RGB RLE", ".pcx", "pcx-rgb", stream => WritePcx(stream, 3), (x, y) => Color(x, y));
CreateRaster("PCX 8-bit grayscale RLE", ".pcx", "pcx-gray", stream => WritePcx(stream, 1), (x, y) => { var gray = Gray(x, y); return new(gray, gray, gray, 255); });
CreateRaster("CUR 32-bit alpha bottom-up", ".cur", "cur-32", stream => stream.Write(BuildCursor(paletteMode: false)), (x, y) => Premultiply(Color(x, y), 128), 64, 64);
CreateRaster("CUR 8-bit palette with AND mask", ".cur", "cur-8", stream => stream.Write(BuildCursor(paletteMode: true)), (x, y) => Color(x, y), 64, 64);
CreateRaster("ANI first frame (RIFF/ACON)", ".ani", "ani-first", stream => WriteAni(stream, BuildCursor(paletteMode: false)), (x, y) => Premultiply(Color(x, y), 128), 64, 64);
await CreateJfifAliasAsync();
await CreateVideoAsync();

var passed = fixtures.Where(f => f.Required).All(f => f.Status == "created");
var manifest = Path.Combine(output, "manifest.json");
await File.WriteAllTextAsync(manifest, JsonSerializer.Serialize(new
{
    schemaVersion = 1,
    timestampUtc = DateTimeOffset.UtcNow,
    run,
    output,
    passed,
    decoderSha256 = Hash(checker),
    scope = "Actual portable raster encoding/full pixel decode and optional Windows media encoding. WebView rendering and playback are validated separately.",
    fixtures,
    exclusions = new[] { "No codec/system configuration changes", "No external downloads", "No renamed bytes presented as a different container", "No claim of 3GPP2, MPEG-4 Part2, QuickTime or MPEG-2 TS encoding without a true fixture" }
}, new JsonSerializerOptions { WriteIndented = true, PropertyNamingPolicy = JsonNamingPolicy.CamelCase }));
Console.WriteLine($"{(passed ? "PASS" : "FAIL")}: {fixtures.Count(f => f.Status == "created")} actual fixtures. Manifest: {manifest}");
return passed ? 0 : 1;

void CreateRaster(string format, string extension, string name, Action<Stream> encode, Func<int, int, Pixel> expected, int w = width, int h = height)
{
    var path = Path.Combine(output, $"{name}-{run}{extension}");
    var watch = Stopwatch.StartNew();
    try
    {
        using (var target = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None)) encode(target);
        var info = new ProcessStartInfo(checker) { UseShellExecute = false, RedirectStandardOutput = true, CreateNoWindow = true };
        info.ArgumentList.Add(path);
        using var process = Process.Start(info) ?? throw new InvalidOperationException("Could not start decoder");
        using var reader = new BinaryReader(process.StandardOutput.BaseStream);
        if (reader.ReadUInt32() != w || reader.ReadUInt32() != h)
            throw new InvalidDataException("Portable fixture dimensions differ.");
        var pixels = reader.ReadBytes(checked(w * h * 4));
        if (!process.WaitForExit(10000) || process.ExitCode != 0 || pixels.Length != w*h*4)
            throw new InvalidDataException("Raster decode did not complete.");
        for (var y = 0; y < h; y++)
        for (var x = 0; x < w; x++)
        {
            var pixel = expected(x, y); var offset = (y * w + x) * 4;
            if (pixels[offset] != pixel.B || pixels[offset + 1] != pixel.G ||
                pixels[offset + 2] != pixel.R || pixels[offset + 3] != pixel.A)
                throw new InvalidDataException($"Portable fixture pixel mismatch at {x},{y}.");
        }
        fixtures.Add(new(format, extension, true, "created", path, (uint)w, (uint)h, Hash(path), new FileInfo(path).Length,
            "Local deterministic format writer", "Tauri Rust raster/full pixel comparison", "true encoded raster", Milliseconds: watch.ElapsedMilliseconds));
        Console.WriteLine($"CREATED: {format}: {path}");
    }
    catch (Exception error)
    {
        fixtures.Add(new(format, extension, true, "failed", path, Reason: error.Message));
        Console.WriteLine($"FAILED: {format}: {error}");
    }
}

void WriteTga(Stream stream, bool rle, bool grayscale, byte descriptor)
{
    using var writer = new BinaryWriter(stream, Encoding.ASCII, true);
    var header = new byte[18]; header[0] = 3; header[2] = (byte)(grayscale ? (rle ? 11 : 3) : (rle ? 10 : 2));
    BinaryPrimitives.WriteUInt16LittleEndian(header.AsSpan(12), width);
    BinaryPrimitives.WriteUInt16LittleEndian(header.AsSpan(14), height);
    header[16] = (byte)(grayscale ? 16 : rle ? 32 : 24); header[17] = descriptor;
    writer.Write(header); writer.Write("PPN"u8);
    for (var y = 0; y < height; y++)
    for (var x = 0; x < width;)
    {
        var count = rle ? Math.Min(40 - x % 40, width - x) : 1;
        if (rle) writer.Write((byte)(0x80 | (count - 1)));
        var logicalX = (descriptor & 0x10) == 0 ? x : width - 1 - x;
        var logicalY = (descriptor & 0x20) != 0 ? y : height - 1 - y;
        var pixel = Color(logicalX, logicalY);
        if (grayscale) { writer.Write(Gray(logicalX, logicalY)); writer.Write((byte)128); }
        else { writer.Write(pixel.B); writer.Write(pixel.G); writer.Write(pixel.R); if (rle) writer.Write((byte)128); }
        x += count;
    }
}

void WritePnm(Stream stream, int type)
{
    using var writer = new BinaryWriter(stream, Encoding.ASCII, true);
    var max = type is 2 or 5 or 6 ? 65_535 : 255;
    writer.Write(Encoding.ASCII.GetBytes($"P{type}\n# Actual {width}x{height} PotPlayerNext fixture\n{width} {height}\n" + (type is 1 or 4 ? "" : $"{max}\n")));
    for (var y = 0; y < height; y++)
    {
        for (var x = 0; x < width; x++)
        {
            if (type == 4)
            {
                if ((x & 7) != 0) continue;
                var packed = 0;
                for (var bit = 0; bit < 8 && x + bit < width; bit++) if (Black(x + bit, y)) packed |= 1 << (7 - bit);
                writer.Write((byte)packed);
            }
            else if (type == 1) writer.Write(Encoding.ASCII.GetBytes(Black(x, y) ? "1 " : "0 "));
            else
            {
                var pixel = Color(x, y);
                var samples = type is 2 or 5 ? new[] { Gray(x, y) } : new[] { pixel.R, pixel.G, pixel.B };
                foreach (var sample in samples)
                {
                    var value = max == 65_535 ? sample * 257 : sample;
                    if (type < 4) writer.Write(Encoding.ASCII.GetBytes($"{value} "));
                    else if (max > 255) { writer.Write((byte)(value >> 8)); writer.Write((byte)value); }
                    else writer.Write((byte)value);
                }
            }
            if (type < 4 && x % 4 == 3) writer.Write((byte)'\n');
        }
        if (type < 4) writer.Write((byte)'\n');
    }
}

void WritePam(Stream stream, int depth, bool wide)
{
    using var writer = new BinaryWriter(stream, Encoding.ASCII, true);
    var max = wide ? 65_535 : 255;
    writer.Write(Encoding.ASCII.GetBytes($"P7\n# Actual {width}x{height} PotPlayerNext fixture\nWIDTH {width}\nHEIGHT {height}\nDEPTH {depth}\nMAXVAL {max}\n"));
    if (depth == 4) writer.Write(Encoding.ASCII.GetBytes("TUPLTYPE RGB_ALPHA\n"));
    writer.Write(Encoding.ASCII.GetBytes("ENDHDR\n"));
    for (var y = 0; y < height; y++)
    for (var x = 0; x < width; x++)
    {
        var pixel = Color(x, y);
        foreach (var sample in depth == 4 ? new byte[] { pixel.R, pixel.G, pixel.B, 128 } : new byte[] { pixel.R, pixel.G, pixel.B })
        {
            var value = wide ? sample * 257 : sample;
            if (wide) { writer.Write((byte)(value >> 8)); writer.Write((byte)value); }
            else writer.Write((byte)value);
        }
    }
}

void WriteQoi(Stream stream)
{
    using var writer = new BinaryWriter(stream, Encoding.ASCII, true);
    writer.Write("qoif"u8);
    Span<byte> bigEndian = stackalloc byte[4];
    BinaryPrimitives.WriteUInt32BigEndian(bigEndian, width);
    writer.Write(bigEndian);
    BinaryPrimitives.WriteUInt32BigEndian(bigEndian, height);
    writer.Write(bigEndian);
    writer.Write((byte)4);
    writer.Write((byte)0);
    byte[] previous = [0, 0, 0, 255];
    var entries = new byte[64 * 4];
    var current = new byte[4];
    var run = 0;
    for (var y = 0; y < height; y++)
    for (var x = 0; x < width; x++)
    {
        var pixel = Color(x, y);
        current[0] = pixel.R; current[1] = pixel.G; current[2] = pixel.B; current[3] = 128;
        if (current.AsSpan().SequenceEqual(previous))
        {
            // QOI_OP_RUN stores run-1 and must stay below the 63/64 RGB/RGBA tag values.
            if (++run == 62) { writer.Write((byte)(0xc0 | (run - 1))); run = 0; }
            continue;
        }
        if (run > 0) { writer.Write((byte)(0xc0 | (run - 1))); run = 0; }
        var slot = (current[0] * 3 + current[1] * 5 + current[2] * 7 + current[3] * 11) & 63;
        if (entries.AsSpan(slot * 4, 4).SequenceEqual(current))
        {
            writer.Write((byte)slot);
        }
        else
        {
            var dr = current[0] - previous[0];
            var dg = current[1] - previous[1];
            var db = current[2] - previous[2];
            if (dr is >= -2 and <= 1 && dg is >= -2 and <= 1 && db is >= -2 and <= 1)
                writer.Write((byte)(0x40 | ((dr + 2) << 4) | ((dg + 2) << 2) | (db + 2)));
            else if (dg is >= -32 and <= 31 && dr - dg is >= -8 and <= 7 && db - dg is >= -8 and <= 7)
            {
                writer.Write((byte)(0x80 | (dg + 32)));
                writer.Write((byte)(((dr - dg + 8) << 4) | (db - dg + 8)));
            }
            else if (current[3] == previous[3]) { writer.Write((byte)0xfe); writer.Write(current[0]); writer.Write(current[1]); writer.Write(current[2]); }
            else { writer.Write((byte)0xff); writer.Write(current[0]); writer.Write(current[1]); writer.Write(current[2]); writer.Write(current[3]); }
            current.CopyTo(entries, slot * 4);
        }
        previous = [.. current];
    }
    if (run > 0) writer.Write((byte)(0xc0 | (run - 1)));
    writer.Write(new byte[] { 0, 0, 0, 0, 0, 0, 0, 1 });
}

void WritePcx(Stream stream, int planeCount)
{
    using var writer = new BinaryWriter(stream, Encoding.ASCII, true);
    byte PlaneValue(int x, int y, int plane) => planeCount == 1 ? Gray(x, y)
        : plane switch { 0 => Color(x, y).R, 1 => Color(x, y).G, 2 => Color(x, y).B, _ => (byte)128 };
    var header = new byte[128];
    header[0] = 10; header[1] = 5; header[2] = 1; header[3] = 8;
    BinaryPrimitives.WriteUInt16LittleEndian(header.AsSpan(8), width - 1);
    BinaryPrimitives.WriteUInt16LittleEndian(header.AsSpan(10), height - 1);
    header[65] = (byte)planeCount;
    BinaryPrimitives.WriteUInt16LittleEndian(header.AsSpan(66), width);
    BinaryPrimitives.WriteUInt16LittleEndian(header.AsSpan(68), (ushort)(planeCount == 1 ? 2 : 1));
    writer.Write(header);
    for (var y = 0; y < height; y++)
    for (var plane = 0; plane < planeCount; plane++)
    for (var x = 0; x < width;)
    {
        // Runs never cross scan-line or plane boundaries; values that look like markers are escaped.
        var value = PlaneValue(x, y, plane);
        var run = 1;
        while (run < 63 && x + run < width && PlaneValue(x + run, y, plane) == value) run++;
        if (run > 1 || (value & 0xc0) == 0xc0) writer.Write((byte)(0xc0 | run));
        writer.Write(value);
        x += run;
    }
}

// ICO/CUR entry dimensions are single bytes (0 = 256), so cursor fixtures use 64x64.
byte[] BuildCursor(bool paletteMode)
{
    const int size = 64;
    var bits = paletteMode ? 8 : 32;
    var stride = (size * bits + 31) / 32 * 4;
    var maskStride = (size + 31) / 32 * 4;
    var xor = new byte[stride * size];
    var and = new byte[maskStride * size];
    byte[]? palette = null;
    if (paletteMode)
    {
        palette = new byte[256 * 4];
        for (var index = 0; index < 256; index++)
        {
            var pixel = index < 48 ? Color((index % 8) * 40, (index / 8) * 30) : default;
            palette[index * 4] = pixel.B; palette[index * 4 + 1] = pixel.G; palette[index * 4 + 2] = pixel.R;
        }
        for (var fileY = 0; fileY < size; fileY++)
        for (var x = 0; x < size; x++)
            xor[fileY * stride + x] = (byte)((size - 1 - fileY) / 30 * 8 + x / 40);
    }
    else
    {
        for (var fileY = 0; fileY < size; fileY++)
        for (var x = 0; x < size; x++)
        {
            var pixel = Color(x, size - 1 - fileY);
            var offset = fileY * stride + x * 4;
            xor[offset] = pixel.B; xor[offset + 1] = pixel.G; xor[offset + 2] = pixel.R; xor[offset + 3] = 128;
        }
    }
    using var dib = new BinaryWriter(new MemoryStream(), Encoding.ASCII, true);
    dib.Write(40); dib.Write(size); dib.Write(size * 2); dib.Write((short)1); dib.Write((short)bits);
    dib.Write(0); dib.Write(0); dib.Write(0); dib.Write(0);
    dib.Write(palette?.Length / 4 ?? 0); dib.Write(0);
    if (palette is not null) dib.Write(palette);
    dib.Write(xor); dib.Write(and);
    var payload = ((MemoryStream)dib.BaseStream).ToArray();
    using var writer = new BinaryWriter(new MemoryStream(), Encoding.ASCII, true);
    writer.Write((short)0); writer.Write((short)2); writer.Write((short)1);
    writer.Write((byte)size); writer.Write((byte)size); writer.Write((byte)0); writer.Write((byte)0);
    writer.Write((short)0); writer.Write((short)0);
    writer.Write(payload.Length); writer.Write(22);
    writer.Write(payload);
    return ((MemoryStream)writer.BaseStream).ToArray();
}

void WriteAni(Stream stream, byte[] cursor)
{
    using var writer = new BinaryWriter(stream, Encoding.ASCII, true);
    writer.Write("RIFF"u8);
    writer.Write(4 + 44 + 16 + cursor.Length + (cursor.Length & 1));
    writer.Write("ACON"u8);
    writer.Write("anih"u8); writer.Write(36); writer.Write(new byte[36]);
    writer.Write("fram"u8); writer.Write(8 + cursor.Length + (cursor.Length & 1));
    writer.Write("icon"u8); writer.Write(cursor.Length);
    writer.Write(cursor);
    if ((cursor.Length & 1) == 1) writer.Write((byte)0);
}

async Task CreateJfifAliasAsync()
{
    string? path = null;
    try
    {
        var original = ExistingFixture(".jpg");
        path = Path.Combine(output, $"jpeg-alias-{run}.jfif"); File.Copy(original, path, false);
        using (var input = File.OpenRead(path)) { if (input.ReadByte() != 255 || input.ReadByte() != 216) throw new InvalidDataException("Not a JPEG codestream."); }
        var file = await StorageFile.GetFileFromPathAsync(path);
        using var stream = await file.OpenReadAsync();
        var decoder = await BitmapDecoder.CreateAsync(stream);
        using var pixels = await decoder.GetSoftwareBitmapAsync(BitmapPixelFormat.Bgra8, BitmapAlphaMode.Premultiplied);
        if (pixels.PixelWidth != width || pixels.PixelHeight != height) throw new InvalidDataException("JPEG alias dimensions differ.");
        fixtures.Add(new("JPEG .jfif alias", ".jfif", true, "created", path, width, height, Hash(path), new FileInfo(path).Length,
            "Existing Windows JPEG fixture; byte-identical alias", decoder.DecoderInformation.FriendlyName, "JPEG extension alias, not new encoding"));
    }
    catch (Exception error) { fixtures.Add(new("JPEG .jfif alias", ".jfif", true, "failed", path, Reason: error.Message)); }
}

async Task CreateVideoAsync()
{
    StorageFile? mp4 = null;
    var composition = new MediaComposition();
    try
    {
        var image = await StorageFile.GetFileFromPathAsync(ExistingFixture(".png"));
        composition.Clips.Add(await MediaClip.CreateFromImageFileAsync(image, TimeSpan.FromSeconds(2)));
        // MP4V is an officially registered MPEG-4 container suffix, not a claim of Part2 video.
        mp4 = await folder.CreateFileAsync($"h264-mp4-alias-{run}.mp4v", CreationCollisionOption.FailIfExists);
        var profile = Profile("MPEG4");
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(45));
        var rendered = await composition.RenderToFileAsync(mp4, MediaTrimmingPreference.Precise, profile).AsTask(deadline.Token);
        if (rendered != TranscodeFailureReason.None) throw new NotSupportedException($"MP4 render failed: {rendered}");
        await RecordVideoAsync("H.264 MP4 .mp4v alias", ".mp4v", mp4, "MPEG4", "MediaComposition / H.264 MPEG4", "True MPEG4 container; documented extension alias, not MPEG-4 Part2");
    }
    catch (Exception error) { fixtures.Add(new("H.264 MP4 .mp4v alias", ".mp4v", false, "optionalUnsupported", mp4?.Path, Reason: error.Message)); }
    finally { composition.Clips.Clear(); }

    StorageFile? threeGp = null;
    if (mp4 is not null && fixtures.Any(f => f.Extension == ".mp4v" && f.Status == "created"))
    {
        try
        {
            threeGp = await folder.CreateFileAsync($"h264-3gp-{run}.3gpp", CreationCollisionOption.FailIfExists);
            var transcoder = new MediaTranscoder { AlwaysReencode = true };
            using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(45));
            var prepared = await transcoder.PrepareFileTranscodeAsync(mp4, threeGp, Profile("3GP")).AsTask(deadline.Token);
            if (!prepared.CanTranscode) throw new NotSupportedException($"3GP prepare failed: {prepared.FailureReason}");
            await prepared.TranscodeAsync().AsTask(deadline.Token);
            await RecordVideoAsync("H.264 true 3GP .3gpp", ".3gpp", threeGp, "3GP", "MediaTranscoder / 3GP container H.264", "True 3GP brand verified; .3gpp registered suffix");
        }
        catch (Exception error) { fixtures.Add(new("H.264 true 3GP .3gpp", ".3gpp", false, "optionalUnsupported", threeGp?.Path, Reason: error.Message)); }
    }
    else fixtures.Add(new("H.264 true 3GP .3gpp", ".3gpp", false, "optionalUnsupported", null, Reason: "No real MP4 source encoder was available for transcoding."));
    fixtures.Add(new("3GPP2 .3gp2", ".3gp2", false, "optionalUnsupported", null,
        Evidence: "Documented MPEG-4 source suffix only", Reason: "This helper has no genuine 3GPP2 authoring path; it does not rename MP4/3GP bytes and claim 3GPP2 encoding."));
}

MediaEncodingProfile Profile(string container)
{
    var profile = MediaEncodingProfile.CreateMp4(VideoEncodingQuality.Vga);
    profile.Container.Subtype = container;
    profile.Video.Width = width; profile.Video.Height = height; profile.Video.Bitrate = 400_000;
    profile.Video.FrameRate.Numerator = 30; profile.Video.FrameRate.Denominator = 1;
    return profile;
}

async Task RecordVideoAsync(string format, string extension, StorageFile file, string container, string encoder, string evidence)
{
    // Read ftyp, not the suffix. Different ISO BMFF variants cannot be claimed by renaming.
    using var input = File.OpenRead(file.Path);
    var box = new byte[32]; input.ReadExactly(box);
    if (!box.AsSpan(4, 4).SequenceEqual("ftyp"u8)) throw new InvalidDataException("No ISO BMFF ftyp box.");
    var brand = Encoding.ASCII.GetString(box, 8, 4);
    if (container == "3GP" ? !brand.StartsWith("3gp", StringComparison.Ordinal) : brand is not ("isom" or "mp41" or "mp42" or "MSNV"))
        throw new InvalidDataException($"Container brand {brand} does not validate {container}.");
    var properties = await file.Properties.GetVideoPropertiesAsync();
    if (properties.Width != width || properties.Height != height || properties.Duration.TotalSeconds < 1.5)
        throw new InvalidDataException("Video fixture dimensions/duration differ.");
    fixtures.Add(new(format, extension, false, "created", file.Path, width, height, Hash(file.Path), new FileInfo(file.Path).Length,
        encoder, "Windows video metadata; actual MediaPlayer decoding is separately required", evidence,
        Container: container, Brand: brand, DurationSeconds: properties.Duration.TotalSeconds));
    Console.WriteLine($"CREATED: {format}, actual {container}/{brand}: {file.Path}");
}

string ExistingFixture(string extension)
{
    var directory = Path.Combine(root, "artifacts", "format-fixtures-030");
    var manifest = Path.Combine(directory, "manifest.json");
    using var parsed = JsonDocument.Parse(File.ReadAllText(manifest));
    var fixture = parsed.RootElement.GetProperty("fixtures").EnumerateArray().First(f => f.GetProperty("status").GetString() == "created" && f.GetProperty("extension").GetString() == extension);
    var path = Path.GetFullPath(fixture.GetProperty("path").GetString()!);
    if (!path.StartsWith(root + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) ||
        !Hash(path).Equals(fixture.GetProperty("sha256").GetString(), StringComparison.OrdinalIgnoreCase))
        throw new InvalidDataException("Existing workspace fixture digest/path differs.");
    return path;
}

static Pixel Color(int x, int y) => new((byte)(35 + x / 40 * 20), (byte)(10 + y / 30 * 30), (byte)(13 + x / 40 * 25), 255);
static byte Gray(int x, int y) => (byte)(35 + x / 40 * 20 + y / 30 * 10);
static bool Black(int x, int y) => (x / 20 + y / 20) % 2 != 0;
static Pixel Premultiply(Pixel pixel, byte a) => new((byte)((pixel.B * a + 127) / 255), (byte)((pixel.G * a + 127) / 255), (byte)((pixel.R * a + 127) / 255), a);
static string Hash(string path) { using var input = File.OpenRead(path); return Convert.ToHexString(SHA256.HashData(input)); }
readonly record struct Pixel(byte B, byte G, byte R, byte A);
sealed record Fixture(string Format, string Extension, bool Required, string Status, string? Path,
    uint? Width = null, uint? Height = null, string? Sha256 = null, long? Bytes = null,
    string? Encoder = null, string? Decoder = null, string? Evidence = null, string? Reason = null,
    string? Container = null, string? Brand = null, double? DurationSeconds = null, long? Milliseconds = null);
