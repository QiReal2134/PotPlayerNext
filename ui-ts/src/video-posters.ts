import { mediaUrl } from "./bridge";
import { fmtTime } from "./logic";
import type { MediaItem } from "./types";

type Poster = { canvas: HTMLCanvasElement; dimensions: string; duration: string };
type Target = { item: MediaItem; label: HTMLElement };

/** Retain small first frames, not a media pipeline for every visible video.
 * Canvas pixels are only displayed locally, never read back or serialized. */
export class VideoPosters {
  private readonly cache = new Map<MediaItem, Poster>();
  private readonly targets = new Map<HTMLElement, Target>();
  private readonly waiting = new Set<HTMLElement>();
  private readonly active = new Map<HTMLElement, () => void>();
  private paused = false;
  private readonly observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const slot = entry.target as HTMLElement;
      if (!this.targets.has(slot)) continue;
      if (entry.isIntersecting) {
        if (!this.active.has(slot)) this.waiting.add(slot);
      } else {
        this.waiting.delete(slot);
        this.active.get(slot)?.();
      }
    }
    this.pump();
  }, { rootMargin: "80px" });

  reset(): void {
    this.observer.disconnect();
    this.waiting.clear();
    for (const cancel of this.active.values()) cancel();
    this.targets.clear();
    this.cache.clear();
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    if (!paused) { this.pump(); return; }
    for (const [slot, cancel] of this.active) {
      cancel();
      this.waiting.add(slot);
    }
  }

  mount(slot: HTMLElement, item: MediaItem, label: HTMLElement): void {
    const cached = this.cache.get(item);
    if (cached) {
      this.cache.delete(item);
      this.cache.set(item, cached);
      this.paint(slot, label, cached);
      return;
    }
    this.targets.set(slot, { item, label });
    this.observer.observe(slot);
  }

  unmount(slot: HTMLElement): void {
    this.observer.unobserve(slot);
    this.waiting.delete(slot);
    if (this.active.has(slot)) {
      this.active.get(slot)!();
      queueMicrotask(() => this.pump());
    }
    this.targets.delete(slot);
    slot.querySelector("canvas")?.remove();
  }

  private paint(slot: HTMLElement, label: HTMLElement, poster: Poster): void {
    slot.prepend(poster.canvas);
    label.textContent = poster.dimensions;
    if (poster.duration) {
      const tag = slot.querySelector<HTMLElement>(".video-symbol")!;
      tag.classList.add("duration", "tabular");
      tag.textContent = poster.duration;
    }
  }

  private pump(): void {
    for (const slot of this.waiting) {
      if (this.paused || this.active.size >= 2) break;
      this.waiting.delete(slot);
      const target = this.targets.get(slot);
      if (target && slot.isConnected) this.load(slot, target);
    }
  }

  private load(slot: HTMLElement, { item, label }: Target): void {
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "metadata";
    let frame: number | undefined;
    const cancel = () => {
      this.active.delete(slot);
      clearTimeout(timer);
      if (frame !== undefined) video.cancelVideoFrameCallback(frame);
      video.onloadeddata = video.onloadedmetadata = video.onerror = null;
      video.removeAttribute("src");
      video.load();
    };
    const finish = () => {
      if (this.active.get(slot) !== cancel) return;
      this.targets.delete(slot);
      this.observer.unobserve(slot);
      cancel();
      this.pump();
    };
    // Some containers surface only an audio track or never reach loadeddata.
    const timer = window.setTimeout(finish, 6000);
    this.active.set(slot, cancel);
    video.onerror = finish;
    const capture = () => {
      frame = undefined;
      try {
        const { videoWidth: w, videoHeight: h, duration } = video;
        if (!w || !h || this.active.get(slot) !== cancel) return;
        const scale = Math.min(1, 320 / Math.max(w, h));
        const canvas = document.createElement("canvas");
        canvas.setAttribute("aria-hidden", "true");
        canvas.width = Math.max(1, Math.round(w * scale));
        canvas.height = Math.max(1, Math.round(h * scale));
        const ctx = canvas.getContext("2d", { alpha: false });
        if (!ctx) return;
        try {
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        } catch {
          // A stream can become unavailable after dispatching a frame.
          return;
        }
        const poster = {
          canvas, dimensions: `${w} × ${h}`,
          duration: Number.isFinite(duration) && duration > 0 ? fmtTime(duration) : "",
        };
        this.cache.set(item, poster);
        if (this.cache.size > 48) this.cache.delete(this.cache.keys().next().value!);
        this.paint(slot, label, poster);
      } finally {
        finish();
      }
    };
    // WebView2 can fire loadeddata before the decoder exposes the first
    // drawable frame. Capturing at that point sometimes yields a black box.
    video.onloadedmetadata = () => { if (!video.videoWidth) finish(); };
    if (typeof video.requestVideoFrameCallback === "function") {
      frame = video.requestVideoFrameCallback(capture);
    } else {
      video.onloadeddata = capture;
    }
    video.src = mediaUrl(item) + "#t=0.1";
  }
}
