import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { embeddedClip, motionPhoto, validCompanion, type Clip, type Motion, type Source } from "./motion";
import { DEFAULT_OPTIONS, type MediaItem, type MediaKind, type PlaybackOptions, type ScanResult } from "./types";

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function mediaUrl(item: MediaItem): string {
  if (item.objectUrl) return item.objectUrl;
  // A browser library can contain thousands of files. Materialize only the
  // sources a visible row, the inspector or the viewer actually consumes.
  if (item.file) return item.objectUrl = URL.createObjectURL(item.file);
  if (isTauriRuntime()) return convertFileSrc(item.path);
  return item.path;
}

export async function scanDirectory(folder: string): Promise<ScanResult> {
  if (!isTauriRuntime()) {
    return {
      items: [],
      skipped: 0,
      truncated: false,
      error: "浏览器预览模式请点击「打开文件夹」或拖入本地文件。",
    };
  }
  const result = await invoke<Omit<ScanResult, "items"> & {
    prefix: string;
    items: [string, MediaKind, number][];
  }>("scan_directory", { folder });
  const { prefix, items, ...status } = result;
  return { ...status, items: items.map(([name, kind, bytes]) => ({ path: prefix + name, name, kind, bytes })) };
}

export async function probeMediaFile(path: string): Promise<MediaItem | null> {
  if (!isTauriRuntime()) return null;
  return invoke<MediaItem | null>("probe_media_file", { path });
}

export async function pickFolder(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const selected = await open({ directory: true, multiple: false, title: "选择媒体文件夹" });
  return typeof selected === "string" ? selected : null;
}

export async function pickFile(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const selected = await open({ directory: false, multiple: false, title: "选择图片、视频或音频" });
  return typeof selected === "string" ? selected : null;
}

const VALID_STYLES = new Set(["workbench", "compact", "cinema"]);
const VALID_THEMES = new Set(["mist-cyan", "linen-ivory", "night-indigo", "basalt-gray", "sunset-amber", "plum-purple"]);

function normalizeOptions(raw: unknown): PlaybackOptions {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...DEFAULT_OPTIONS };
  const obj = raw as Record<string, unknown>;
  const seek = typeof obj.seekSeconds === "number" && Number.isFinite(obj.seekSeconds)
    ? Math.min(120, Math.max(0.1, obj.seekSeconds))
    : DEFAULT_OPTIONS.seekSeconds;
  const style = typeof obj.uiStyle === "string" && VALID_STYLES.has(obj.uiStyle)
    ? (obj.uiStyle as PlaybackOptions["uiStyle"])
    : DEFAULT_OPTIONS.uiStyle;
  const theme = typeof obj.themePreset === "string" && VALID_THEMES.has(obj.themePreset)
    ? (obj.themePreset as PlaybackOptions["themePreset"])
    : DEFAULT_OPTIONS.themePreset;
  return {
    seekSeconds: seek,
    holdDoubleSpeed: typeof obj.holdDoubleSpeed === "boolean" ? obj.holdDoubleSpeed : DEFAULT_OPTIONS.holdDoubleSpeed,
    showPreviewControls: typeof obj.showPreviewControls === "boolean" ? obj.showPreviewControls : DEFAULT_OPTIONS.showPreviewControls,
    explorerPreviewEnabled: typeof obj.explorerPreviewEnabled === "boolean" ? obj.explorerPreviewEnabled : DEFAULT_OPTIONS.explorerPreviewEnabled,
    experimentalUiEnabled: typeof obj.experimentalUiEnabled === "boolean" ? obj.experimentalUiEnabled : DEFAULT_OPTIONS.experimentalUiEnabled,
    uiStyle: style,
    experimentalThemeEnabled: typeof obj.experimentalThemeEnabled === "boolean" ? obj.experimentalThemeEnabled : DEFAULT_OPTIONS.experimentalThemeEnabled,
    themePreset: theme,
  };
}

export async function loadSettings(): Promise<PlaybackOptions> {
  if (isTauriRuntime()) return invoke<PlaybackOptions>("load_settings_cmd");
  const raw = localStorage.getItem("potplayer-next-options");
  if (!raw) return { ...DEFAULT_OPTIONS };
  try {
    return normalizeOptions(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_OPTIONS };
  }
}

export async function saveSettings(patch: Partial<PlaybackOptions>): Promise<PlaybackOptions> {
  if (!isTauriRuntime()) {
    const next = { ...await loadSettings(), ...patch };
    localStorage.setItem("potplayer-next-options", JSON.stringify(next));
    return next;
  }
  const saved = await invoke<PlaybackOptions>("save_settings_cmd", { patch });
  if (patch.explorerPreviewEnabled !== undefined) {
    try { await invoke("configure_preview", { enabled: saved.explorerPreviewEnabled }); }
    catch (error) {
      await invoke("save_settings_cmd", { patch: { explorerPreviewEnabled: !saved.explorerPreviewEnabled } });
      throw error;
    }
  }
  return saved;
}

export const openDefaultApps = () => invoke<void>("open_default_apps");
export type Launch = {
  path: string | null;
  quick: boolean;
  item: MediaItem | null;
  error: string | null;
  smokeMotion: boolean;
  smokeMedia: boolean;
};
let smokeMedia = false;
export async function getLaunch(): Promise<Launch> {
  const launch = await invoke<Launch>("get_launch");
  smokeMedia = launch.smokeMedia;
  return launch;
}
export const reveal = () => invoke<void>("reveal");
export const closeViewer = () => invoke<void>("close_viewer");
export const setPreviewMode = (enabled: boolean) =>
  isTauriRuntime() ? invoke<void>("set_preview_mode", { enabled }) : Promise.resolve();

export async function decodeImageData(path: string, size: "thumbnail" | "inspector" | "viewer") {
  const raw = await invoke<ArrayBuffer | number[]>("decode_image", { path, size });
  const bytes = raw instanceof ArrayBuffer
    ? new Uint8Array(raw)
    : ArrayBuffer.isView(raw)
      ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
      : new Uint8Array(raw);
  if (bytes.byteLength < 8) throw new Error("解码结果无效");
  const info = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = info.getUint32(0, true);
  const height = info.getUint32(4, true);
  const url = URL.createObjectURL(new Blob([new Uint8Array(bytes.buffer as ArrayBuffer, bytes.byteOffset + 8, bytes.byteLength - 8)], { type: "image/png" }));
  return { url, width, height, dims: width + " × " + height };
}

export async function decodeImage(path: string): Promise<string> {
  const { url } = await decodeImageData(path, "viewer");
  return url;
}

function source(item: MediaItem): Source {
  return {
    size: item.bytes,
    async read(offset, length) {
      if (item.file) return new Uint8Array(await item.file.slice(offset, offset + length).arrayBuffer());
      const bytes = await invoke<ArrayBuffer | number[]>("read_motion_range", { path: item.path, offset, length });
      return new Uint8Array(bytes);
    },
  };
}

async function detectMotion(item: MediaItem): Promise<Motion | null> {
  const clip = await embeddedClip(source(item)).catch(() => null);
  if (clip) return { clip };
  const base = item.path.slice(0, item.path.lastIndexOf("."));
  const candidates = item.companions ?? (isTauriRuntime()
    ? await Promise.all([".mov", ".mp4"].map(ext => probeMediaFile(base + ext).catch(() => null)))
    : []);
  for (const companion of candidates) {
    if (companion && await validCompanion(source(companion)).catch(() => false)) return { companion };
  }
  return null;
}

const motions = new WeakMap<MediaItem, Promise<Motion | null>>();
export function findMotion(item: MediaItem): Promise<Motion | null> {
  if (!motionPhoto.test(item.name)) return Promise.resolve(null);
  let pending = motions.get(item);
  if (!pending) {
    pending = detectMotion(item);
    motions.set(item, pending);
  }
  return pending;
}

export async function prepareVideo(path: string, id: number, clip?: Clip, transcode = false): Promise<string> {
  return convertFileSrc(await invoke<string>("prepare_video", { path, id, clip, transcode }));
}

export function releaseVideo(id: number): void {
  void invoke("release_video", { id }).catch(console.error);
}

export function reportFrame(path: string, width: number, height: number, quick: boolean, fallback: boolean, audioTime?: number): void {
  if (smokeMedia) void invoke("media_ready", { path, dimensions: [width, height], quick, fallback, audioTime }).catch(console.error);
}
