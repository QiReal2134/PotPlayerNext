import type { MediaItem, PlaybackOptions, UiStyle } from "./types";

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

export function fmtTime(seconds: number): string {
  const s = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  const two = (n: number) => String(n).padStart(2, "0");
  const hours = Math.floor(s / 3600);
  return `${hours ? hours + ":" : ""}${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
}

export function effectiveStyle(options: PlaybackOptions): UiStyle | "standard" {
  return options.experimentalUiEnabled ? options.uiStyle : "standard";
}

export function itemIndex(items: readonly MediaItem[], item: MediaItem): number {
  const index = items.indexOf(item);
  if (index >= 0 || item.file || item.objectUrl) return index;
  return items.findIndex(entry => entry.path === item.path);
}

// Route only measured JPEGs through the original asset. One 16 MP RGBA
// surface is already ~61 MiB, regardless of the size of the compressed file.
export function useOriginalJpeg(item: MediaItem, width: number, height: number): boolean {
  return item.bytes > 0 && item.bytes <= (8 << 20) && width > 0 && height > 0 &&
    width * height <= 16_000_000 && Math.max(width, height) <= 8192 &&
    /\.(?:jpe?g|jpe|jfif)$/i.test(item.name);
}

export function windowRange(total: number, cols: number, row: number, height: number, scroll: number) {
  const rows = Math.ceil(total / cols);
  scroll = Math.max(0, Math.min(scroll, rows * row - height));
  const first = Math.max(0, Math.min(rows - 1, Math.floor(scroll / row)) - 3);
  const end = Math.min(rows, Math.ceil((scroll + height) / row) + 3);
  return { start: first * cols, end: Math.min(total, end * cols),
    before: first * row, after: (rows - end) * row };
}

type Patch = Partial<PlaybackOptions>;

// Apply pending changes locally so rapid clicks use the latest value. Persist only
// patches; failed operations roll back without discarding later independent edits.
export class SettingsQueue {
  private pending: Patch[] = [];
  private committed: PlaybackOptions;
  private save: (change: Patch) => Promise<PlaybackOptions>;
  private render: (value: PlaybackOptions) => void;
  private fail: (error: unknown) => void;

  constructor(initial: PlaybackOptions, save: (change: Patch) => Promise<PlaybackOptions>,
      render: (value: PlaybackOptions) => void, fail: (error: unknown) => void) {
    this.committed = initial;
    this.save = save;
    this.render = render;
    this.fail = fail;
  }

  push(change: Patch): void {
    this.pending.push(change);
    this.refresh();
    if (this.pending.length === 1) void this.flush();
  }

  private refresh(): void {
    this.render(Object.assign({}, this.committed, ...this.pending));
  }

  private async flush(): Promise<void> {
    while (this.pending.length) {
      try { this.committed = await this.save(this.pending[0]); }
      catch (error) { this.fail(error); }
      this.pending.shift();
      this.refresh();
    }
  }
}
