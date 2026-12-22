import { decodeImageData, isTauriRuntime, mediaUrl } from "./bridge";
import type { MediaItem } from "./types";
import { fmtTime, formatBytes, useOriginalJpeg } from "./logic";

type Thumbnail = Awaited<ReturnType<typeof decodeImageData>>;

/** Selection preview, independent of the full viewer and its playback state. */
export class Inspector {
  private readonly stage: HTMLButtonElement;
  private readonly name: HTMLElement;
  private readonly details: HTMLElement;
  private item?: MediaItem;
  private frame = 0;
  private decodedUrl?: string;
  private direct = false;
  private upgradable = false;
  private decoding = false;
  private pending?: () => Promise<void>;

  constructor(private readonly panel: HTMLElement, open: (item: MediaItem) => void) {
    this.stage = panel.querySelector(".inspect-stage")!;
    this.name = panel.querySelector(".row-name")!;
    this.details = panel.querySelector(".inspect-details")!;
    panel.addEventListener("click", event => {
      if (this.item && (event.target as Element).closest("button")) open(this.item);
    });
    if (isTauriRuntime()) new ResizeObserver(() => this.upgrade()).observe(this.stage);
  }

  suspend(): void {
    // Keep an already displayed photo ready for Esc. Release an active video
    // decoder or an unfinished image without reflowing the library underneath.
    if (this.item?.kind === "video" || this.stage.ariaBusy === "true") this.clear();
  }

  private clear(): void {
    this.item = undefined;
    cancelAnimationFrame(this.frame);
    this.pending = undefined;
    this.direct = this.upgradable = false;
    for (const image of this.stage.querySelectorAll("img")) image.removeAttribute("src");
    const video = this.stage.querySelector("video");
    if (video) {
      video.removeAttribute("src");
      video.load();
    }
    this.stage.replaceChildren();
    if (this.decodedUrl) URL.revokeObjectURL(this.decodedUrl);
    this.decodedUrl = undefined;
    this.stage.ariaBusy = "false";
  }

  show(item?: MediaItem, thumb?: Thumbnail): void {
    if (this.item === item && this.panel.hidden === !item) return;
    this.clear();
    this.item = item;
    this.panel.hidden = !item;
    if (!item) return;

    this.name.textContent = this.name.title = item.name;
    this.stage.setAttribute("aria-label", "打开 " + item.name);
    this.stage.dataset.kind = item.kind;
    this.stage.ariaBusy = String(item.kind !== "audio");
    this.describe(item);
    if (item.kind === "audio") {
      const play = document.createElement("span");
      play.className = "inspect-play";
      play.textContent = "播放音频";
      this.stage.append(play);
      return;
    }
    if (thumb) this.thumbnail(item, thumb);
    if (this.stage.ariaBusy !== "true") return;
    // Collapse rapid key repeats to the final selection in the current frame.
    if (isTauriRuntime() || item.kind === "video") {
      this.frame = requestAnimationFrame(() => this.load(item));
    } else this.load(item);
  }

  private describe(item: MediaItem, dimensions?: string, duration?: number): void {
    const type = item.name.slice(item.name.lastIndexOf(".") + 1).toUpperCase();
    this.details.textContent = [type, dimensions, duration && Number.isFinite(duration) ? fmtTime(duration) : "",
      formatBytes(item.bytes)].filter(Boolean).join("  ·  ");
  }

  thumbnail(item: MediaItem, data: Thumbnail): void {
    if (this.item !== item || this.stage.ariaBusy !== "true") return;
    this.describe(item, data.dims);
    const low = new Image();
    low.decoding = "sync";
    low.alt = "";
    low.src = data.url;
    // The thumbnail is already the full raster for tiny images.
    if (Math.max(data.width, data.height) <= 192) {
      cancelAnimationFrame(this.frame);
      this.pending = undefined;
      this.stage.replaceChildren(low);
      this.stage.ariaBusy = "false";
      return;
    }
    this.direct = useOriginalJpeg(item, data.width, data.height);
    low.className = "inspect-thumb";
    this.stage.prepend(low);
  }

  private needsLargeImage(): boolean {
    return Math.max(this.stage.clientWidth, this.stage.clientHeight) * window.devicePixelRatio > 1280;
  }

  private upgrade(): void {
    if (!this.upgradable || !this.item || this.stage.ariaBusy === "true" || !this.needsLargeImage()) return;
    this.upgradable = false;
    this.stage.querySelector("img")?.classList.add("inspect-thumb");
    this.stage.ariaBusy = "true";
    this.load(this.item);
  }

  private load(item: MediaItem): void {
    const media = item.kind === "video" ? document.createElement("video") : new Image();
    const current = () => media.parentElement === this.stage;
    const unavailable = () => {
      if (!current()) return;
      this.stage.ariaBusy = "false";
      if (this.stage.querySelector(".inspect-thumb")) media.remove();
      else this.stage.textContent = "暂时无法预览，点击打开文件";
    };
    media.onerror = unavailable;
    this.stage.append(media);
    if (media instanceof HTMLVideoElement) {
      media.addEventListener("loadedmetadata", () => {
        if (!current()) return;
        if (!media.videoWidth) { unavailable(); return; }
        this.describe(item, `${media.videoWidth} × ${media.videoHeight}`, media.duration);
        this.stage.ariaBusy = "false";
      }, { once: true });
      media.muted = true;
      media.playsInline = true;
      media.preload = "metadata";
      media.src = mediaUrl(item) + "#t=0.1";
      return;
    }

    media.alt = "";
    media.decoding = "async";
    media.addEventListener("load", async () => {
      // A load event can precede presentation. Keep the quick image underneath
      // until the full-size replacement has actually decoded.
      if (this.stage.querySelector(".inspect-thumb")) await media.decode().catch(() => {});
      if (!current()) return;
      this.stage.ariaBusy = "false";
      this.stage.querySelector(".inspect-thumb")?.remove();
      if (!this.decodedUrl) this.describe(item, `${media.naturalWidth} × ${media.naturalHeight}`);
      this.upgrade();
    }, { once: true });
    if (!isTauriRuntime() || /\.svg$/i.test(item.name)) {
      media.src = mediaUrl(item);
      return;
    }
    if (this.direct) {
      // Reuse the WebView image cache when opening this file in the viewer.
      media.onerror = () => {
        if (!current()) return;
        media.onerror = unavailable;
        this.decode(item, media, unavailable);
      };
      media.src = mediaUrl(item);
    } else {
      this.decode(item, media, () => { media.src = mediaUrl(item); });
    }
  }

  private decode(item: MediaItem, media: HTMLImageElement, fallback: () => void): void {
    // Don't let stale large decodes accumulate behind a held arrow key.
    this.pending = async () => {
      try {
        const large = this.needsLargeImage();
        const { url, dims, width, height } = await decodeImageData(item.path, large ? "viewer" : "inspector");
        // A → B → A can complete out of order. Ownership follows the DOM node.
        if (media.parentElement !== this.stage) { URL.revokeObjectURL(url); return; }
        this.upgradable = !large && Math.max(width, height) > 1280;
        if (this.decodedUrl) URL.revokeObjectURL(this.decodedUrl);
        this.describe(item, dims);
        media.src = this.decodedUrl = url;
      } catch {
        if (media.parentElement === this.stage) fallback();
      }
    };
    void this.pump();
  }

  private async pump(): Promise<void> {
    if (this.decoding) return;
    this.decoding = true;
    try {
      while (this.pending) {
        const work = this.pending;
        this.pending = undefined;
        await work();
      }
    } finally {
      this.decoding = false;
    }
  }
}
