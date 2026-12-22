export type MediaKind = "image" | "video" | "audio";
export type FilterKind = "all" | MediaKind;
export type UiStyle = "workbench" | "compact" | "cinema";

export interface MediaItem {
  path: string;
  name: string;
  kind: MediaKind;
  bytes: number;
  /** Optional object URL when running in pure-browser fallback mode */
  objectUrl?: string;
  file?: File;
  /** Undefined for a standalone open; [] means no matching sibling in the library. */
  companions?: readonly MediaItem[];
}

export interface ScanResult {
  items: MediaItem[];
  skipped: number;
  truncated: boolean;
  error: string | null;
}

export interface PlaybackOptions {
  seekSeconds: number;
  holdDoubleSpeed: boolean;
  showPreviewControls: boolean;
  explorerPreviewEnabled: boolean;
  experimentalUiEnabled: boolean;
  uiStyle: UiStyle;
  experimentalThemeEnabled: boolean;
  themePreset: string;
}

export interface ThemePreset {
  id: string;
  name: string;
}

export const THEME_PRESETS: readonly ThemePreset[] = [
  { id: "mist-cyan", name: "雾岚青" },
  { id: "linen-ivory", name: "亚麻白" },
  { id: "night-indigo", name: "星夜蓝" },
  { id: "basalt-gray", name: "玄岩灰" },
  { id: "sunset-amber", name: "暮霞金" },
  { id: "plum-purple", name: "梅影紫" },
];

export const DEFAULT_OPTIONS: PlaybackOptions = {
  seekSeconds: 1.5,
  holdDoubleSpeed: true,
  showPreviewControls: false,
  explorerPreviewEnabled: true,
  experimentalUiEnabled: false,
  uiStyle: "workbench",
  experimentalThemeEnabled: false,
  themePreset: "mist-cyan",
};
