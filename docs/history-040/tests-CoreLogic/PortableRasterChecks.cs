using System.Buffers.Binary;
using System.Text;
using PotPlayerNext.Services;

public static class PortableRasterChecks
{
    public static int Run()
    {
        var count = 0;
        Check("Portable raster extensions are explicit and case-insensitive", () =>
        {
            foreach (var extension in new[] { ".TGA", ".QOI", ".pcx", ".pbm", ".pgm", ".ppm", ".pnm", ".PAM" })
                Require(PortableRasterDecoder.IsSupportedExtension(extension));
            Require(!PortableRasterDecoder.IsSupportedExtension(".jpg"));
            Require(!PortableRasterDecoder.IsSupportedExtension(".mpo"));
            Throws<NotSupportedException>(() => Decode([], ".jpg"));
            Throws<ArgumentOutOfRangeException>(() => Decode([], edge: 0));
        });
        Check("TGA true color honors all four origin combinations and image ID", () =>
        {
            byte[] logical = [0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255];
            foreach (var descriptor in new byte[] { 0, 0x10, 0x20, 0x30 })
            {
                var physical = new byte[12];
                for (var y = 0; y < 2; y++)
                for (var x = 0; x < 2; x++)
                {
                    var logicalX = (descriptor & 0x10) == 0 ? x : 1 - x;
                    var logicalY = (descriptor & 0x20) != 0 ? y : 1 - y;
                    logical.AsSpan((logicalY * 2 + logicalX) * 3, 3).CopyTo(physical.AsSpan((y * 2 + x) * 3, 3));
                }
                var source = Tga(2, 2, 2, 24, descriptor, physical, [1, 2, 3]);
                var result = Decode(source);
                Require(result.Width == 2 && result.Height == 2 && result.Pixels.Length == 16);
                Require(result.Pixels.SequenceEqual(new byte[] { 0, 0, 255, 255, 0, 255, 0, 255, 255, 0, 0, 255, 255, 255, 255, 255 }));
            }
        });
        Check("TGA BGRA and grayscale alpha is premultiplied; absent alpha is opaque", () =>
        {
            Require(Decode(Tga(1, 1, 2, 32, 0x28, [100, 50, 200, 128])).Pixels.SequenceEqual(new byte[] { 50, 25, 100, 128 }));
            Require(Decode(Tga(1, 1, 2, 32, 0x20, [100, 50, 200, 0])).Pixels.SequenceEqual(new byte[] { 100, 50, 200, 255 }));
            Require(Decode(Tga(1, 1, 3, 8, 0x20, [75])).Pixels.SequenceEqual(new byte[] { 75, 75, 75, 255 }));
            Require(Decode(Tga(1, 1, 3, 16, 0x28, [200, 128])).Pixels.SequenceEqual(new byte[] { 100, 100, 100, 128 }));
        });
        Check("TGA raw and repeated RLE packets decode across row boundaries", () =>
        {
            var result = Decode(Tga(2, 2, 10, 24, 0x20, [0x82, 10, 20, 30, 0, 40, 50, 60]));
            Require(result.Pixels.SequenceEqual(new byte[] { 10, 20, 30, 255, 10, 20, 30, 255, 10, 20, 30, 255, 40, 50, 60, 255 }));
            Require(Decode(Tga(2, 1, 11, 8, 0x20, [1, 10, 20])).Pixels.SequenceEqual(new byte[] { 10, 10, 10, 255, 20, 20, 20, 255 }));
            Require(Decode(Tga(2, 1, 11, 16, 0x28, [0x81, 200, 128])).Pixels.SequenceEqual(new byte[] { 100, 100, 100, 128, 100, 100, 100, 128 }));
        });
        Check("TGA rejects unsafe dimensions, color maps, unsupported depths and interleaving", () =>
        {
            Throws<InvalidDataException>(() => Decode(Tga(0, 1, 2, 24, 0x20, [])));
            Throws<InvalidDataException>(() => Decode(Tga(65_535, 65_535, 2, 24, 0x20, [])));
            var mapped = Tga(1, 1, 2, 24, 0x20, [0, 0, 0]); mapped[1] = 1;
            Throws<NotSupportedException>(() => Decode(mapped));
            foreach (var type in new byte[] { 0, 1, 9 }) Throws<NotSupportedException>(() => Decode(Tga(1, 1, type, 24, 0x20, [])));
            Throws<NotSupportedException>(() => Decode(Tga(1, 1, 2, 16, 0x20, [])));
            Throws<NotSupportedException>(() => Decode(Tga(1, 1, 2, 24, 0x28, [])));
            Throws<NotSupportedException>(() => Decode(Tga(1, 1, 2, 32, 0x24, [])));
            Throws<NotSupportedException>(() => Decode(Tga(1, 1, 3, 8, 0x60, [])));
        });
        Check("TGA truncated pixels and RLE packet overflow fail before completion", () =>
        {
            foreach (var source in new[] { new byte[17], Tga(2, 1, 2, 24, 0x20, [1, 2, 3]),
                Tga(2, 1, 10, 24, 0x20, [0x81, 1, 2]), Tga(2, 1, 10, 24, 0x20, [1, 1, 2, 3]),
                Tga(2, 1, 10, 24, 0x20, [0x82, 1, 2, 3]) })
                Throws<InvalidDataException>(() => Decode(source));
        });
        Check("Netpbm P1/P2/P3 plain samples support comments and legal whitespace", () =>
        {
            Require(Decode(Ascii("P1\n# comment\r\n2\t2\n0 1\n10\n"), ".pbm").Pixels.SequenceEqual(new byte[] { 255, 255, 255, 255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255, 255 }));
            Require(Decode(Ascii("P2\v2\f1\n100\n0 #middle\n50"), ".pgm").Pixels.SequenceEqual(new byte[] { 0, 0, 0, 255, 128, 128, 128, 255 }));
            Require(Decode(Ascii("P3\n1 1\n15\n15 0 7"), ".ppm").Pixels.SequenceEqual(new byte[] { 119, 0, 255, 255 }));
        });
        Check("Raw PBM uses MSB-first bits with per-row padding", () =>
        {
            var result = Decode(Join(Ascii("P4\n9 2\n"), [0x80, 0x80, 0x7f, 0x00]), ".pbm");
            Require(result.Width == 9 && result.Height == 2);
            Require(result.Pixels[0] == 0 && result.Pixels[4] == 255 && result.Pixels[8 * 4] == 0);
            Require(result.Pixels[9 * 4] == 255 && result.Pixels[10 * 4] == 0 && result.Pixels[17 * 4] == 255);
        });
        Check("Binary PGM/PPM retain first whitespace/hash pixels and exact delimiter", () =>
        {
            foreach (var first in new byte[] { 10, 13, 32, 35 })
            {
                Require(Decode(Join(Ascii("P5\n1 1\n255\n"), [first]), ".pgm").Pixels[0] == first);
                Require(Decode(Join(Ascii("P6\n1 1\n255\n"), [first, 20, 30]), ".ppm").Pixels.SequenceEqual(new byte[] { 30, 20, first, 255 }));
            }
            Require(Decode(Join(Ascii("P5\n1 1\n255\r"), [10]), ".pgm").Pixels[0] == 10);
            Require(Decode(Join(Ascii("P5\n1 1\n255#last header comment\n"), [35]), ".pgm").Pixels[0] == 35);
        });
        Check("16-bit Netpbm samples are big-endian and rescaled to BGRA8", () =>
        {
            Require(Decode(Join(Ascii("P5\n3 1\n65535\n"), [0, 0, 0x80, 0, 0xff, 0xff]), ".pgm").Pixels.SequenceEqual(new byte[] { 0, 0, 0, 255, 128, 128, 128, 255, 255, 255, 255, 255 }));
            Require(Decode(Join(Ascii("P6\n1 1\n1023\n"), [3, 255, 2, 0, 0, 0]), ".pnm").Pixels.SequenceEqual(new byte[] { 0, 128, 255, 255 }));
        });
        Check("Netpbm rejects bad magic, dimensions, tokens, sample values and truncation", () =>
        {
            foreach (var text in new[] { "P5\n0 1\n255\n", "P5\n65536 1\n255\n", "P5\n65535 65535\n255\n",
                "P2\n1 1\n0\n0", "P2\n1 1\n65536\n0", "P2\n1x 1\n255\n0", "P2\n-1 1\n255\n0",
                "P2\n1 1\n255\n256", "P1\n1 1\n2", "P6\n1 1\n255\n", "P2\n1 1\n255\n",
                "P51 1 255\n", "P2\n000000000001 1\n255\n0" })
                Throws<InvalidDataException>(() => Decode(Ascii(text), ".pnm"));
            Throws<InvalidDataException>(() => Decode(Ascii("P7\n"), ".pnm"));
            Throws<InvalidDataException>(() => Decode(Join(Ascii("P5\n1 1\n10\n"), [11]), ".pnm"));
            Throws<InvalidDataException>(() => Decode(Join(Ascii("P5\n1 1\n256\n"), [1]), ".pnm"));
            Throws<InvalidDataException>(() => Decode(Ascii("P2\n#" + new string('x', 65_536)), ".pnm"));
        });
        Check("Nearest sampling is orientation-independent and never upscales", () =>
        {
            for (var descriptor = 0; descriptor < 4; descriptor++)
            {
                var flags = (byte)(((descriptor & 1) != 0 ? 0x10 : 0) | ((descriptor & 2) != 0 ? 0x20 : 0));
                var source = new byte[8 * 4 * 3];
                for (var y = 0; y < 4; y++)
                for (var x = 0; x < 8; x++)
                    source[(y * 8 + x) * 3] = (byte)(((flags & 0x10) == 0 ? x : 7 - x) + ((flags & 0x20) != 0 ? y : 3 - y) * 10);
                var result = Decode(Tga(8, 4, 2, 24, flags, source), edge: 4);
                Require(result.DecodedWidth == 4 && result.DecodedHeight == 2 && result.Width == 8 && result.Height == 4);
                Require(result.Pixels.Where((_, index) => index % 4 == 0).SequenceEqual(new byte[] { 0, 2, 4, 6, 20, 22, 24, 26 }));
            }
            Require(Decode(Tga(1, 1, 3, 8, 0x20, [0]), edge: 192).Pixels.Length == 4);
            var clamped = Decode(Join(Ascii("P5\n3000 1\n255\n"), new byte[3000]), ".pgm", uint.MaxValue);
            Require(clamped.DecodedWidth == 2560 && clamped.DecodedHeight == 1);
        });
        Check("Portable decoding allocates output-sized storage rather than full source pixels", () =>
        {
            // 16.8MP source generated while reading; no source-sized fixture byte[] masks allocation.
            using var source = new GeneratedStream(Ascii("P6\n4096 4096\n255\n"), 4096L * 4096 * 3, 255);
            var before = GC.GetAllocatedBytesForCurrentThread();
            var result = PortableRasterDecoder.Decode(source, ".ppm", 192);
            var allocated = GC.GetAllocatedBytesForCurrentThread() - before;
            Require(result.Pixels.Length == 192 * 192 * 4 && allocated < result.Pixels.Length + 64 * 1024);
            Require(result.Pixels.All(value => value == 255));
            Console.WriteLine($"INFO: 4096x4096 P6 streamed source, output={result.Pixels.Length} bytes, decoder allocations={allocated} bytes.");
        });
        Check("Portable readers work without seeking and with one-byte stream reads", () =>
        {
            using var input = new GeneratedStream(Ascii("P5\n2 1\n255\n"), 2, 35, chunkSize: 1);
            Require(PortableRasterDecoder.Decode(input, ".pgm", 192).Pixels.SequenceEqual(new byte[] { 35, 35, 35, 255, 35, 35, 35, 255 }));
        });
        Check("Cancellation interrupts both parsing and raster work without completing output", () =>
        {
            using var cancelled = new CancellationTokenSource(); cancelled.Cancel();
            Throws<OperationCanceledException>(() => PortableRasterDecoder.Decode(new MemoryStream([]), ".tga", 192, cancelled.Token));
            using var mid = new CancellationTokenSource();
            var reads = 0;
            using var source = new GeneratedStream(Ascii("P6\n4096 4096\n255\n"), 4096L * 4096 * 3, 255, onRead: () => { if (++reads == 2) mid.Cancel(); });
            Throws<OperationCanceledException>(() => PortableRasterDecoder.Decode(source, ".ppm", 192, mid.Token));
            using var parsing = new CancellationTokenSource();
            using var comment = new GeneratedStream(Ascii("P2\n#"), 70_000, (byte)'x', onRead: () => parsing.Cancel());
            Throws<OperationCanceledException>(() => PortableRasterDecoder.Decode(comment, ".pnm", 192, parsing.Token));
        });
        Check("QOI decodes index, diff, luma, run, RGB and RGBA chunks", () =>
        {
            byte[] body = [0xfe, 10, 20, 30, 0x40, 0xa3, 0x0f, 0x31, 0xff, 200, 100, 50, 128, 0xc2];
            var result = Decode(Join(Qoi(8, 1, 4, 0, body), QoiEnd()), ".qoi");
            Require(result.Width == 8 && result.Height == 1);
            Require(result.Pixels.SequenceEqual(new byte[] {
                30, 20, 10, 255, 28, 18, 8, 255, 38, 21, 3, 255, 38, 21, 3, 255,
                25, 50, 100, 128, 25, 50, 100, 128, 25, 50, 100, 128, 25, 50, 100, 128 }));
            Require(Decode(Join(Qoi(2, 1, 3, 1, [0xfe, 0, 0, 0, 0x40]), QoiEnd()), ".qoi").Pixels.SequenceEqual(
                new byte[] { 0, 0, 0, 255, 254, 254, 254, 255 }));
        });
        Check("QOI rejects bad magic, channels, colorspace, dimensions, runs and end markers", () =>
        {
            var magic = Qoi(1, 1, 4, 0, QoiEnd()); magic[0] = 0x78;
            Throws<NotSupportedException>(() => Decode(magic, ".qoi"));
            Throws<NotSupportedException>(() => Decode(Join(Qoi(1, 1, 2, 0, [0xfe, 1, 2, 3]), QoiEnd()), ".qoi"));
            Throws<NotSupportedException>(() => Decode(Join(Qoi(1, 1, 5, 0, [0xfe, 1, 2, 3]), QoiEnd()), ".qoi"));
            Throws<NotSupportedException>(() => Decode(Join(Qoi(1, 1, 4, 2, [0xfe, 1, 2, 3]), QoiEnd()), ".qoi"));
            var wide = Qoi(1, 1, 4, 0, QoiEnd()); BinaryPrimitives.WriteUInt32BigEndian(wide.AsSpan(4), 65_536);
            Throws<InvalidDataException>(() => Decode(wide, ".qoi"));
            var dense = Qoi(1, 1, 4, 0, QoiEnd()); BinaryPrimitives.WriteUInt32BigEndian(dense.AsSpan(4), 65_535); BinaryPrimitives.WriteUInt32BigEndian(dense.AsSpan(8), 65_535);
            Throws<InvalidDataException>(() => Decode(dense, ".qoi"));
            Throws<InvalidDataException>(() => Decode(Qoi(2, 1, 4, 0, [0xfe, 1, 2]), ".qoi"));
            Throws<InvalidDataException>(() => Decode(Qoi(1, 1, 4, 0, [0xfe, 1, 2, 3]), ".qoi"));
            var marker = Qoi(1, 1, 4, 0, [0xfe, 1, 2, 3, 0, 0, 0, 0, 0, 0, 0, 2]);
            Throws<InvalidDataException>(() => Decode(marker, ".qoi"));
            Throws<InvalidDataException>(() => Decode(Qoi(2, 1, 4, 0, [0xc2]), ".qoi"));
        });
        Check("PCX decodes true-color, grayscale and RGBA planes with raw and RLE rows", () =>
        {
            Require(Decode(Pcx(2, 1, 1, 3, 2, [10, 20, 40, 50, 30, 60]), ".pcx").Pixels.SequenceEqual(new byte[] { 30, 40, 10, 255, 60, 50, 20, 255 }));
            Require(Decode(Pcx(2, 1, 1, 3, 2, [0xc2, 200, 100, 0xc1, 150, 75, 90]), ".pcx").Pixels.SequenceEqual(new byte[] { 75, 100, 200, 255, 90, 150, 200, 255 }));
            Require(Decode(Pcx(2, 1, 1, 1, 2, [0xc1, 225, 100]), ".pcx").Pixels.SequenceEqual(new byte[] { 225, 225, 225, 255, 100, 100, 100, 255 }));
            Require(Decode(Pcx(1, 1, 1, 4, 1, [100, 50, 0xc1, 200, 128]), ".pcx").Pixels.SequenceEqual(new byte[] { 100, 25, 50, 128 }));
            Require(Decode(Pcx(2, 1, 0, 3, 2, [10, 20, 40, 50, 30, 60]), ".pcx").Pixels.SequenceEqual(new byte[] { 30, 40, 10, 255, 60, 50, 20, 255 }));
            Require(Decode(Pcx(2, 1, 1, 3, 3, [10, 20, 99, 40, 50, 99, 30, 60, 99]), ".pcx").Pixels.SequenceEqual(new byte[] { 30, 40, 10, 255, 60, 50, 20, 255 }));
        });
        Check("PCX rejects indexed palettes, EGA modes and corrupt headers or rasters", () =>
        {
            Throws<NotSupportedException>(() => Decode(Pcx(1, 1, 1, 1, 1, [100, 0x0c]), ".pcx"));
            Throws<NotSupportedException>(() => Decode(Pcx(1, 1, 1, 1, 1, [100], bits: 4), ".pcx"));
            var magic = Pcx(1, 1, 1, 1, 1, [100]); magic[0] = 0x0b;
            Throws<NotSupportedException>(() => Decode(magic, ".pcx"));
            Throws<NotSupportedException>(() => Decode(Pcx(1, 1, 2, 1, 1, [100]), ".pcx"));
            Throws<NotSupportedException>(() => Decode(Pcx(1, 1, 1, 2, 1, [100, 100]), ".pcx"));
            var negative = Pcx(1, 1, 1, 3, 1, []); BinaryPrimitives.WriteUInt16LittleEndian(negative.AsSpan(4), 10);
            Throws<InvalidDataException>(() => Decode(negative, ".pcx"));
            Throws<InvalidDataException>(() => Decode(Pcx(2, 1, 1, 3, 1, [10, 20, 40, 50, 30, 60]), ".pcx"));
            Throws<InvalidDataException>(() => Decode(Pcx(2, 1, 1, 3, 2, [10, 20, 40, 50, 30]), ".pcx"));
            Throws<InvalidDataException>(() => Decode(Pcx(2, 1, 1, 1, 2, [0xc3, 200]), ".pcx"));
        });
        Check("PAM P7 parses keyword headers and decodes every tuple depth", () =>
        {
            Require(Decode(Pam("P7\nWIDTH 2\nHEIGHT 1\nDEPTH 3\nMAXVAL 255\nENDHDR\n", [1, 2, 3, 4, 5, 6]), ".pam").Pixels.SequenceEqual(new byte[] { 3, 2, 1, 255, 6, 5, 4, 255 }));
            Require(Decode(Pam("P7\n# comment\nWIDTH 1\nHEIGHT 1\nDEPTH 4\nMAXVAL 65535\nTUPLTYPE RGB_ALPHA\nENDHDR\n", [0x64, 0x64, 0x32, 0x32, 0xc8, 0xc8, 0x80, 0x80]), ".pam").Pixels.SequenceEqual(new byte[] { 100, 25, 50, 128 }));
            Require(Decode(Pam("P7\r\nWIDTH 3\r\nHEIGHT 1\r\nDEPTH 1\r\nMAXVAL 65535\r\nENDHDR\r\n", [0, 0, 0x80, 0, 0xff, 0xff]), ".pam").Pixels.SequenceEqual(new byte[] { 0, 0, 0, 255, 128, 128, 128, 255, 255, 255, 255, 255 }));
            Require(Decode(Pam("P7\nWIDTH 2\nHEIGHT 1\nDEPTH 1\nMAXVAL 1\nTUPLTYPE BLACKANDWHITE\nENDHDR\n", [0, 1]), ".pam").Pixels.SequenceEqual(new byte[] { 0, 0, 0, 255, 255, 255, 255, 255 }));
            Require(Decode(Pam("P7\nWIDTH 1\nHEIGHT 1\nDEPTH 2\nMAXVAL 255\nTUPLTYPE GRAYSCALE_ALPHA\nENDHDR\n", [100, 128]), ".pam").Pixels.SequenceEqual(new byte[] { 50, 50, 50, 128 }));
            Require(Decode(Pam("P7\nWIDTH 1\nHEIGHT 1\nDEPTH 3\nMAXVAL 255\nTUPLTYPE MYSTERY\nENDHDR\n", [1, 2, 3]), ".pam").Pixels.SequenceEqual(new byte[] { 3, 2, 1, 255 }));
        });
        Check("PAM rejects missing fields, duplicates, CMYK, bad maxval and truncated rasters", () =>
        {
            foreach (var text in new[] { "P7\n", "P7\nWIDTH 1\nWIDTH 2\nHEIGHT 1\nDEPTH 1\nMAXVAL 255\nENDHDR\n",
                "P7\nWIDTH 1\nHEIGHT 1\nDEPTH 1\nMAXVAL 255\n", "P7\nWIDTH 1\nHEIGHT 1\nDEPTH 1\nMAXVAL 255\nENDHDRx",
                "P7\nWIDTHNESS 1\nHEIGHT 1\nDEPTH 1\nMAXVAL 255\nENDHDR\n", "P7\nWIDTH 1\nHEIGHT 1\nDEPTH 5\nMAXVAL 255\nENDHDR\n",
                "P7\nWIDTH 1\nHEIGHT 1\nDEPTH 1\nMAXVAL 0\nENDHDR\n", "P7\nWIDTH 1\nHEIGHT 1\nDEPTH 1\nMAXVAL 65536\nENDHDR\n",
                "P7\nWIDTH 1\nHEIGHT 1\nDEPTH 1\nMAXVAL 255\nTUPLTYPE BLACKANDWHITE\nENDHDR\n", "P7\nFOO 1\n",
                "P7\nTUPLTYPE " + new string('A', 65) + "\nENDHDR\n" })
                Throws<InvalidDataException>(() => Decode(Ascii(text), ".pam"));
            Throws<NotSupportedException>(() => Decode(Ascii("P7\nWIDTH 1\nHEIGHT 1\nDEPTH 4\nMAXVAL 255\nTUPLTYPE CMYK\nENDHDR\n"), ".pam"));
            Throws<InvalidDataException>(() => Decode(Pam("P7\nWIDTH 2\nHEIGHT 1\nDEPTH 3\nMAXVAL 255\nENDHDR\n", [1, 2, 3]), ".pam"));
        });
        Check("Icon 32-bit CUR entries decode bottom-up with alpha and hotspot fields", () =>
        {
            var xor = new byte[] { 10, 20, 30, 128, 40, 50, 60, 200, 1, 2, 3, 255, 4, 5, 6, 255 };
            var result = Decode(IconFile(2, 2, 2, IconDib(2, 2, 32, xor, new byte[8])), ".cur");
            Require(result.Width == 2 && result.Height == 2);
            Require(result.Pixels.SequenceEqual(new byte[] { 1, 2, 3, 255, 4, 5, 6, 255, 5, 10, 15, 128, 31, 39, 47, 200 }));
        });
        Check("Icon 32-bit zero-alpha pixels recover opacity from the AND mask", () =>
        {
            var xor = new byte[] { 10, 20, 30, 0, 40, 50, 60, 0, 1, 2, 3, 0, 4, 5, 6, 0 };
            var mask = new byte[] { 0, 0, 0, 0, 0x40, 0, 0, 0 };
            var result = Decode(IconFile(2, 2, 2, IconDib(2, 2, 32, xor, mask)), ".cur");
            Require(result.Pixels.SequenceEqual(new byte[] { 1, 2, 3, 255, 0, 0, 0, 0, 10, 20, 30, 255, 40, 50, 60, 255 }));
        });
        Check("Icon palette, 24-bit and sub-byte depths honor the AND mask", () =>
        {
            byte[] palette = [0, 0, 255, 0, 0, 255, 0, 0];
            var indexed = Decode(IconFile(2, 2, 2, IconDib(2, 2, 8, [0, 1, 0, 0, 1, 0, 0, 0], new byte[] { 0, 0, 0, 0, 0x40, 0, 0, 0 }, palette)), ".cur");
            Require(indexed.Pixels.SequenceEqual(new byte[] { 0, 255, 0, 255, 0, 0, 0, 0, 0, 0, 255, 255, 0, 255, 0, 255 }));
            var bgr = Decode(IconFile(2, 2, 1, IconDib(2, 1, 24, [0, 0, 255, 0, 255, 0, 0, 0], new byte[] { 0x40, 0, 0, 0 })), ".cur");
            Require(bgr.Pixels.SequenceEqual(new byte[] { 0, 0, 255, 255, 0, 0, 0, 0 }));
            var fourBit = Decode(IconFile(2, 2, 1, IconDib(2, 1, 4, [0x10, 0, 0, 0], new byte[4], palette)), ".cur");
            Require(fourBit.Pixels.SequenceEqual(new byte[] { 0, 255, 0, 255, 0, 0, 255, 255 }));
            var mono = Decode(IconFile(2, 2, 1, IconDib(2, 1, 1, [0x40, 0, 0, 0], new byte[4], palette)), ".cur");
            Require(mono.Pixels.SequenceEqual(new byte[] { 0, 0, 255, 255, 0, 255, 0, 255 }));
            var large = Decode(IconFile(2, 256, 256, IconDib(256, 256, 32, new byte[256 * 256 * 4], new byte[(256 + 31) / 32 * 4 * 256])), ".cur");
            Require(large.Width == 256 && large.Height == 256 && large.Pixels.Length == 256 * 256 * 4);
        });
        Check("Icon rejects PNG entries, types, dimensions, compression and truncation", () =>
        {
            Throws<NotSupportedException>(() => Decode(IconFile(2, 1, 1, [0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]), ".cur"));
            Throws<NotSupportedException>(() => Decode(IconFile(0, 1, 1, IconDib(1, 1, 32, new byte[4], new byte[4])), ".cur"));
            Throws<NotSupportedException>(() => Decode(IconFile(3, 1, 1, IconDib(1, 1, 32, new byte[4], new byte[4])), ".cur"));
            Throws<NotSupportedException>(() => Decode(IconFile(2, 1, 1, IconDib(1, 1, 32, new byte[4], new byte[4], compression: 1)), ".cur"));
            var reserved = IconFile(2, 1, 1, IconDib(1, 1, 32, new byte[4], new byte[4])); reserved[0] = 1;
            Throws<InvalidDataException>(() => Decode(reserved, ".cur"));
            var empty = IconFile(2, 1, 1, []); empty[4] = 0; empty[5] = 0;
            Throws<InvalidDataException>(() => Decode(empty, ".cur"));
            Throws<InvalidDataException>(() => Decode(IconFile(2, 2, 1, IconDib(3, 1, 32, new byte[12], new byte[4])), ".cur"));
            Throws<InvalidDataException>(() => Decode(IconFile(2, 1, 1, IconDib(1, 1, 32, new byte[4], new byte[4], heightField: 3)), ".cur"));
            Throws<InvalidDataException>(() => Decode(IconFile(2, 2, 1, IconDib(2, 1, 32, new byte[7], new byte[4])), ".cur"));
            Throws<InvalidDataException>(() => Decode(IconFile(2, 1, 1, IconDib(1, 1, 32, new byte[4], new byte[4]), offset: 10), ".cur"));
            var shifted = Decode(IconFile(2, 1, 1, IconDib(1, 1, 32, new byte[] { 9, 8, 7, 255 }, new byte[4]), offset: 26), ".cur");
            Require(shifted.Pixels.SequenceEqual(new byte[] { 9, 8, 7, 255 }));
            var paletteTooBig = IconDib(1, 1, 4, [0, 0, 0, 0], new byte[4], new byte[5 * 4 * 5]);
            Throws<InvalidDataException>(() => Decode(IconFile(2, 1, 1, paletteTooBig), ".cur"));
        });
        Check("ANI decodes the first embedded icon frame inside RIFF/ACON", () =>
        {
            var cursor = IconFile(2, 2, 2, IconDib(2, 2, 32, new byte[] { 10, 20, 30, 128, 40, 50, 60, 200, 1, 2, 3, 255, 4, 5, 6, 255 }, new byte[8]));
            var result = Decode(AniFile(cursor), ".ani");
            Require(result.Pixels.SequenceEqual(new byte[] { 1, 2, 3, 255, 4, 5, 6, 255, 5, 10, 15, 128, 31, 39, 47, 200 }));
            var magic = AniFile(cursor); magic[1] = 0x58;
            Throws<NotSupportedException>(() => Decode(magic, ".ani"));
            var form = AniFile(cursor); form[8] = 0x58;
            Throws<NotSupportedException>(() => Decode(form, ".ani"));
            Throws<InvalidDataException>(() => Decode(AniFile(cursor, withIcon: false), ".ani"));
        });
        return count;

        void Check(string name, Action action) { action(); count++; Console.WriteLine($"PASS: {name}"); }
    }

    private static PortableRaster Decode(byte[] source, string extension = ".tga", uint edge = 2560)
    { using var stream = new MemoryStream(source, false); return PortableRasterDecoder.Decode(stream, extension, edge); }
    private static byte[] Ascii(string value) => Encoding.ASCII.GetBytes(value);
    private static byte[] Join(byte[] prefix, byte[] suffix) { var result = new byte[prefix.Length + suffix.Length]; prefix.CopyTo(result, 0); suffix.CopyTo(result, prefix.Length); return result; }
    private static byte[] Tga(ushort width, ushort height, byte type, byte bits, byte descriptor, byte[] pixels, byte[]? id = null)
    {
        id ??= [];
        var header = new byte[18 + id.Length]; header[0] = checked((byte)id.Length); header[2] = type;
        BinaryPrimitives.WriteUInt16LittleEndian(header.AsSpan(12), width);
        BinaryPrimitives.WriteUInt16LittleEndian(header.AsSpan(14), height);
        header[16] = bits; header[17] = descriptor; id.CopyTo(header, 18);
        return Join(header, pixels);
    }
    private static byte[] Qoi(ushort width, ushort height, byte channels, byte colorspace, byte[] body)
    {
        var header = new byte[14];
        "qoif"u8.CopyTo(header);
        BinaryPrimitives.WriteUInt32BigEndian(header.AsSpan(4), width);
        BinaryPrimitives.WriteUInt32BigEndian(header.AsSpan(8), height);
        header[12] = channels; header[13] = colorspace;
        return Join(header, body);
    }
    private static byte[] QoiEnd() => [0, 0, 0, 0, 0, 0, 0, 1];
    private static byte[] Pcx(int width, int height, byte encoding, byte planes, int bytesPerLine, byte[] raster, byte bits = 8)
    {
        var header = new byte[128];
        header[0] = 10; header[1] = 5; header[2] = encoding; header[3] = bits;
        BinaryPrimitives.WriteUInt16LittleEndian(header.AsSpan(8), (ushort)(width - 1));
        BinaryPrimitives.WriteUInt16LittleEndian(header.AsSpan(10), (ushort)(height - 1));
        header[65] = planes;
        BinaryPrimitives.WriteUInt16LittleEndian(header.AsSpan(66), (ushort)bytesPerLine);
        return Join(header, raster);
    }
    private static byte[] Pam(string header, byte[] raster) => Join(Ascii(header), raster);
    private static byte[] IconDib(int width, int height, ushort bits, byte[] xor, byte[] and, byte[]? palette = null, uint compression = 0, int heightField = 0)
    {
        using var writer = new BinaryWriter(new MemoryStream(), Encoding.ASCII, true);
        writer.Write(40); writer.Write(width); writer.Write(heightField != 0 ? heightField : height * 2);
        writer.Write((short)1); writer.Write(bits); writer.Write(compression);
        writer.Write(0); writer.Write(0); writer.Write(0);
        writer.Write(palette is null ? 0 : palette.Length / 4); writer.Write(0);
        if (palette is not null) writer.Write(palette);
        writer.Write(xor); writer.Write(and);
        return ((MemoryStream)writer.BaseStream).ToArray();
    }
    private static byte[] IconFile(byte type, int width, int height, byte[] entryData, uint offset = 22, ushort count = 1)
    {
        using var writer = new BinaryWriter(new MemoryStream(), Encoding.ASCII, true);
        writer.Write((short)0); writer.Write((short)type); writer.Write((short)count);
        writer.Write((byte)(width == 256 ? 0 : width)); writer.Write((byte)(height == 256 ? 0 : height));
        writer.Write((byte)0); writer.Write((byte)0);
        writer.Write((short)0); writer.Write((short)0);
        writer.Write(entryData.Length); writer.Write(offset);
        for (var position = 22; position < offset; position++) writer.Write((byte)0);
        writer.Write(entryData);
        return ((MemoryStream)writer.BaseStream).ToArray();
    }
    private static byte[] AniFile(byte[] cursor, bool withIcon = true)
    {
        using var writer = new BinaryWriter(new MemoryStream(), Encoding.ASCII, true);
        writer.Write("RIFF"u8);
        writer.Write(4 + 44 + 16 + cursor.Length + (cursor.Length & 1));
        writer.Write("ACON"u8);
        writer.Write("anih"u8); writer.Write(36); writer.Write(new byte[36]);
        writer.Write("fram"u8); writer.Write(withIcon ? 8 + cursor.Length + (cursor.Length & 1) : 0);
        if (withIcon)
        {
            writer.Write("icon"u8); writer.Write(cursor.Length);
            writer.Write(cursor);
            if ((cursor.Length & 1) == 1) writer.Write((byte)0);
        }
        return ((MemoryStream)writer.BaseStream).ToArray();
    }
    private static void Require(bool value) { if (!value) throw new InvalidOperationException("Portable raster assertion failed."); }
    private static void Throws<T>(Action action) where T : Exception
    { try { action(); } catch (T) { return; } throw new InvalidOperationException($"Expected {typeof(T).Name}."); }

    private sealed class GeneratedStream(byte[] prefix, long rasterLength, byte fill, int chunkSize = 16 * 1024, Action? onRead = null) : Stream
    {
        private long position;
        public override bool CanRead => true;
        public override bool CanSeek => false;
        public override bool CanWrite => false;
        public override long Length => throw new NotSupportedException();
        public override long Position { get => position; set => throw new NotSupportedException(); }
        public override int Read(byte[] buffer, int offset, int count)
        {
            onRead?.Invoke();
            var read = (int)Math.Min(Math.Min(count, chunkSize), prefix.Length + rasterLength - position);
            for (var index = 0; index < read; index++, position++) buffer[offset + index] = position < prefix.Length ? prefix[(int)position] : fill;
            return read;
        }
        public override void Flush() { }
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
        public override void SetLength(long value) => throw new NotSupportedException();
        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
    }
}
