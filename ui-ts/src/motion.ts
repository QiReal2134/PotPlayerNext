import type { MediaItem } from "./types";

export interface Source {
  size: number;
  read(offset: number, length: number): Promise<Uint8Array>;
}
export interface Clip { offset: number; length: number }
export type Motion = { clip: Clip } | { companion: MediaItem };
export const motionPhoto = /\.(?:jpe?g|jpe|jfif|heic|heif|avif)$/i;
const maxClip = 128 << 20;
const maxCover = 32 << 20;
const ascii = new TextDecoder("latin1");
const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const typeAt = (b: Uint8Array, n: number) => ascii.decode(b.subarray(n, n + 4));
const stem = (path: string) => path.slice(0, path.lastIndexOf(".")).toLowerCase();
const noCompanions: readonly MediaItem[] = Object.freeze([]);

// Use the full relative/absolute path. Ambiguous browser selections must not
// silently pair photos with an arbitrary video. Keep the original video entry.
export function indexCompanions(items: MediaItem[]): void {
  const videos = new Map<string, MediaItem | null>();
  for (const item of items) {
    if (item.kind !== "video" || !/\.(mov|mp4)$/i.test(item.path)) continue;
    const key = item.path.toLowerCase();
    videos.set(key, videos.has(key) ? null : item);
  }
  for (const item of items) {
    if (item.kind !== "image" || !motionPhoto.test(item.name)) continue;
    if (!videos.size) {
      item.companions = noCompanions;
      continue;
    }
    const base = stem(item.path);
    const mov = videos.get(base + ".mov");
    const mp4 = videos.get(base + ".mp4");
    item.companions = mov ? (mp4 ? [mov, mp4] : [mov]) : mp4 ? [mp4] : noCompanions;
  }
}

interface Box { type: string; data: number; end: number }

// Read small metadata windows and seek over pixel/media payloads, including
// extended-size boxes. Bound the number of seeks even for hostile box tables.
class Boxes {
  source: Source;
  private cache: Uint8Array = new Uint8Array();
  private start = 0;
  private budget = 256;
  constructor(source: Source) { this.source = source; }

  async bytes(pos: number, count: number): Promise<Uint8Array> {
    if (pos < this.start || pos + count > this.start + this.cache.length) {
      this.start = pos;
      this.cache = await this.source.read(pos, Math.min(this.source.size - pos, 4096));
    }
    return this.cache.subarray(pos - this.start, pos - this.start + count);
  }

  async *within(pos: number, end: number): AsyncGenerator<Box> {
    while (pos + 8 <= end && --this.budget >= 0) {
      const header = await this.bytes(pos, 16);
      const n = view(header).getUint32(0);
      const data = pos + (n === 1 ? 16 : 8);
      if (data > end) return;
      const size = n === 1 ? Number(view(header).getBigUint64(8)) : n || end - pos;
      if (!Number.isSafeInteger(size) || size < data - pos || size > end - pos) return;
      pos += size;
      yield { type: typeAt(header, 4), data, end: pos };
    }
  }

  async videoTrack(track: Box): Promise<boolean> {
    for await (const media of this.within(track.data, track.end)) {
      if (media.type !== "mdia") continue;
      for await (const child of this.within(media.data, media.end)) {
        if (child.type === "hdlr" && child.data + 12 <= child.end &&
            typeAt(await this.bytes(child.data + 8, 4), 0) === "vide") return true;
      }
    }
    return false;
  }

  async movie(moov: Box, paired: boolean): Promise<boolean> {
    let video = false;
    let short = !paired;
    for await (const child of this.within(moov.data, moov.end)) {
      if (paired && child.type === "mvhd" && child.data + 20 <= child.end) {
        const b = await this.bytes(child.data, 32);
        const wide = b[0] === 1;
        if (b[0] > 1 || (wide && child.data + 32 > child.end)) return false;
        const scale = view(b).getUint32(wide ? 20 : 12);
        const duration = wide ? Number(view(b).getBigUint64(24)) : view(b).getUint32(16);
        short = duration > 0 && duration <= scale * 10;
      }
      if (child.type === "trak" && !video) video = await this.videoTrack(child);
      if (short && video) return true;
    }
    return false;
  }
}

async function videoRange(source: Source, offset: number, end: number, paired = false): Promise<Clip | null> {
  if (offset < 0 || end > source.size || end - offset < 32 || end - offset > maxClip) return null;
  const boxes = new Boxes(source);
  let last = offset;
  let movie = false, payload = false;
  for await (const box of boxes.within(offset, end)) {
    if (last === offset) {
      if (box.type !== "ftyp" || box.data + 8 > box.end) return null;
      const brand = typeAt(await boxes.bytes(box.data, 4), 0);
      if (/^(?:hei.|mif1|msf1|avi[fs])$/.test(brand)) return null;
    } else if (box.type === "moov") {
      movie = await boxes.movie(box, paired);
    } else if (box.type === "mdat") {
      payload ||= box.end > box.data;
    } else if (!/^(?:free|wide|skip|uuid|moof|sidx|mfra|styp|meta|emsg|prft|pnot|pdin)$/.test(box.type)) {
      break; // e.g. Samsung Extended Format trailer, not part of the movie
    }
    last = box.end;
  }
  return movie && payload ? { offset, length: last - offset } : null;
}

export async function validCompanion(source: Source): Promise<boolean> {
  return !!await videoRange(source, 0, source.size, true);
}

// Only take a Length from the MotionPhoto item, not Primary or a depth map.
function xmpLengths(head: Uint8Array): number[] {
  const xml = ascii.decode(head);
  const numbers = new Set<number>();
  const legacy = /:MicroVideoOffset(?:\s*=\s*["']|>\s*)(\d{1,10})/i.exec(xml);
  if (legacy) numbers.add(Number(legacy[1]));
  for (const [tag] of xml.matchAll(/<[^<>]{1,2048}>/g)) {
    if (!/:Semantic\s*=\s*["']MotionPhoto["']/i.test(tag)) continue;
    const length = /:Length\s*=\s*["'](\d{1,10})["']/i.exec(tag);
    if (length) numbers.add(Number(length[1]));
    if (numbers.size >= 4) break;
  }
  return [...numbers];
}

export async function embeddedClip(source: Source): Promise<Clip | null> {
  const size = source.size;
  if (!Number.isSafeInteger(size) || size < 40 || size > maxCover + maxClip) return null;
  const signature = await source.read(0, 12);
  if (typeAt(signature, 4) === "ftyp") {
    const boxes = new Boxes(source);
    for await (const box of boxes.within(0, size)) {
      if (box.type === "mpvd") return videoRange(source, box.data, box.end);
    }
    // Older HEIF exporters may append the video without an mpvd wrapper.
    for (const length of xmpLengths(await source.read(0, Math.min(256 << 10, size)))) {
      if (length >= size) continue;
      const clip = await videoRange(source, size - length, size);
      if (clip) return clip;
    }
    return null;
  }
  if (signature[0] !== 255 || signature[1] !== 216) return null;
  const tail = await source.read(size - 2, 2);
  if (tail[0] === 255 && tail[1] === 217) return null;
  let offset = 0, tries = 0;
  while (offset < Math.min(size, maxCover)) {
    const chunk = await source.read(offset, Math.min(offset ? 1 << 20 : 256 << 10, size - offset));
    if (!offset) {
      for (const length of xmpLengths(chunk)) {
        if (length >= size) continue;
        const clip = await videoRange(source, size - length, size);
        if (clip) return clip;
      }
    }
    // Plain JPEG + MP4/MOV, optional alignment bytes, or Samsung SEF.
    for (let i = chunk.indexOf(102, 4); i >= 0; i = chunk.indexOf(102, i + 1)) {
      if (chunk[i + 1] !== 116 || chunk[i + 2] !== 121 || chunk[i + 3] !== 112) continue;
      const start = i - 4;
      const before = ascii.decode(chunk.subarray(Math.max(0, start - 64), start));
      if (!/(?:\xff\xd9|MotionPhoto_Data)\x00{0,32}$/.test(before)) continue;
      if (++tries > 8) return null;
      const clip = await videoRange(source, offset + start, size);
      if (clip) return clip;
    }
    if (offset + chunk.length >= size || chunk.length <= 80) break;
    offset += chunk.length - 80;
  }
  return null;
}
