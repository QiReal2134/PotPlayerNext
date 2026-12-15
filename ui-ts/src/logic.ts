import type { MediaItem, PlaybackOptions, UiStyle } from "./types";

export function effectiveStyle(options: PlaybackOptions): UiStyle | "standard" {
  return options.experimentalUiEnabled ? options.uiStyle : "standard";
}

export function itemIndex(items: readonly MediaItem[], item: MediaItem): number {
  const index = items.indexOf(item);
  if (index >= 0 || item.objectUrl) return index;
  return items.findIndex(entry => entry.path === item.path);
}

export function windowRange(total: number, cols: number, row: number, height: number, scroll: number) {
  const rows = Math.ceil(total / cols);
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
