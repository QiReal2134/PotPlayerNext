import { windowRange } from "./logic";
import type { MediaItem, UiStyle } from "./types";

type Style = UiStyle | "standard";

/** Keep rows keyed by file identity, even when filtering changes their indices.
 * Geometry matches the list/grid gaps and the pane padding in app.css. */
export class LibraryWindow {
  private readonly container = document.createElement("div");
  private items: readonly MediaItem[] = [];
  private rows = new Map<MediaItem, HTMLElement>();
  private style: Style = "standard";
  private selected?: MediaItem;
  private start = 0;
  private end = 0;
  private stride = 76;
  private height = 0;
  private dirty = false;
  private frame = 0;
  private columns = 1;

  constructor(
    private readonly pane: HTMLElement,
    private readonly create: (item: MediaItem, cinema: boolean) => HTMLElement,
    private readonly dispose: (row: HTMLElement, item: MediaItem) => void,
    private readonly onChange: (visible: readonly MediaItem[]) => void,
  ) {
    const schedule = () => {
      if (this.frame || !this.items.length) return;
      this.frame = requestAnimationFrame(() => {
        this.frame = 0;
        this.refresh();
      });
    };
    pane.addEventListener("scroll", schedule, { passive: true });
    new ResizeObserver(schedule).observe(pane);
  }

  get cols(): number { return this.columns; }
  get pageSize(): number { return Math.max(1, Math.floor(this.height / this.stride)) * this.columns; }

  render(items: readonly MediaItem[], style: Style, index: number | null): void {
    const cinema = style === "cinema";
    if (!items.length || cinema !== (this.style === "cinema")) {
      for (const [item, row] of this.rows) this.dispose(row, item);
      this.rows.clear();
      this.container.replaceChildren();
    }
    this.style = style;
    this.items = items;
    this.selected = index === null ? undefined : items[index];
    this.dirty = true;
    if (!items.length) {
      this.pane.removeAttribute("aria-activedescendant");
      this.pane.removeAttribute("role");
      this.pane.tabIndex = -1;
      return;
    }
    this.pane.tabIndex = 0;
    this.pane.setAttribute("role", "listbox");
    this.container.className = cinema ? "media-grid" : style === "compact" ? "media-list compact" : "media-list";
    if (!this.container.isConnected) this.pane.replaceChildren(this.container);
    this.refresh(index ?? 0);
  }

  select(index: number, scroll: boolean): void {
    const item = this.items[index];
    if (!item) return;
    // Read scroll position before changing row styles. Avoid scrollIntoView
    // forcing layout (and scrolling unrelated ancestors) on every key repeat.
    if (scroll) {
      const top = Math.floor(index / this.columns) * this.stride;
      const bottom = top + this.stride + 20;
      const scrollTop = this.pane.scrollTop;
      if (top < scrollTop) this.pane.scrollTop = top;
      else if (bottom > scrollTop + this.height) this.pane.scrollTop = bottom - this.height;
    }
    if (this.selected !== item) {
      if (this.selected) this.mark(this.rows.get(this.selected), false);
      this.selected = item;
    }
    const active = this.rows.get(item);
    if (!active) this.refresh();
    else {
      this.mark(active, true);
      this.pane.setAttribute("aria-activedescendant", active.id);
    }
  }

  private mark(row: HTMLElement | undefined, selected: boolean): void {
    if (!row || row.ariaSelected === String(selected)) return;
    row.classList.toggle("selected", selected);
    row.ariaSelected = String(selected);
  }

  private refresh(center?: number): void {
    const { pane, container, items } = this;
    if (!items.length) return;
    const width = pane.clientWidth;
    const height = this.height = pane.clientHeight;
    if (!width || !height) return;
    const cinema = this.style === "cinema";
    const cols = cinema ? Math.max(1, Math.floor((width + 6) / 181)) : 1;
    const card = (width - (cols - 1) * 6) / cols;
    const stride = cinema ? Math.ceil((card - 12) * 10 / 16) + 78 : this.style === "compact" ? 46 : 76;
    const resized = stride !== this.stride || cols !== this.columns;
    let scroll = pane.scrollTop;
    if (center !== undefined) {
      scroll = Math.max(0, Math.floor(center / cols) * stride - Math.floor((height - stride) / 2));
    } else if (resized) {
      // Preserve the first visible file as the grid reflows.
      const anchor = Math.floor(scroll / this.stride) * this.columns;
      scroll = Math.floor(anchor / cols) * stride;
    }
    this.stride = stride;
    this.columns = cols;
    const maxScroll = Math.ceil(items.length / cols) * stride + 20 - (cinema ? 12 : 2) - height;
    scroll = Math.max(0, Math.min(maxScroll, scroll));
    const range = windowRange(items.length, cols, stride, height, scroll);
    if (!this.dirty && !resized && range.start === this.start && range.end === this.end) return;
    if (resized || this.dirty) {
      container.style.gridAutoRows = (stride - (cinema ? 12 : 2)) + "px";
      container.style.gridTemplateColumns = "repeat(" + cols + ", minmax(0, 1fr))";
    }
    this.start = range.start;
    this.end = range.end;
    this.dirty = false;
    container.style.paddingBlock = range.before + "px " + range.after + "px";
    const next = new Map<MediaItem, HTMLElement>();
    for (let i = range.start; i < range.end; ++i) {
      const item = items[i];
      const row = this.rows.get(item) ?? this.create(item, cinema);
      if (row.dataset.idx !== String(i)) {
        row.dataset.idx = String(i);
        row.id = "media-" + i;
        row.ariaPosInSet = String(i + 1);
      }
      if (row.ariaSetSize !== String(items.length)) row.ariaSetSize = String(items.length);
      this.mark(row, this.selected === item);
      next.set(item, row);
    }
    for (const [item, row] of this.rows) {
      if (!next.has(item)) {
        this.dispose(row, item);
        row.remove();
      }
    }
    this.rows = next;
    let before = container.firstElementChild;
    for (const row of next.values()) {
      if (before !== row) container.insertBefore(row, before);
      else before = row.nextElementSibling;
    }
    const active = this.selected && next.get(this.selected);
    if (active) pane.setAttribute("aria-activedescendant", active.id);
    else pane.removeAttribute("aria-activedescendant");
    if (center !== undefined || resized) pane.scrollTop = scroll;
    const first = Math.max(0, Math.floor((scroll - 10) / stride));
    const last = Math.ceil((scroll + height) / stride);
    this.onChange(items.slice(first * cols, last * cols));
  }
}
