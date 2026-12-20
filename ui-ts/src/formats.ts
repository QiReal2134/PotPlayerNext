import formats from "../../formats/media-formats.json" with { type: "json" };
import type { MediaKind } from "./types";

const kinds = new Map<string, MediaKind>();
for (const ext of [...formats.images, ...formats.platformImages]) kinds.set(ext, "image");
for (const ext of formats.videos) kinds.set(ext, "video");
for (const ext of formats.audios) kinds.set(ext, "audio");

export const mediaAccept = [...kinds.keys()].join(",");

export function mediaKind(name: string): MediaKind | undefined {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? kinds.get(name.slice(dot).toLowerCase()) : undefined;
}
