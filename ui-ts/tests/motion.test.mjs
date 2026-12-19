import { test } from "node:test";
import assert from "node:assert/strict";
import { embeddedClip, indexCompanions, validCompanion } from "../src/motion.ts";

function source(bytes, reads = []) {
  return {
    size: bytes.length,
    async read(offset, length) {
      assert.ok(offset >= 0 && offset + length <= bytes.length);
      assert.ok(length > 0 && length <= 1 << 20);
      reads.push([offset, length]);
      return bytes.subarray(offset, offset + length);
    },
  };
}

function box(type, data, wide = false) {
  const header = Buffer.alloc(wide ? 16 : 8);
  header.writeUInt32BE(wide ? 1 : header.length + data.length);
  header.write(type, 4);
  if (wide) header.writeBigUInt64BE(BigInt(data.length + header.length), 8);
  return Buffer.concat([header, data]);
}

function movie({ duration = 3000, handler = "vide", wide = false, brand = "qt  ", bytes = 60 } = {}) {
  const header = Buffer.alloc(wide ? 32 : 20);
  header[0] = Number(wide);
  header.writeUInt32BE(1000, wide ? 20 : 12);
  if (wide) header.writeBigUInt64BE(BigInt(duration), 24);
  else header.writeUInt32BE(duration, 16);
  const track = box("trak", box("mdia", box("hdlr", Buffer.concat([Buffer.alloc(8), Buffer.from(handler)]))));
  return Buffer.concat([
    box("ftyp", Buffer.from(brand + "0000")),
    box("mdat", Buffer.alloc(bytes), wide),
    box("moov", Buffer.concat([box("mvhd", header), track])),
  ]);
}

const jpeg = text => Buffer.concat([Buffer.from([255,216]), Buffer.from(text), Buffer.from([255,217])]);
const video = movie();
const range = offset => ({ offset, length: video.length });

test("XMP legacy attribute, element and modern Container item bypass unknown padding", async () => {
  for (const xml of [
    '<x GCamera:MicroVideoOffset="' + video.length + '"/>',
    '<Camera:MicroVideoOffset>' + video.length + '</Camera:MicroVideoOffset>',
    "<Item a:Length='0' a:Semantic='Primary'/><Item a:Length='" + video.length + "' a:Semantic='MotionPhoto'/>",
    '<Container:Item Item:Semantic="MotionPhoto" Item:Length="' + video.length + '"/>',
  ]) {
    const head = Buffer.concat([jpeg(xml), Buffer.alloc(160, 2)]);
    assert.deepEqual(await embeddedClip(source(Buffer.concat([head, video]))), range(head.length));
  }
});

test("SEF trailer excluded, plain/boundary JPEG concatenation and aligned MP4", async () => {
  for (const marker of ["MotionPhoto_Data", "", "\0\0\0\0"]) {
    const cover = jpeg(".".repeat((256 << 10) - 10));
    const head = Buffer.concat([cover, Buffer.from(marker)]);
    const bytes = Buffer.concat([head, video, Buffer.from("SEFH000000SEFT")]);
    assert.deepEqual(await embeddedClip(source(bytes)), range(head.length));
  }
});

test("HEIF/AVIF top-level mpvd supports 64-bit sizes and skips large mdat by seeking", async () => {
  for (const brand of ["heic", "avif", "mif1"]) {
    const cover = Buffer.concat([box("ftyp", Buffer.from(brand + "0000")), box("mdat", Buffer.alloc(4 << 20))]);
    const reads = [];
    const bytes = Buffer.concat([cover, box("mpvd", video, true)]);
    assert.deepEqual(await embeddedClip(source(bytes, reads)), range(cover.length + 16));
    assert.ok(reads.reduce((sum, [, n]) => sum + n, 0) < 16384);
  }
});

test("static JPEG takes two small reads and arbitrary ftyp strings do not qualify", async () => {
  const reads = [];
  assert.equal(await embeddedClip(source(jpeg(".".repeat(1000000)), reads)), null);
  assert.equal(reads.reduce((sum, [, n]) => sum + n, 0), 14);
  const head = jpeg('<x Camera:MicroVideoOffset="4294967295"/>');
  for (const bad of [video.subarray(0, -1), Buffer.from("xxxxftypmp42".repeat(20)),
    movie({handler: "soun"}), movie({brand: "heic"}), movie({bytes: 0})]) {
    assert.equal(await embeddedClip(source(Buffer.concat([head, bad]))), null);
  }
});

test("reject out-of-bounds boxes, audio-only files, missing duration and long sidecars", async () => {
  assert.ok(await validCompanion(source(movie({ wide: true, duration: 10000 }))));
  for (const opts of [{ duration: 0 }, {duration: 10001}, {handler: "soun"}, {wide: true, duration: 50000}]) {
    assert.equal(await validCompanion(source(movie(opts))), false);
  }
  const corrupt = movie({wide: true});
  corrupt.writeBigUInt64BE(0xffffffffffffffffn, 24);
  assert.equal(await validCompanion(source(corrupt)), false);
  assert.equal(await validCompanion({size: (128 << 20) + 1, read() { assert.fail("too large"); }}), false);
});

test("pairing is case-insensitive, directory-local, MOV-first and preserves standalone videos", () => {
  const items = ["a/IMG.HEIC","a/img.MP4","b/img.mov","A/Img.MOV","c/IMG.jpg"].map(path => ({
    path, name: path.split("/").at(-1), kind: /\.(mov|mp4)$/i.test(path) ? "video" : "image",
  }));
  indexCompanions(items);
  assert.deepEqual(items[0].companions, [items[3], items[1]]);
  assert.deepEqual(items[4].companions, []);
  assert.equal(items.length, 5);
  indexCompanions([...items, {...items[3]}]);
  assert.deepEqual(items[0].companions, [items[1]]);
});
