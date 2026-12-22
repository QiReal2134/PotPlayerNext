import { mediaUrl, reportFrame, isTauriRuntime, decodeImage, prepareVideo, releaseVideo, setPreviewMode, closeViewer } from "./bridge";
import type { MediaItem, PlaybackOptions } from "./types";
import { LivePlayer, nextJob } from "./live";
import { fmtTime } from "./logic";

const paths = {
  prev: "M15 5l-7 7 7 7",
  next: "M9 5l7 7-7 7",
  close: "M6 6l12 12M6 18 18 6",
  smaller: "M5 12h14",
  larger: "M5 12h14M12 5v14",
  fullscreen: "M4 9V4h5m6 0h5v5m0 6v5h-5M9 20H4v-5",
  restore: "M9 4v5H4m16 0h-5V4M4 15h5v5m6 0v-5h5",
  play: "M7 4.8v14.4L19 12Z",
  pause: "M7 5h3v14H7zM14 5h3v14h-3z",
  replay: "M4 5v6h6M4 11a8 8 0 1 1 1.3 5",
  sound: "M3 9h4l5-4v14l-5-4H3zM16 9q3 3 0 6M19 6q6 6 0 12",
  muted: "M3 9h4l5-4v14l-5-4H3zM16 10l5 5m0-5-5 5",
};

function glyph(name: keyof typeof paths): string {
  const solid = name === "play" || name === "pause";
  return `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
    <path d="${paths[name]}" fill="${solid ? "currentColor" : "none"}" stroke="currentColor"
      stroke-width="${solid ? 1 : 1.8}" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`;
}

function button(act: keyof typeof paths, label: string, key = ""): string {
  return `<button type="button" data-act="${act}" aria-label="${label}" title="${label}${key ? " (" + key + ")" : ""}">${glyph(act)}</button>`;
}

function updateButton(btn: HTMLButtonElement, icon: keyof typeof paths, label: string, key: string): void {
  const title = key ? `${label} (${key})` : label;
  if (btn.dataset.icon === icon && btn.title === title) return;
  btn.dataset.icon = icon;
  btn.innerHTML = glyph(icon);
  btn.setAttribute("aria-label", label);
  btn.title = title;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export class PreviewController {
  private readonly root = document.createElement("div");
  private readonly stage: HTMLElement;
  private readonly zoomEl: HTMLElement;
  private readonly controls: HTMLElement;
  private readonly playBtn: HTMLButtonElement;
  private readonly muteBtn: HTMLButtonElement;
  private readonly seek: HTMLInputElement;
  private readonly volume: HTMLInputElement;
  private readonly time: HTMLElement;
  private readonly status: HTMLElement;

  private items: readonly MediaItem[] = [];
  private index = -1;
  private media: HTMLMediaElement | HTMLImageElement | null = null;
  private quick = false;
  private readonly live = new LivePlayer();
  public smokeMotion = false;
  private decoded?: string;
  private conversion?: number;
  private muted = false;
  private zoom = 1;
  private actualSize = false;
  private panX = 0;
  private panY = 0;
  private drag: { x: number; y: number; id: number } | null = null;
  private idleTimer?: number;
  private lastWake = 0;
  private holdTimer?: number;
  private holdKey = "";
  private speeding = false;
  private transformRaf = 0;
  private seekRaf = 0;
  private seekTarget?: number;
  private stageW = 0;
  private stageH = 0;
  private mediaW = 0;
  private mediaH = 0;
  private readonly preloaders = new Map<MediaItem, HTMLImageElement>();
  private preloadRaf = 0;

  constructor(container: HTMLElement, private options: PlaybackOptions,
              private isStandalone: () => boolean, private onClose: (item: MediaItem) => void) {
    this.root.className = "preview-backdrop";
    this.root.setAttribute("role", "dialog");
    this.root.setAttribute("aria-modal", "true");
    this.root.setAttribute("aria-label", "媒体预览");
    this.root.tabIndex = -1;
    this.root.innerHTML = `
      <div class="preview-stage"></div>
      <div class="viewer-bar viewer-ui">
        <span class="viewer-title" aria-live="polite"></span>
        <span class="viewer-index tabular"></span>
        <div class="viewer-actions">
          ${button("smaller", "缩小", "−")}
          <button type="button" data-act="fit" class="viewer-scale tabular" aria-label="适应窗口" title="适应窗口 (R)">100%</button>
          ${button("larger", "放大", "+")}
          ${button("fullscreen", "全屏", "F")}
          ${button("close", "关闭", "Esc")}
        </div>
      </div>
      <div class="viewer-nav viewer-ui">
        ${button("prev", "上一个文件", "Page Up")}
        ${button("next", "下一个文件", "Page Down")}
      </div>
      <div class="viewer-speed" hidden>2× 倍速</div>
      <div class="viewer-message" role="status" hidden></div>
      <div class="viewer-controls viewer-ui" hidden>
        <input class="viewer-seek" type="range" min="0" max="10000" value="0" aria-label="播放进度"/>
        <div class="viewer-transport">
          ${button("play", "播放", "空格")}
          <span class="viewer-time tabular"></span>
          ${button("sound", "静音", "M")}
          <input class="viewer-volume" type="range" min="0" max="100" value="100" aria-label="音量"/>
        </div>
      </div>`;
    this.root.appendChild(this.live.bar);
    container.appendChild(this.root);
    this.stage = this.get(".preview-stage");
    this.zoomEl = this.get(".viewer-scale");
    this.controls = this.get(".viewer-controls");
    this.playBtn = this.get('[data-act="play"]');
    this.muteBtn = this.get('[data-act="sound"]');
    this.seek = this.get(".viewer-seek");
    this.volume = this.get(".viewer-volume");
    this.time = this.get(".viewer-time");
    this.status = this.get(".viewer-message");
    this.bindEvents();
  }

  private get<T extends HTMLElement = HTMLElement>(selector: string): T {
    return this.root.querySelector<T>(selector)!;
  }

  private get player(): HTMLMediaElement | null {
    return this.media instanceof HTMLMediaElement ? this.media : null;
  }

  public isOpen(): boolean { return this.index >= 0; }
  public updateOptions(options: PlaybackOptions): void { this.options = options; }

  public open(items: readonly MediaItem[], index: number, quick: boolean): void {
    if (!items[index]) return;
    this.items = items;
    this.quick = quick;
    if (quick && !this.isStandalone()) void setPreviewMode(true).catch(console.error);
    this.root.classList.add("open");
    this.root.classList.toggle("quick", quick);
    document.getElementById("app")!.inert = true;
    this.show(index);
  }

  private show(index: number): void {
    const item = this.items[index];
    if (!item) return;
    this.release();
    this.index = index;
    this.root.focus({ preventScroll: true });
    const title = this.get(".viewer-title");
    title.textContent = title.title = item.name;
    this.get(".viewer-index").textContent = this.items.length > 1 ? `${index + 1} / ${this.items.length}` : "";
    this.get('[data-act="prev"]').hidden = index === 0;
    this.get('[data-act="next"]').hidden = index === this.items.length - 1;
    this.status.hidden = true;
    const media = document.createElement(item.kind === "image" ? "img" : item.kind);
    this.media = media;
    media.className = "preview-media";
    media.draggable = false;
    this.root.classList.toggle("audio-only", item.kind === "audio");
    this.controls.hidden = item.kind === "image" || (this.quick && !this.options.showPreviewControls);
    let attempts = 0;
    const fail = (message: string) => {
      if (this.media !== media) return;
      if (!this.smokeMotion) reportFrame(item.path, 0, 0, this.quick, attempts > 0);
      media.hidden = this.controls.hidden = true;
      this.status.textContent = message;
      this.status.hidden = false;
      this.wake();
    };
    let converting = false;
    const retry = async (missingPicture = false) => {
      if (this.media !== media || converting) return;
      // A successful MP4 remux can still contain codecs that WebView2 cannot decode.
      if (!isTauriRuntime() || attempts >= (item.kind === "video" ? 2 : 1)) {
        fail("无法预览此文件，请检查文件或媒体格式");
        return;
      }
      converting = true;
      attempts = missingPicture ? 2 : attempts + 1;
      if (missingPicture && media instanceof HTMLVideoElement) media.pause();
      const id = nextJob();
      const playable = media instanceof HTMLMediaElement;
      if (playable) this.conversion = id;
      this.status.textContent = playable ? "正在使用 FFmpeg 转换" + (item.kind === "audio" ? "音频…" : "视频…") : "正在解码图片…";
      this.status.hidden = false;
      try {
        const url = playable ? await prepareVideo(item.path, id, undefined, attempts > 1) : await decodeImage(item.path);
        if (this.media !== media) {
          if (playable) releaseVideo(id);
          else URL.revokeObjectURL(url);
          return;
        }
        if (!playable) this.decoded = url;
        this.status.hidden = true;
        media.src = url;
        this.wake();
      } catch (error) {
        if (this.media !== media) return;
        // An audio-only MP4/WebM can still play even if there is no video to convert.
        if (missingPicture && media instanceof HTMLVideoElement && !media.error) {
          this.status.textContent = "仅音轨可用：" + String(error);
          void media.play().catch(() => { this.controls.hidden = false; });
          if (!this.smokeMotion) reportFrame(item.path, 0, 0, this.quick, true);
        } else fail("无法预览：" + String(error));
      } finally {
        converting = false;
      }
    };
    media.addEventListener("error", () => void retry());
    this.stage.replaceChildren(media);
    if (media instanceof HTMLMediaElement) {
      if (media instanceof HTMLVideoElement) media.playsInline = true;
      else {
        const card = document.createElement("div");
        card.className = "audio-track";
        card.innerHTML = button("play", "播放") + "<span></span>";
        card.querySelector("span")!.textContent = item.name;
        this.stage.appendChild(card);
      }
      media.autoplay = true;
      this.syncVolume();
      this.syncProgress();
      this.syncPlayButton();
      for (const event of ["timeupdate", "durationchange", "loadedmetadata"]) {
        media.addEventListener(event, () => {
          if (this.player === media) this.syncProgress();
        });
      }
      for (const event of ["play", "pause", "ended"]) {
        media.addEventListener(event, () => {
          if (this.player !== media) return;
          if (media.paused || media.ended) this.endHold();
          this.syncPlayButton();
          this.wake();
        });
      }
    } else media.alt = item.name;
    if (media instanceof HTMLAudioElement) {
      const onProgress = () => {
        if (media !== this.media || !(media.currentTime > 0)) return;
        media.removeEventListener("timeupdate", onProgress);
        reportFrame(item.path, 0, 0, this.quick, attempts > 0, media.currentTime);
        this.preloadAdjacent(index);
      };
      media.addEventListener("timeupdate", onProgress);
    } else {
      media.addEventListener(media instanceof HTMLVideoElement ? "loadedmetadata" : "load", () => {
        if (media !== this.media) return;
        this.measureLayout();
        this.applyTransform();
      });
      media.addEventListener(media instanceof HTMLVideoElement ? "loadeddata" : "load", () => {
        if (media !== this.media) return;
        const [width, height] = media instanceof HTMLVideoElement
          ? [media.videoWidth, media.videoHeight] : [media.naturalWidth, media.naturalHeight];
        // WebView2 can accept the audio track of a video and never emit an error.
        if (media instanceof HTMLVideoElement && (!width || !height) && attempts < 2 && isTauriRuntime()) {
          void retry(true);
          return;
        }
        if (!this.smokeMotion) reportFrame(item.path, width, height, this.quick, attempts > 0);
        this.preloadAdjacent(index);
      });
    }
    if (media instanceof HTMLImageElement) void this.live.attach(media, item, this.quick, this.smokeMotion);
    media.src = mediaUrl(item);
    // Transfer the load to the visible element before detaching the preload.
    this.clearPreloaders();
    this.setZoom(1);
    this.wake();
  }

  private preloadAdjacent(index: number): void {
    if (this.items.length <= 1 || this.preloadRaf) return;
    this.preloadRaf = requestAnimationFrame(() => {
      this.preloadRaf = 0;
      for (const offset of [1, -1]) {
        const neighbor = this.items[index + offset];
        if (!neighbor || neighbor.kind !== "image" || neighbor.bytes > (16 << 20) ||
            !/\.(?:jpe?g|png|webp|bmp|avif|gif)$/i.test(neighbor.name) ||
            this.preloaders.has(neighbor)) continue;
        const img = new Image();
        img.decoding = "async";
        img.fetchPriority = "low";
        img.src = mediaUrl(neighbor);
        this.preloaders.set(neighbor, img);
      }
    });
  }

  private clearPreloaders(): void {
    cancelAnimationFrame(this.preloadRaf);
    this.preloadRaf = 0;
    for (const img of this.preloaders.values()) img.removeAttribute("src");
    this.preloaders.clear();
  }

  private release(): void {
    this.live.release();
    this.endHold();
    this.stopDrag();
    cancelAnimationFrame(this.seekRaf);
    this.seekRaf = 0;
    this.seekTarget = undefined;
    if (this.transformRaf) {
      cancelAnimationFrame(this.transformRaf);
      this.transformRaf = 0;
    }
    this.mediaW = 0;
    this.mediaH = 0;
    const video = this.player;
    if (this.media instanceof HTMLImageElement) this.media.removeAttribute("src");
    this.media = null;
    if (video) {
      video.pause();
      video.removeAttribute("src");
      video.load();
    }
    if (this.decoded) URL.revokeObjectURL(this.decoded);
    this.decoded = undefined;
    if (this.conversion !== undefined) releaseVideo(this.conversion);
    this.conversion = undefined;
    this.stage.replaceChildren();
    window.clearTimeout(this.idleTimer);
  }

  public close(): void {
    const last = this.items[this.index];
    if (!last) return;
    // A standalone viewer has no library underneath. Keep it interactive until
    // the native window is destroyed, including if IPC fails and Esc is retried.
    if (this.isStandalone()) {
      void closeViewer().catch(console.error);
      return;
    }
    this.release();
    this.clearPreloaders();
    this.items = [];
    this.index = -1;
    this.root.classList.remove("open", "idle", "quick");
    if (this.quick) void setPreviewMode(false).catch(console.error);
    document.getElementById("app")!.inert = false;
    if (document.fullscreenElement === this.root) void document.exitFullscreen().catch(() => {});
    this.onClose(last);
  }

  // Hide chrome only when idle, never during keyboard operation or scrubbing.
  private wake(): void {
    this.lastWake = performance.now();
    window.clearTimeout(this.idleTimer);
    this.root.classList.remove("idle");
    if (!this.isOpen() || !this.status.hidden || this.media instanceof HTMLAudioElement || this.player?.paused) return;
    this.idleTimer = window.setTimeout(() => {
      if (!this.drag && !this.root.querySelector(".viewer-ui :focus-visible, .viewer-ui :active, button:hover, input:hover")) {
        this.root.classList.add("idle");
      }
    }, 2200);
  }

  private bindEvents(): void {
    this.root.addEventListener("pointermove", () => {
      if (!this.root.classList.contains("idle") && performance.now() - this.lastWake < 150) return;
      this.wake();
    }, { passive: true });
    this.root.addEventListener("focusin", () => this.wake());
    this.root.addEventListener("click", e => {
      const target = e.target as Element;
      const btn = target.closest<HTMLButtonElement>("button");
      if (e.detail > 0) this.root.focus({ preventScroll: true });
      this.wake();
      switch (btn?.dataset.act) {
        case "live": this.live.toggle(); break;
        case "live-sound": this.live.toggleMute(); break;
        case "close": this.close(); break;
        case "prev": this.show(this.index - 1); break;
        case "next": this.show(this.index + 1); break;
        case "fit": this.setZoom(1); break;
        case "larger": this.setZoom(this.zoom * 1.2); break;
        case "smaller": this.setZoom(this.zoom / 1.2); break;
        case "play": this.togglePlay(); break;
        case "sound": this.toggleMute(); break;
        case "fullscreen": this.toggleFullscreen(); break;
        default:
          if (target === this.stage && this.zoom <= 1) this.close();
          else if (target === this.player && this.zoom <= 1) this.togglePlay();
      }
    });
    this.seek.addEventListener("input", () => {
      const video = this.player;
      if (video && Number.isFinite(video.duration)) {
        this.seekTarget = this.seek.valueAsNumber / 10000 * video.duration;
        this.syncProgress();
        if (!this.seekRaf) this.seekRaf = requestAnimationFrame(() => this.flushSeek());
      }
    });
    this.seek.addEventListener("change", () => this.flushSeek());
    this.volume.addEventListener("input", () => {
      this.muted = false;
      this.syncVolume();
    });
    for (const slider of [this.seek, this.volume]) {
      slider.addEventListener("pointerup", () => this.root.focus({ preventScroll: true }));
    }
    this.stage.addEventListener("dblclick", e => {
      if (e.target !== this.media || !(this.media instanceof HTMLImageElement)) return;
      this.toggleActualSize(e.clientX, e.clientY);
    });
    this.stage.addEventListener("wheel", e => {
      e.preventDefault();
      this.wake();
      this.setZoom(this.zoom * (e.deltaY < 0 ? 1.12 : 1 / 1.12), e.clientX, e.clientY);
    }, { passive: false });

    this.stage.addEventListener("pointerdown", e => {
      if (e.button !== 0 || !this.stage.classList.contains("can-pan")) return;
      this.drag = { x: e.clientX - this.panX, y: e.clientY - this.panY, id: e.pointerId };
      // Capture only after movement so a second click can still reach the image.
      this.stage.classList.add("panning");
    });
    this.stage.addEventListener("pointermove", e => {
      if (e.pointerId !== this.drag?.id) return;
      if (!this.stage.hasPointerCapture(e.pointerId)) this.stage.setPointerCapture(e.pointerId);
      const { maxX, maxY } = this.panLimits();
      this.panX = clamp(e.clientX - this.drag.x, -maxX, maxX);
      this.panY = clamp(e.clientY - this.drag.y, -maxY, maxY);
      this.drag.x = e.clientX - this.panX;
      this.drag.y = e.clientY - this.panY;
      this.scheduleTransform();
    });
    window.addEventListener("pointerup", e => {
      if (this.drag && e.pointerId === this.drag.id) { this.stopDrag(); this.wake(); }
    });
    window.addEventListener("pointercancel", e => {
      if (this.drag && e.pointerId === this.drag.id) this.stopDrag();
    });
    this.stage.addEventListener("lostpointercapture", () => this.stopDrag());
    window.addEventListener("blur", () => {
      this.endHold();
      this.stopDrag();
    });
    new ResizeObserver(() => {
      this.measureLayout();
      this.applyTransform();
    }).observe(this.stage);
    document.addEventListener("fullscreenchange", () => {
      const full = document.fullscreenElement === this.root;
      updateButton(this.get('[data-act="fullscreen"]'), full ? "restore" : "fullscreen", full ? "退出全屏" : "全屏", "F");
      this.wake();
    });
    window.addEventListener("keydown", e => this.keyDown(e));
    window.addEventListener("keyup", e => {
      if (this.holdKey && this.holdKey === e.key.toLowerCase()) {
        if (!this.speeding) this.seekBy(this.options.seekSeconds);
        this.endHold();
      }
    });
  }

  private keyDown(e: KeyboardEvent): void {
    if (!this.isOpen() || e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return;
    this.wake();
    const key = e.key.toLowerCase();
    const isSpace = key === " " || e.code === "Space";
    if (key === "escape") {
      e.preventDefault();
      this.close();
      return;
    }
    if (e.target instanceof HTMLInputElement) return;
    if (e.target instanceof HTMLButtonElement && (isSpace || key === "enter")) return;
    const step = key === "pageup" || (!this.player && key === "arrowleft") ? -1 :
      key === "pagedown" || (!this.player && key === "arrowright") ? 1 : 0;
    if (step) {
      e.preventDefault();
      if (!e.repeat) this.show(this.index + step);
      return;
    }
    if (key === "+" || key === "=" || key === "-") {
      e.preventDefault();
      this.setZoom(this.zoom * (key === "-" ? 1 / 1.2 : 1.2));
      return;
    }
    if (e.repeat) return;
    if (isSpace) {
      if (this.quick) this.close(); else if (this.player) this.togglePlay(); else this.live.toggle();
      e.preventDefault();
      return;
    }
    switch (key) {
      case "l": this.live.toggle(); break;
      case "r": this.setZoom(1); break;
      case "1": this.toggleActualSize(); break;
      case "f": this.toggleFullscreen(); break;
      case "m": if (this.player) this.toggleMute(); else this.live.toggleMute(); break;
      case "c": if (this.player && this.status.hidden) this.controls.hidden = !this.controls.hidden; break;
      case "arrowleft": case "a": this.seekBy(-this.options.seekSeconds); break;
      case "arrowright": case "d":
        if (this.player && this.options.holdDoubleSpeed && !this.player.paused && !this.player.ended) {
          if (this.holdKey) return;
          this.holdKey = key;
          this.holdTimer = window.setTimeout(() => {
            if (!this.player || !this.holdKey || this.player.paused || this.player.ended) return;
            this.speeding = true;
            this.player.playbackRate = 2;
            this.get(".viewer-speed").hidden = false;
          }, 250);
        } else this.seekBy(this.options.seekSeconds);
        break;
      default: return;
    }
    e.preventDefault();
  }

  private endHold(): void {
    window.clearTimeout(this.holdTimer);
    if (this.player && this.speeding) this.player.playbackRate = 1;
    this.get(".viewer-speed").hidden = true;
    this.speeding = false;
    this.holdKey = "";
  }

  private stopDrag(): void {
    if (!this.drag) return;
    if (this.stage.hasPointerCapture(this.drag.id)) this.stage.releasePointerCapture(this.drag.id);
    this.drag = null;
    this.stage.classList.remove("panning");
  }

  private togglePlay(): void {
    const video = this.player;
    if (!video) return;
    if (video.paused) void video.play().catch(() => {
      if (video === this.player && !video.error) this.controls.hidden = false;
    });
    else video.pause();
  }

  private syncPlayButton(): void {
    const video = this.player;
    if (!video) return;
    const key = this.quick ? "" : "空格";
    const update = (btn: HTMLButtonElement) => {
      if (video.ended) updateButton(btn, "replay", "重播", key);
      else if (video.paused) updateButton(btn, "play", "播放", key);
      else updateButton(btn, "pause", "暂停", key);
    };
    update(this.playBtn);
    const audioButton = this.stage.querySelector<HTMLButtonElement>(".audio-track button");
    if (audioButton) update(audioButton);
  }

  private toggleMute(): void {
    if (this.volume.valueAsNumber === 0) {
      this.volume.value = "50";
      this.muted = false;
    } else this.muted = !this.muted;
    this.syncVolume();
  }

  private syncVolume(): void {
    if (!this.player) return;
    const level = this.volume.valueAsNumber;
    this.player.volume = level / 100;
    this.player.muted = this.muted;
    const silent = this.muted || !level;
    updateButton(this.muteBtn, silent ? "muted" : "sound", silent ? "取消静音" : "静音", "M");
    this.volume.style.setProperty("--played", level + "%");
    this.volume.title = this.muted ? "已静音" : level + "%";
    this.volume.setAttribute("aria-valuetext", this.volume.title);
  }

  private seekBy(delta: number): void {
    const video = this.player;
    if (!video || !Number.isFinite(video.duration)) return;
    this.seekTarget = clamp((this.seekTarget ?? video.currentTime) + delta, 0, video.duration);
    this.flushSeek();
    this.syncProgress();
  }

  private flushSeek(): void {
    cancelAnimationFrame(this.seekRaf);
    this.seekRaf = 0;
    const video = this.player;
    if (video && this.seekTarget !== undefined) video.currentTime = this.seekTarget;
    this.seekTarget = undefined;
  }

  private syncProgress(): void {
    const video = this.player;
    if (!video) return;
    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    const position = this.seekTarget ?? video.currentTime;
    const value = duration > 0 ? Math.round(position / duration * 10000) : 0;
    if (this.seek.valueAsNumber !== value) this.seek.valueAsNumber = value;
    this.seek.style.setProperty("--played", value / 100 + "%");
    const label = `${fmtTime(position)} / ${fmtTime(duration)}`;
    if (this.time.textContent !== label) {
      this.time.textContent = label;
      this.seek.setAttribute("aria-valuetext", label);
    }
  }

  private toggleFullscreen(): void {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    else void this.root.requestFullscreen().catch(() => {});
  }

  private measureLayout(): void {
    this.stageW = this.stage.clientWidth;
    this.stageH = this.stage.clientHeight;
    if (this.media) {
      this.mediaW = this.media.clientWidth;
      this.mediaH = this.media.clientHeight;
    }
  }

  private scheduleTransform(): void {
    if (this.transformRaf) return;
    this.transformRaf = requestAnimationFrame(() => {
      this.transformRaf = 0;
      this.applyTransform();
    });
  }

  private imageFitRatio(): number {
    const img = this.media;
    const w = this.mediaW || img?.clientWidth || 0;
    if (!(img instanceof HTMLImageElement) || !img.naturalWidth || !w) return 1;
    return w / img.naturalWidth;
  }

  private toggleActualSize(x?: number, y?: number): void {
    if (!(this.media instanceof HTMLImageElement)) return;
    const ratio = this.imageFitRatio();
    const reset = Math.abs(this.zoom * ratio - 1) < .005;
    this.setZoom(reset ? 1 : 1 / ratio, x, y, !reset);
  }

  private setZoom(next: number, x = innerWidth / 2, y = innerHeight / 2, actual = false): void {
    if (this.media instanceof HTMLAudioElement) next = 1;
    this.actualSize = actual;
    const scale = actual ? next : Math.abs(next - 1) < .04 ? 1 : clamp(next, .1, Math.max(8, 1 / this.imageFitRatio()));
    const ratio = scale / this.zoom;
    // Preserve the point under the cursor while zooming; never lose the media off-screen.
    this.panX = scale <= 1 ? 0 : this.panX * ratio + (x - innerWidth / 2) * (1 - ratio);
    this.panY = scale <= 1 ? 0 : this.panY * ratio + (y - innerHeight / 2) * (1 - ratio);
    this.zoom = scale;
    this.scheduleTransform();
  }

  private applyTransform(): void {
    if (!this.media) return;
    const ratio = this.imageFitRatio();
    if (this.actualSize) this.zoom = 1 / ratio;
    const percent = Math.round(this.zoom * ratio * 100);
    this.zoomEl.textContent = percent ? percent + "%" : "<1%";
    this.zoomEl.title = this.player ? "适应窗口 (R)" : "适应窗口 (R) · 双击图片切换原始大小 (1)";
    const { maxX, maxY } = this.panLimits();
    this.panX = clamp(this.panX, -maxX, maxX);
    this.panY = clamp(this.panY, -maxY, maxY);
    this.stage.classList.toggle("can-pan", maxX > 0 || maxY > 0);
    this.media.style.transform = `translate3d(${this.panX}px,${this.panY}px,0) scale(${this.zoom})`;
    this.live.sync();
  }

  private panLimits(): { maxX: number; maxY: number } {
    if (!this.media) return { maxX: 0, maxY: 0 };
    let width = this.mediaW || this.media.clientWidth;
    let height = this.mediaH || this.media.clientHeight;
    const stageW = this.stageW || this.stage.clientWidth;
    const stageH = this.stageH || this.stage.clientHeight;
    const video = this.player;
    if (video instanceof HTMLVideoElement && video.videoWidth && video.videoHeight) {
      const fit = Math.min(width / video.videoWidth, height / video.videoHeight);
      width = fit * video.videoWidth;
      height = fit * video.videoHeight;
    }
    return {
      maxX: Math.max(0, (width * this.zoom - stageW) / 2),
      maxY: Math.max(0, (height * this.zoom - stageH) / 2),
    };
  }
}
