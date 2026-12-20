import { decodeImageData, isTauriRuntime, mediaUrl } from "./bridge";
import type { MediaItem } from "./types";

/** Selection preview, independent of the full viewer and its playback state. */
export class Inspector {
  private readonly stage: HTMLButtonElement;
  private readonly name: HTMLElement;
  private item?: MediaItem;
  private timer?: number;
  private decodedUrl?: string;

  constructor(private readonly panel: HTMLElement, open: (item: MediaItem) => void) {
    this.stage = panel.querySelector(".inspect-stage")!;
    this.name = panel.querySelector(".row-name")!;
    panel.addEventListener("click", event => {
      if (this.item && (event.target as Element).closest("button")) open(this.item);
    });
  }

  show(item?: MediaItem): void {
    if (this.item === item) return;
    this.item = item;
    window.clearTimeout(this.timer);
    const video = this.stage.querySelector("video");
    if (video) {
      video.removeAttribute("src");
      video.load();
    }
    this.stage.replaceChildren();
    if (this.decodedUrl) URL.revokeObjectURL(this.decodedUrl);
    this.decodedUrl = undefined;
    this.panel.hidden = !item;
    if (!item) return;

    this.name.textContent = this.name.title = item.name;
    this.stage.setAttribute("aria-label", "打开 " + item.name);
    if (item.kind === "audio") {
      this.stage.textContent = "点击播放音频";
      return;
    }
    // Don't start a full decode for every row during keyboard repeat.
    this.timer = window.setTimeout(() => void this.load(item), 100);
  }

  private async load(item: MediaItem): Promise<void> {
    const media = item.kind === "video" ? document.createElement("video") : new Image();
    const fail = () => {
      if (media.parentElement === this.stage) this.stage.textContent = "无法预览，点击打开文件";
    };
    media.addEventListener("error", fail, { once: true });
    this.stage.replaceChildren(media);
    if (media instanceof HTMLVideoElement) {
      media.muted = true;
      media.playsInline = true;
      media.preload = "metadata";
      media.src = mediaUrl(item) + "#t=0.1";
      return;
    }

    media.alt = "";
    media.decoding = "async";
    if (isTauriRuntime() && !/\.svg$/i.test(item.path)) {
      try {
        const { url } = await decodeImageData(item.path);
        // A → B → A can complete out of order. Ownership follows the DOM node.
        if (media.parentElement !== this.stage) { URL.revokeObjectURL(url); return; }
        media.src = this.decodedUrl = url;
        return;
      } catch {
        if (media.parentElement !== this.stage) return;
      }
    }
    // Browser object URLs belong to the library, not the inspector.
    media.src = mediaUrl(item);
  }
}
