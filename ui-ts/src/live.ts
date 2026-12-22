import { findMotion, isTauriRuntime, mediaUrl, prepareVideo, releaseVideo, reportFrame } from "./bridge";
import { motionPhoto, type Motion } from "./motion";
import type { MediaItem } from "./types";

export const liveMark = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
  <circle cx="12" cy="12" r="9"/>
  <circle cx="12" cy="12" r="4" fill="currentColor" stroke="none"/>
</svg>`;

// Job IDs are shared with ordinary video conversions; late cancellation must
// never release a newer preview's temporary file.
let serial = 0;
export function nextJob(): number { return ++serial; }

export class LivePlayer {
  readonly bar = document.createElement("div");
  private readonly play: HTMLButtonElement;
  private readonly sound: HTMLButtonElement;
  private readonly error: HTMLElement;
  private photo?: HTMLImageElement;
  private item?: MediaItem;
  private motion?: Motion;
  private video?: HTMLVideoElement;
  private job?: number;
  private blob?: string;
  private muted = true;
  private quick = false;
  private smoke = false;

  constructor() {
    this.bar.hidden = true;
    this.bar.className = "live-bar";
    this.bar.innerHTML = `
      <span class="live-error" role="status" hidden></span>
      <button type="button" data-act="live" aria-keyshortcuts="L"></button>
      <button type="button" data-act="live-sound" aria-keyshortcuts="M"></button>`;
    this.play = this.bar.querySelector('[data-act="live"]')!;
    this.sound = this.bar.querySelector('[data-act="live-sound"]')!;
    this.error = this.bar.querySelector(".live-error")!;
  }

  async attach(photo: HTMLImageElement, item: MediaItem, quick: boolean, smoke: boolean): Promise<void> {
    this.photo = photo;
    this.item = item;
    this.quick = quick;
    this.smoke = smoke;
    const motion = motionPhoto.test(item.name) ? await findMotion(item) : null;
    if (this.photo !== photo) return;
    if (!motion) {
      if (smoke) reportFrame(item.path, 0, 0, quick, false);
      return;
    }
    this.motion = motion;
    this.bar.hidden = false;
    this.update();
    if (smoke) this.toggle();
  }

  private update(pending = false): void {
    const label = !this.video ? "播放实况" : pending ? "正在加载…" : "返回照片";
    this.play.innerHTML = liveMark + label;
    this.play.title = this.video ? "返回照片 (L)" : "播放实况 (L)";
    this.play.setAttribute("aria-pressed", String(!!this.video));
    this.sound.hidden = !this.video;
    this.sound.title = this.muted ? "打开声音 (M)" : "静音 (M)";
    this.sound.setAttribute("aria-label", this.sound.title);
    this.sound.innerHTML = `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M3 9h4l5-4v14l-5-4H3z${this.muted ? "M16 10l5 5m0-5-5 5" : "M16 9q3 3 0 6M19 6q6 6 0 12"}"/>
    </svg>`;
  }

  toggleMute(): void {
    if (!this.video) return;
    this.video.muted = this.muted = !this.muted;
    this.update(this.video.hidden);
  }

  toggle(): void {
    if (!this.motion || !this.item || !this.photo) return;
    if (this.video) { this.stop(); return; }
    this.error.hidden = true;
    void this.start(this.item, this.motion, this.photo, false);
  }

  private async start(item: MediaItem, motion: Motion, photo: HTMLImageElement, transcode: boolean): Promise<void> {
    const video = document.createElement("video");
    video.className = "preview-media live-video";
    video.muted = this.muted;
    video.playsInline = true;
    video.hidden = true;
    this.video = video;
    this.update(true);
    photo.after(video);
    const desktop = isTauriRuntime();
    const fail = () => {
      if (this.video !== video) return;
      this.stop();
      if (desktop && !transcode) {
        void this.start(item, motion, photo, true);
        return;
      }
      this.error.textContent = desktop ? "无法播放实况，请检查视频或 FFmpeg" : "浏览器无法播放此实况";
      this.error.hidden = false;
      if (this.smoke) reportFrame(item.path, 0, 0, this.quick, transcode);
    };
    video.addEventListener("error", fail, { once: true });
    video.addEventListener("playing", () => {
      if (this.video !== video) return;
      video.hidden = false;
      photo.classList.add("showing-motion");
      this.sync();
      this.update();
    }, { once: true });
    video.addEventListener("ended", () => {
      if (this.video !== video) return;
      const { videoWidth, videoHeight, currentTime } = video;
      this.stop();
      if (this.smoke) reportFrame(item.path, currentTime > 0 ? videoWidth : 0, videoHeight, this.quick, transcode);
    }, { once: true });
    try {
      let url: string;
      if ("companion" in motion && !transcode) url = mediaUrl(motion.companion);
      else if (desktop) {
        const id = this.job = nextJob();
        url = "clip" in motion ? await prepareVideo(item.path, id, motion.clip, transcode)
          : await prepareVideo(motion.companion.path, id, undefined, true);
        if (this.video !== video) { releaseVideo(id); return; }
      } else if ("clip" in motion && item.file) {
        const { offset, length } = motion.clip;
        url = this.blob = URL.createObjectURL(item.file.slice(offset, offset + length, "video/mp4"));
      } else throw new Error("找不到实况片段");
      video.src = url;
      await video.play();
    } catch { fail(); }
  }

  sync(): void {
    if (!this.video || !this.photo) return;
    const { clientWidth, clientHeight, style } = this.photo;
    this.video.style.width = clientWidth ? clientWidth + "px" : "100%";
    this.video.style.height = clientHeight ? clientHeight + "px" : "100%";
    this.video.style.transform = style.transform;
  }

  private stop(): void {
    const video = this.video;
    this.video = undefined;
    if (video) {
      video.pause();
      video.removeAttribute("src");
      video.load();
      video.remove();
    }
    this.photo?.classList.remove("showing-motion");
    if (this.job !== undefined) releaseVideo(this.job);
    if (this.blob) URL.revokeObjectURL(this.blob);
    this.blob = this.job = undefined;
    this.update();
  }

  release(): void {
    if (this.video) this.stop();
    this.photo = this.motion = this.item = undefined;
    this.bar.hidden = this.error.hidden = true;
  }
}
