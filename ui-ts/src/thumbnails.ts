import { decodeImageData } from "./bridge";
import type { MediaItem } from "./types";

type Thumbnail = Awaited<ReturnType<typeof decodeImageData>>;
type Target = { image: HTMLImageElement; label: HTMLElement };

/** A row may be unmounted and remounted while its IPC call is in flight.
 * Only the latest target for that file receives the result. */
export class Thumbnails {
  private readonly targets = new Map<MediaItem, Target>();
  private waiting = new Set<MediaItem>();
  private readonly decoding = new Set<MediaItem>();
  private readonly cache = new Map<MediaItem, Thumbnail>();
  // Leave a slot in the native four-decoder budget for the selected image.
  private readonly limit = Math.min(3, Math.max(2, navigator.hardwareConcurrency || 3));
  private generation = 0;
  private paused = false;

  constructor(
    private readonly ready: (item: MediaItem, data: Thumbnail) => void,
    private readonly failed: (image: HTMLImageElement, label: HTMLElement) => void,
  ) {}

  reset(): void {
    this.generation++;
    this.targets.clear();
    this.waiting.clear();
    for (const data of this.cache.values()) URL.revokeObjectURL(data.url);
    this.cache.clear();
    // Old calls count against the concurrency budget until they actually finish.
  }

  get(item: MediaItem): Thumbnail | undefined { return this.cache.get(item); }

  setPaused(paused: boolean): void {
    this.paused = paused;
    if (!paused) this.pump();
  }

  mount(item: MediaItem, image: HTMLImageElement, label: HTMLElement): void {
    this.targets.set(item, { image, label });
    const cached = this.cache.get(item);
    if (cached) {
      this.cache.delete(item);
      this.cache.set(item, cached);
      label.textContent = cached.dims;
      image.src = cached.url;
    } else if (!this.decoding.has(item)) this.waiting.add(item);
  }

  unmount(item: MediaItem): void {
    this.targets.delete(item);
    this.waiting.delete(item);
  }

  prioritize(visible: readonly MediaItem[], selected?: MediaItem): void {
    if (!this.waiting.size) return;
    // Keep the selection ahead of visible files, then overscan, even when
    // all slots are occupied at the time the user scrolls.
    const next = new Set<MediaItem>();
    if (selected && this.waiting.has(selected)) next.add(selected);
    if (!visible.length && !next.size) return;
    for (const item of visible) if (this.waiting.has(item)) next.add(item);
    for (const item of this.waiting) next.add(item);
    this.waiting = next;
    this.pump();
  }

  private pump(): void {
    if (this.paused) return;
    for (const item of this.waiting) {
      if (this.decoding.size >= this.limit) return;
      this.waiting.delete(item);
      this.start(item);
    }
  }

  private start(item: MediaItem): void {
    this.decoding.add(item);
    const generation = this.generation;
    void decodeImageData(item.path, "thumbnail").then(data => {
      if (generation !== this.generation) {
        URL.revokeObjectURL(data.url);
        return;
      }
      this.cache.set(item, data);
      for (const [old, entry] of this.cache) {
        if (this.cache.size <= 256) break;
        if (this.targets.has(old) || old === item) continue;
        URL.revokeObjectURL(entry.url);
        this.cache.delete(old);
      }
      const target = this.targets.get(item);
      if (target) {
        target.label.textContent = data.dims;
        target.image.src = data.url;
      }
      this.ready(item, data);
    }, () => {
      const target = this.targets.get(item);
      if (target) this.failed(target.image, target.label);
    }).finally(() => {
      this.decoding.delete(item);
      this.pump();
    });
  }
}
