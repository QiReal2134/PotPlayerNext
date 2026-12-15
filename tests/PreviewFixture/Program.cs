using System.Diagnostics;
using System.Security.Cryptography;
using System.Text.Json;
using Windows.Graphics.Imaging;
using Windows.Storage;

// One bounded raster fixture, generated without WinUI, external assets, or codec installation.
const uint width = 6000, height = 4000;
const int rawBytes = checked((int)(width * height * 4));
if (args.Length != 1) throw new ArgumentException("Usage: PreviewFixture <workspace artifacts/preview-lifetime/run/fixture directory>");
var workspace = Path.GetFullPath(Environment.CurrentDirectory);
var allowed = Path.Combine(workspace, "artifacts", "preview-lifetime") + Path.DirectorySeparatorChar;
var output = Path.GetFullPath(args[0]);
if (!output.StartsWith(allowed, StringComparison.OrdinalIgnoreCase))
    throw new ArgumentException("Fixture output must be inside this workspace's artifacts/preview-lifetime directory.");
for (var ancestor = new DirectoryInfo(output); ancestor is not null && !ancestor.FullName.Equals(workspace, StringComparison.OrdinalIgnoreCase); ancestor = ancestor.Parent)
    if (ancestor.Exists && (ancestor.Attributes & System.IO.FileAttributes.ReparsePoint) != 0)
        throw new ArgumentException("Reparse-point fixture directories are not supported.");
Directory.CreateDirectory(output);
var manifestPath = Path.Combine(output, "manifest.json");
if (File.Exists(manifestPath)) throw new IOException("An existing fixture manifest must not be overwritten.");
var watch = Stopwatch.StartNew();
var folder = await StorageFolder.GetFolderFromPathAsync(output);
var file = await folder.CreateFileAsync("large-pattern.png", CreationCollisionOption.FailIfExists);
var pixels = new byte[rawBytes];
for (var y = 0; y < height; ++y)
for (var x = 0; x < width; ++x)
{
    var offset = checked((int)((y * width + x) * 4));
    var panel = ((x / 256) + (y / 256)) % 2 == 0;
    pixels[offset] = (byte)(32 + x * 192 / width);
    pixels[offset + 1] = (byte)(32 + y * 192 / height);
    pixels[offset + 2] = panel ? (byte)224 : (byte)48;
    pixels[offset + 3] = 255;
}
using (var stream = await file.OpenAsync(FileAccessMode.ReadWrite))
{
    var encoder = await BitmapEncoder.CreateAsync(BitmapEncoder.PngEncoderId, stream);
    encoder.IsThumbnailGenerated = false;
    encoder.SetPixelData(BitmapPixelFormat.Bgra8, BitmapAlphaMode.Ignore, width, height, 96, 96, pixels);
    using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(45));
    await encoder.FlushAsync().AsTask(deadline.Token);
}
using (var stream = File.OpenRead(file.Path))
{
    var header = new byte[8];
    stream.ReadExactly(header);
    if (!header.AsSpan().SequenceEqual(new byte[] { 137, 80, 78, 71, 13, 10, 26, 10 }))
        throw new InvalidDataException("Fixture does not have a PNG signature.");
}
using (var input = await file.OpenReadAsync())
{
    var decoder = await BitmapDecoder.CreateAsync(input);
    if (decoder.PixelWidth != width || decoder.PixelHeight != height)
        throw new InvalidDataException("Fixture encoder dimensions are invalid.");
}
string digest;
using (var input = File.OpenRead(file.Path)) digest = Convert.ToHexString(SHA256.HashData(input));
var manifest = new
{
    schemaVersion = 1,
    passed = true,
    timestampUtc = DateTimeOffset.UtcNow,
    path = file.Path,
    format = "PNG",
    width,
    height,
    rawBgraBytes = rawBytes,
    encodedBytes = new FileInfo(file.Path).Length,
    sha256 = digest,
    encoderId = BitmapEncoder.PngEncoderId,
    milliseconds = watch.ElapsedMilliseconds,
    scope = "One 6000x4000 BGRA pixel array (96,000,000 bytes); OS PNG encoder; PNG header/dimensions verified. Actual bounded preview decoding is tested separately.",
    forcedGc = false
};
await File.WriteAllTextAsync(manifestPath, JsonSerializer.Serialize(manifest, new JsonSerializerOptions { WriteIndented = true }));
Console.WriteLine($"PASS: {width}x{height} PNG fixture. Manifest: {manifestPath}");
return 0;
