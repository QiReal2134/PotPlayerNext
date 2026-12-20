import "./styles/tokens.css";
import "./styles/app.css";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
  getLaunch, reveal, closeViewer, decodeImageData, findMotion,
  isTauriRuntime,
  loadSettings,
  mediaUrl,
  openDefaultApps,
  pickFile,
  pickFolder,
  probeMediaFile,
  saveSettings,
  scanDirectory,
} from "./bridge";
import { mediaAccept, mediaKind } from "./formats";
import { effectiveStyle, itemIndex, SettingsQueue, windowRange } from "./logic";
import { fmtTime, PreviewController } from "./preview";
import { indexCompanions, motionPhoto } from "./motion";
import { liveMark } from "./live";
import { Inspector } from "./inspector";
import {
  DEFAULT_OPTIONS,
  THEME_PRESETS,
  type FilterKind,
  type MediaItem,
  type PlaybackOptions,
  type UiStyle,
} from "./types";

const LOGO_SVG = '<img class="brand-icon" src="/icon.svg" width="24" height="24" alt="" />';

// One stroke weight for navigation, toolbar and playback controls.
const icons = {
  folder: '<path d="M3 7V5.8A1.8 1.8 0 0 1 4.8 4h4l2.4 2.5h8A1.8 1.8 0 0 1 21 8.3v9.9a1.8 1.8 0 0 1-1.8 1.8H4.8A1.8 1.8 0 0 1 3 18.2Z"/><path d="M3 10h18"/>',
  file: '<path d="M14 3H6.5A1.5 1.5 0 0 0 5 4.5v15A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5V8zM14 3v5h5"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.8"/><path d="m16 16 5 5"/>',
  all: '<rect x="3" y="3" width="7" height="7" rx="1.6"/><rect x="14" y="3" width="7" height="7" rx="1.6"/><rect x="3" y="14" width="7" height="7" rx="1.6"/><rect x="14" y="14" width="7" height="7" rx="1.6"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="9.5" r="1.5"/><path d="m4 18 5-5 3 3 5-6 4 5"/>',
  audio: '<path d="M9 17V6l11-2v11M9 10l11-2"/><ellipse cx="6" cy="17.5" rx="3" ry="2.5"/><ellipse cx="17" cy="15.5" rx="3" ry="2.5"/>',
  video: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="m10 9 5 3-5 3z"/>',
  settings: '<path d="m10 2.8 4 0 .6 2.3 2 .9 2.1-1.1 2.1 3.5-1.8 1.8v3.6l1.8 1.8-2.1 3.5-2.1-1.1-2 .9-.6 2.3h-4l-.6-2.3-2-.9-2.1 1.1-2.1-3.5L5 13.8v-3.6L3.2 8.4l2.1-3.5L7.4 6l2-.9z"/><circle cx="12" cy="12" r="3.3"/>',
  path: '<path d="m8 7 5 5-5 5M15 17h5M4 7v10"/>',
  standard: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16M6 8h3m-3 4h3m-3 4h3"/>',
  expand: '<path d="M8 4H4v4m12-4h4v4m0 8v4h-4M8 20H4v-4"/>',
  workbench: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16M12 9h6m-6 5h6"/>',
  compact: '<path d="M4 6h1m4 0h11M4 12h1m4 0h11M4 18h1m4 0h11"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
};
function icon(name: keyof typeof icons, size = 18): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`;
}

const categories = { all: "全部媒体", image: "图片", video: "视频", audio: "音频" } as const;
const layouts = { standard: "标准列表", workbench: "工作台", compact: "紧凑列表", cinema: "影院网格" } as const;

function layoutIcon(style: keyof typeof layouts): string {
  return icon(style === "cinema" ? "all" : style, 19);
}

class PotPlayerApp {
  private readonly root: HTMLElement;
  private options: PlaybackOptions = { ...DEFAULT_OPTIONS };
  private currentFolder: string | null = null;
  private allItems: MediaItem[] = [];
  private lowerNames: string[] = [];
  private counts: Record<FilterKind, number> = { all: 0, image: 0, video: 0, audio: 0 };
  private allTotalBytes = 0;
  private filtered: MediaItem[] = [];
  private filteredTotalBytes = 0;
  private filterKind: FilterKind = "all";
  private searchQuery = "";
  private selectedIndex: number | null = null;
  private settingsOpen = false;
  private notice: string | null = null;
  private truncated = false;

  private request = 0;
  private standalone = false;
  private quickWindow = false;
  private settings?: SettingsQueue;
  private refreshWindow?: (index?: number) => void;
  private refreshRaf = 0;
  private currentCols = 1;
  private searchTimer?: number;
  private readonly thumbQueue = new Map<HTMLImageElement, () => Promise<void>>();
  private readonly motionQueue = new Map<HTMLElement, MediaItem>();
  private probing = 0;
  private readonly thumbCache = new Map<string, { url: string; dims: string }>();
  private readonly thumbInFlight = new Map<string, Promise<{ url: string; dims: string }>>();
  private listGen = 0;
  private readonly maxDecode = Math.min(6, Math.max(2, typeof navigator !== "undefined" ? (navigator.hardwareConcurrency || 4) : 4));
  private decoding = 0;
  private paneEl!: HTMLElement;
  private shellEl!: HTMLElement;
  private footerStatusEl!: HTMLElement;
  private noticeBarEl!: HTMLElement;
  private noticeTextEl!: HTMLElement;
  private saveErrorEl!: HTMLElement;
  private readonly thumbnails = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const video = entry.target as HTMLVideoElement;
      if (!video.isConnected) continue;
      if (entry.isIntersecting) {
        if (!video.hasAttribute("src")) video.src = video.dataset.src!;
      } else if (video.hasAttribute("src")) {
        video.removeAttribute("src");
        video.load();
      }
    }
  }, { rootMargin: "120px" });

  private preview!: PreviewController;
  private inspector!: Inspector;
  private readonly wide = window.matchMedia("(min-width: 900px)");
  private browserFolderInput!: HTMLInputElement;
  private browserFileInput!: HTMLInputElement;

  constructor(root: HTMLElement) {
    this.root = root;
    this.setupThemeListener();
    this.mountShell();
    this.preview = new PreviewController(document.body, this.options, () => this.standalone, item => {
      const index = this.filtered.indexOf(item);
      if (index >= 0) this.selectItem(index);
      this.focusPane();
    });
    this.bindGlobalEvents();
    void this.init().catch(error => this.notify(String(error))).finally(() => {
      if (isTauriRuntime()) void reveal();
    });
  }

  private setupThemeListener(): void {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = (dark: boolean) => {
      document.documentElement.dataset.theme = dark ? "dark" : "light";
    };
    apply(mq.matches);
    mq.addEventListener("change", (e) => apply(e.matches));
  }

  private async init(): Promise<void> {
    const tauri = isTauriRuntime();
    if (tauri) {
      // Register drag-drop asynchronously so it never blocks startup or quick preview.
      void getCurrentWebview().onDragDropEvent((event) => {
        if (this.settingsOpen) return;
        if (event.payload.type === "over") {
          this.paneEl.classList.add("drag-over");
        } else if (event.payload.type === "leave") {
          this.paneEl.classList.remove("drag-over");
        } else if (event.payload.type === "drop") {
          this.paneEl.classList.remove("drag-over");
          const paths = event.payload.paths;
          const first = paths.find(path => motionPhoto.test(path)) ?? paths[0];
          if (first) {
            if (this.quickWindow) {
              void this.openPath(first, true, true);
              return;
            }
            const wasStandalone = this.standalone;
            this.standalone = false;
            if (this.preview.isOpen()) this.preview.close();
            if (wasStandalone) this.renderAll();
            void this.openPath(first);
          }
        }
      }).catch(() => { /* ignore outside tauri */ });
    }

    // Fetch settings and launch request in parallel to eliminate serial IPC waterfall.
    const [settingsRes, launchRes] = await Promise.allSettled([
      loadSettings(),
      tauri ? getLaunch() : Promise.resolve({ path: null, quick: false }),
    ]);

    if (settingsRes.status === "fulfilled") {
      this.options = settingsRes.value;
    } else {
      this.notify("设置读取失败：" + String(settingsRes.reason));
    }

    this.settings = new SettingsQueue(this.options, saveSettings, next => {
      const layoutChanged = effectiveStyle(next) !== effectiveStyle(this.options);
      this.options = next;
      this.preview.updateOptions(next);
      this.applyAppearance();
      if (layoutChanged) this.renderAll();
      else this.renderSettings();
    }, error => this.notify("设置未保存：" + String(error)));
    this.preview.updateOptions(this.options);
    this.applyAppearance();

    const initial = launchRes.status === "fulfilled" ? launchRes.value : { path: null, quick: false };
    this.quickWindow = initial.quick;
    this.preview.smokeMotion = "smokeMotion" in initial && initial.smokeMotion === true;
    if (initial.path && !this.request) {
      if (!initial.quick) this.renderAll();
      await this.openPath(initial.path, initial.quick, true);
    } else {
      this.renderAll();
    }
  }

  private mountShell(): void {
    this.root.innerHTML = `
      <div class="shell is-empty" id="shell">
        <aside class="sidebar" aria-label="媒体库导航">
          <div class="brand">${LOGO_SVG} PotPlayerNext</div>
          <nav aria-label="媒体分类">
            ${(Object.keys(categories) as FilterKind[]).map(k => `
              <button type="button" class="nav-item" data-kind="${k}">
                ${icon(k)}${categories[k]}<span class="nav-count tabular" data-count="${k}"></span>
              </button>`).join("")}
          </nav>
          <div class="sidebar-actions">
            <button class="nav-item" data-open="folder" title="打开文件夹 (Ctrl+Shift+O)">${icon("folder")}打开文件夹</button>
            <button class="nav-item" data-open="file" title="打开文件 (Ctrl+O)">${icon("file")}打开文件</button>
          </div>
        </aside>
        <main class="main">
          <header class="header">
            <div class="home-only brand">${LOGO_SVG} PotPlayerNext</div>
            <div class="home-only home-actions">
              <button class="btn btn-primary" data-open="file" title="打开文件 (Ctrl+O)" aria-keyshortcuts="Control+O">
                ${icon("file", 19)}打开文件<kbd>Ctrl+O</kbd>
              </button>
              <button class="btn" data-open="folder" title="打开文件夹 (Ctrl+Shift+O)" aria-keyshortcuts="Control+Shift+O">
                ${icon("folder", 19)}打开文件夹<kbd>Ctrl+Shift+O</kbd>
              </button>
            </div>
            <h1 class="library-only" id="header-title"></h1>
            <div class="header-actions">
              <div class="inline-open library-only">
                <button class="icon-btn" data-open="folder" title="打开文件夹" aria-label="打开文件夹">${icon("folder")}</button>
                <button class="icon-btn" data-open="file" title="打开文件" aria-label="打开文件">${icon("file")}</button>
              </div>
              <button class="icon-btn" id="btn-path" aria-label="输入路径" title="输入路径 (Ctrl+L)" aria-expanded="false" aria-controls="path-bar" ${isTauriRuntime() ? "" : "hidden"}>${icon("path")}</button>
              <label class="layout-select library-only" title="切换视图">
                <span id="view-icon"></span>${icon("down", 13)}
                <select id="btn-style" aria-label="切换视图">
                  ${Object.entries(layouts).map(([key, label]) => `<option value="${key}">${label}</option>`).join("")}
                </select>
              </label>
              <button class="icon-btn" id="btn-settings" title="设置" aria-label="设置" aria-expanded="false" aria-controls="settings-drawer">${icon("settings", 20)}<span class="home-only">设置</span></button>
            </div>
          </header>
          <div class="toolbar library-only">
            <div class="filter-tabs" role="group" aria-label="媒体分类">
              ${(Object.keys(categories) as FilterKind[]).map(k => `
                <button type="button" data-kind="${k}">${k === "all" ? "全部" : categories[k]}</button>`).join("")}
            </div>
            <select class="filter-select" id="filter-select" aria-label="媒体分类">
              ${Object.entries(categories).map(([key, label]) => `<option value="${key}">${label}</option>`).join("")}
            </select>
            <label class="field">${icon("search", 16)}
              <input id="input-search" type="search" placeholder="搜索文件名" title="搜索文件名 (Ctrl+F)" aria-label="搜索文件名" />
            </label>
          </div>
          <div id="path-bar" hidden>
            <label class="field">${icon("folder", 16)}
              <input id="input-path" type="text" placeholder="输入文件或文件夹路径，按回车打开" aria-label="媒体路径" />
            </label>
            <button id="path-close" class="icon-btn" aria-label="收起路径栏">${icon("close")}</button>
          </div>
          <div class="notice" id="notice-bar" style="display:none" role="status">
            <span id="notice-text"></span>
            <button type="button" id="notice-close" aria-label="关闭提示">×</button>
          </div>

          <div class="workspace">
            <section class="pane" id="media-pane" tabindex="0" aria-label="媒体列表"></section>
            <aside class="inspector" aria-label="所选媒体预览" hidden>
              <button class="inspect-stage" title="打开所选文件"></button>
              <div class="inspect-caption">
                <span class="row-name"></span>
                <button class="btn">${icon("expand", 17)}打开</button>
              </div>
            </aside>
          </div>

          <footer class="footer library-only">
            <span class="tabular" id="footer-status" role="status"></span>
            <span class="footer-hints">空格预览　　L 播放实况　　双击打开</span>
          </footer>
        </main>
      </div>

      <dialog class="drawer" id="settings-drawer" aria-label="设置">
        <div class="drawer-head">
          <h2>设置</h2>
          <button type="button" class="icon-btn" id="drawer-close" aria-label="关闭设置">${icon("close")}</button>
        </div>

        <div class="drawer-group">
          <div class="section-label">播放控制</div>
          <div class="setting-row">
            <span>快进 / 后退</span>
            <div class="stepper">
              <button type="button" class="btn" id="seek-minus" aria-label="减少步长">−</button>
              <span class="tabular"><span id="val-seek" aria-live="polite">1.5</span> 秒</span>
              <button type="button" class="btn" id="seek-plus" aria-label="增加步长">+</button>
            </div>
          </div>
          <div class="setting-row">
            <span>长按 → 或 D 以 2 倍速播放</span>
            <button type="button" class="switch" role="switch" aria-label="长按使用 2 倍速" id="sw-hold" aria-checked="true"></button>
          </div>
          <div class="setting-row">
            <span>预览时显示播放控件</span>
            <button type="button" class="switch" role="switch" aria-label="预览时显示播放控件" id="sw-ctrl" aria-checked="false"></button>
          </div>
        </div>

        <div class="drawer-divider"></div>

        <div class="drawer-group">
          <div class="section-label">布局与外观</div>
          <div class="chip-grid" id="style-chips">
            ${(Object.keys(layouts) as (keyof typeof layouts)[]).map(style =>
              `<button type="button" class="chip" data-style="${style}">${layoutIcon(style)}${layouts[style]}</button>`
            ).join("")}
          </div>
          <div class="setting-row">
            <span>界面色调</span>
            <button type="button" class="switch" role="switch" aria-label="界面色调" id="sw-tex" aria-checked="true"></button>
          </div>
          <div class="chip-grid" id="theme-chips">
            ${THEME_PRESETS.map(
              (p) => `<button type="button" class="chip" data-preset="${p.id}"><i data-tex="${p.id}"></i>${p.name}</button>`
            ).join("")}
          </div>
        </div>

        <div class="setting-row integration" ${isTauriRuntime() ? "" : "hidden"}>
          <span>资源管理器空格预览（登录启动）</span>
          <button type="button" class="switch" role="switch" aria-label="资源管理器空格预览" id="sw-explorer"></button>
        </div>
        <div id="save-error" role="alert" hidden></div>
        <button type="button" class="btn btn-full" id="btn-default-apps" ${isTauriRuntime() ? "" : "hidden"}>管理默认应用</button>
      </dialog>
    `;

    this.browserFolderInput = document.createElement("input");
    this.browserFolderInput.type = "file";
    this.browserFolderInput.setAttribute("webkitdirectory", "");
    this.browserFolderInput.multiple = true;
    this.browserFolderInput.style.display = "none";
    document.body.appendChild(this.browserFolderInput);

    this.browserFileInput = document.createElement("input");
    this.browserFileInput.type = "file";
    this.browserFileInput.multiple = true;
    this.browserFileInput.accept = mediaAccept;
    this.browserFileInput.style.display = "none";
    document.body.appendChild(this.browserFileInput);

    this.paneEl = this.root.querySelector<HTMLElement>("#media-pane")!;
    this.inspector = new Inspector(this.root.querySelector<HTMLElement>(".inspector")!, item => this.openPreview(item, false));
    this.wide.addEventListener("change", () => this.updateInspector());
    this.shellEl = this.root.querySelector<HTMLElement>("#shell")!;
    this.footerStatusEl = this.root.querySelector<HTMLElement>("#footer-status")!;
    this.noticeBarEl = this.root.querySelector<HTMLElement>("#notice-bar")!;
    this.noticeTextEl = this.root.querySelector<HTMLElement>("#notice-text")!;
    this.saveErrorEl = this.root.querySelector<HTMLElement>("#save-error")!;
  }

  private bindGlobalEvents(): void {
    const q = <T extends HTMLElement>(sel: string) => this.root.querySelector<T>(sel)!;

    const changeFilter = (kind: FilterKind) => {
      this.root.querySelector("#media-pane")!.scrollTop = 0;
      this.filterKind = kind;
      this.rebuildFilter();
      this.renderAll();
      this.root.querySelector(".selected")?.scrollIntoView({ block: "nearest" });
    };
    this.root.querySelectorAll<HTMLButtonElement>("[data-kind]").forEach(btn => {
      btn.addEventListener("click", () => changeFilter(btn.dataset.kind as FilterKind));
    });
    const filterSelect = q<HTMLSelectElement>("#filter-select");
    filterSelect.addEventListener("change", () => changeFilter(filterSelect.value as FilterKind));

    this.root.addEventListener("click", (e) => {
      const action = (e.target as Element).closest<HTMLElement>("[data-open]")?.dataset.open;
      if (action === "folder") void this.handleOpenFolder();
      if (action === "file") void this.handleOpenFile();
    });
    const view = q<HTMLSelectElement>("#btn-style");
    view.addEventListener("change", () => {
      this.changeLayout(view.value);
    });

    const drawer = q<HTMLDialogElement>("#settings-drawer");
    q("#btn-settings").addEventListener("click", () => this.toggleSettings());
    q("#drawer-close").addEventListener("click", () => this.toggleSettings(false));
    drawer.addEventListener("cancel", e => {
      e.preventDefault();
      this.toggleSettings(false);
    });
    drawer.addEventListener("click", e => {
      if (e.target !== drawer) return;
      const r = drawer.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) {
        this.toggleSettings(false);
      }
    });
    q("#notice-close").addEventListener("click", () => {
      this.notice = null;
      this.renderNotice();
    });

    // Inputs
    const pathInput = q<HTMLInputElement>("#input-path");
    const pathBar = q("#path-bar");
    const showPath = (open: boolean) => {
      pathBar.hidden = !open;
      q("#btn-path").setAttribute("aria-expanded", String(open));
      if (open) {
        pathInput.value = this.currentFolder ?? "";
        pathInput.select();
      } else q("#btn-path").focus();
    };
    q("#btn-path").addEventListener("click", () => showPath(pathBar.hidden));
    q("#path-close").addEventListener("click", () => showPath(false));
    pathInput.addEventListener("keydown", (e) => {
      if (e.isComposing) return;
      if (e.key === "Enter" && pathInput.value.trim()) {
        e.preventDefault();
        const path = pathInput.value.trim();
        showPath(false);
        void this.openPath(path);
      }
    });

    const searchInput = q<HTMLInputElement>("#input-search");
    const applySearch = () => {
      this.searchQuery = searchInput.value;
      this.paneEl.scrollTop = 0;
      this.rebuildFilter();
      this.renderList();
      this.renderFooter();
    };
    searchInput.addEventListener("input", () => {
      window.clearTimeout(this.searchTimer);
      if (this.allItems.length > 1000) {
        this.searchTimer = window.setTimeout(applySearch, 30);
      } else {
        applySearch();
      }
    });

    searchInput.addEventListener("keydown", e => {
      if (e.isComposing) return;
      if (e.key === "Escape" && !searchInput.value) {
        e.preventDefault();
        this.focusPane();
      } else if (e.key === "ArrowDown" || e.key === "Enter") {
        if (this.searchTimer !== undefined) {
          window.clearTimeout(this.searchTimer);
          this.searchTimer = undefined;
          applySearch();
        }
        if (!this.filtered.length) return;
        e.preventDefault();
        this.focusPane();
        this.selectItem(0);
        if (e.key === "Enter") this.openPreview(this.filtered[0], true);
      }
    });

    // Settings controls
    q("#seek-minus").addEventListener("click", () => {
      const next = Math.max(0.1, Math.round((this.options.seekSeconds - 0.5) * 10) / 10);
      void this.updateOptions({ seekSeconds: next });
    });
    q("#seek-plus").addEventListener("click", () => {
      const next = Math.min(120, Math.round((this.options.seekSeconds + 0.5) * 10) / 10);
      void this.updateOptions({ seekSeconds: next });
    });
    q("#sw-hold").addEventListener("click", () => {
      void this.updateOptions({ holdDoubleSpeed: !this.options.holdDoubleSpeed });
    });
    q("#sw-ctrl").addEventListener("click", () => {
      void this.updateOptions({ showPreviewControls: !this.options.showPreviewControls });
    });
    q("#sw-tex").addEventListener("click", () => {
      void this.updateOptions({ experimentalThemeEnabled: !this.options.experimentalThemeEnabled });
    });

    q("#style-chips").addEventListener("click", (e) => {
      const style = (e.target as Element).closest<HTMLElement>("[data-style]")?.dataset.style;
      if (style) this.changeLayout(style);
    });

    q("#theme-chips").addEventListener("click", (e) => {
      const preset = (e.target as Element).closest<HTMLElement>("[data-preset]")?.dataset.preset;
      if (preset) void this.updateOptions({ themePreset: preset, experimentalThemeEnabled: true });
    });

    q("#sw-explorer").addEventListener("click", () => this.updateOptions({ explorerPreviewEnabled: !this.options.explorerPreviewEnabled }));
    q("#btn-default-apps").addEventListener("click", () => void openDefaultApps().catch(e => this.notify(String(e))));

    // Browser fallback file pickers & HTML5 drag-drop
    this.browserFolderInput.addEventListener("change", () => {
      this.loadBrowserFiles(this.browserFolderInput.files);
      this.browserFolderInput.value = "";
    });
    this.browserFileInput.addEventListener("change", () => {
      this.loadBrowserFiles(this.browserFileInput.files, true);
      this.browserFileInput.value = "";
    });

    const pane = this.paneEl;
    const scheduleRefresh = () => {
      if (this.refreshRaf) return;
      this.refreshRaf = requestAnimationFrame(() => {
        this.refreshRaf = 0;
        this.refreshWindow?.();
      });
    };
    pane.addEventListener("scroll", scheduleRefresh, { passive: true });
    new ResizeObserver(scheduleRefresh).observe(pane);
    this.root.addEventListener("dragover", (e) => {
      if (isTauriRuntime()) return;
      e.preventDefault();
      pane.classList.add("drag-over");
    });
    this.root.addEventListener("dragleave", e => {
      if (isTauriRuntime()) return;
      if (!this.root.contains(e.relatedTarget as Node | null)) pane.classList.remove("drag-over");
    });
    this.root.addEventListener("drop", (e) => {
      if (isTauriRuntime()) return;
      e.preventDefault();
      pane.classList.remove("drag-over");
      this.loadBrowserFiles(e.dataTransfer?.files ?? null);
    });

    // Keyboard navigation
    window.addEventListener("keydown", (e) => {
      if (this.preview.isOpen() || this.settingsOpen || e.defaultPrevented || e.isComposing) return;
      if (e.ctrlKey && e.key.toLowerCase() === "o") {
        e.preventDefault();
        if (!e.repeat) {
          if (e.shiftKey) void this.handleOpenFolder();
          else void this.handleOpenFile();
        }
        return;
      }
      if (e.ctrlKey && e.key.toLowerCase() === "l" && isTauriRuntime()) {
        e.preventDefault();
        showPath(true);
        return;
      }
      if (e.ctrlKey && e.key.toLowerCase() === "f" && this.currentFolder) {
        e.preventDefault();
        searchInput.select();
        return;
      }
      if (e.key === "Escape" && !pathBar.hidden) {
        e.preventDefault();
        showPath(false);
        return;
      }
      if (e.target instanceof Element && e.target.closest("input,textarea,select,button")) return;

      const isSpace = e.key === " " || e.code === "Space";
      if (isSpace && this.filtered.length > 0) {
        if (e.repeat) return;
        e.preventDefault();
        const index = this.selectedIndex ?? 0;
        if (this.selectedIndex === null) this.selectItem(index, false);
        const item = this.filtered[index];
        if (item) this.openPreview(item, true);
        return;
      }
      if (e.key === "Enter" && this.selectedIndex !== null) {
        e.preventDefault();
        const item = this.filtered[this.selectedIndex];
        if (item) this.openPreview(item, false);
        return;
      }
      if (["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"].includes(e.key) && this.filtered.length > 0) {
        e.preventDefault();
        const cur = this.selectedIndex ?? 0;
        const columns = this.currentCols;
        const step = e.key === "ArrowDown" || e.key === "ArrowUp" ? columns : 1;
        const delta = e.key === "ArrowDown" || e.key === "ArrowRight" ? step : -step;
        this.selectItem(Math.max(0, Math.min(this.filtered.length - 1, cur + delta)));
      }
    });
  }

  private async handleOpenFolder(): Promise<void> {
    if (!isTauriRuntime()) {
      this.browserFolderInput.click();
      return;
    }
    const dir = await pickFolder();
    if (dir) await this.openPath(dir);
  }

  private async handleOpenFile(): Promise<void> {
    if (!isTauriRuntime()) {
      this.browserFileInput.click();
      return;
    }
    const file = await pickFile();
    if (file) await this.openPath(file);
  }

  private loadBrowserFiles(list: FileList | null, openFirst = false): void {
    if (!list || list.length === 0) return;
    const items: MediaItem[] = [];
    for (const f of Array.from(list)) {
      const kind = mediaKind(f.name);
      if (!kind) continue;
      items.push({
        path: f.webkitRelativePath || f.name,
        name: f.name,
        kind,
        bytes: f.size,
        file: f,
        objectUrl: URL.createObjectURL(f),
      });
    }
    items.sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
    for (const item of this.allItems) if (item.objectUrl) URL.revokeObjectURL(item.objectUrl);
    this.resetFilters();
    this.currentFolder = list[0].webkitRelativePath.split("/")[0] || "所选媒体";
    this.setItems(items);
    this.truncated = false;
    this.notice = items.length === 0 ? "所选文件中未找到受支持的图片、视频或音频。" : null;
    this.rebuildFilter();
    this.selectedIndex = this.filtered.length > 0 ? 0 : null;
    this.renderAll();
    this.paneEl.scrollTop = 0;
    this.focusPane();
    if (openFirst && this.filtered[0]) {
      const first = this.filtered[0];
      const photo = first.kind === "video"
        ? this.filtered.find(item => item.companions?.includes(first)) : undefined;
      this.openPreview(photo ?? first, false);
    }
  }

  private setItems(items: MediaItem[]): void {
    this.listGen++;
    this.clearThumbCache();
    indexCompanions(items);
    this.allItems = items;
    const len = items.length;
    const lowers = new Array<string>(len);
    this.counts = { all: len, image: 0, video: 0, audio: 0 };
    let totalBytes = 0;
    for (let i = 0; i < len; i++) {
      const item = items[i];
      lowers[i] = item.name.toLowerCase();
      this.counts[item.kind]++;
      totalBytes += item.bytes;
    }
    this.lowerNames = lowers;
    this.allTotalBytes = totalBytes;
  }

  private clearThumbCache(): void {
    for (const entry of this.thumbCache.values()) URL.revokeObjectURL(entry.url);
    this.thumbCache.clear();
    this.thumbInFlight.clear();
  }

  private putThumbCache(key: string, value: { url: string; dims: string }): void {
    const existing = this.thumbCache.get(key);
    if (existing) {
      if (existing.url !== value.url) URL.revokeObjectURL(existing.url);
      this.thumbCache.delete(key);
    }
    this.thumbCache.set(key, value);
    if (this.thumbCache.size > 256) {
      const mounted = new Set<string>();
      for (const img of this.paneEl.querySelectorAll("img")) {
        if (img.src) mounted.add(img.src);
      }
      for (const [candidate, entry] of this.thumbCache) {
        if (this.thumbCache.size <= 256) break;
        if (candidate === key || mounted.has(entry.url)) continue;
        URL.revokeObjectURL(entry.url);
        this.thumbCache.delete(candidate);
      }
    }
  }

  private async openPath(path: string, quick = false, direct = false): Promise<void> {
    const token = ++this.request;
    try {
      const item = await probeMediaFile(path);
      if (token !== this.request) return;
      if (item) {
        // Do not enumerate a drive or network share just to display a single file.
        this.standalone = direct;
        this.openPreview(item, quick);
        return;
      }
      if (quick) throw new Error("快捷预览需要单个媒体文件");
      this.standalone = false;
      const res = await scanDirectory(path);
      if (token !== this.request) return;
      if (res.error) throw new Error(res.error);
      this.resetFilters();
      this.currentFolder = path;
      this.setItems(res.items);
      this.truncated = res.truncated;
      this.notice = res.truncated ? "目录文件超过 20,000 项上限，已截断显示。" : null;
      this.rebuildFilter();
      this.selectedIndex = this.filtered.length ? 0 : null;
      this.renderAll();
      this.focusPane();
    } catch (error) {
      if (token !== this.request) return;
      if (quick) { await closeViewer(); return; }
      this.notify("打开失败：" + String(error));
    }
  }

  private resetFilters(): void {
    window.clearTimeout(this.searchTimer);
    this.searchTimer = undefined;
    this.filterKind = "all";
    this.searchQuery = "";
    this.root.querySelector<HTMLInputElement>("#input-search")!.value = "";
  }

  private rebuildFilter(): void {
    const selected = this.selectedIndex === null ? undefined : this.filtered[this.selectedIndex];
    const q = this.searchQuery.trim().toLowerCase();
    const kind = this.filterKind;
    if (kind === "all" && !q) {
      this.filtered = this.allItems;
      this.filteredTotalBytes = this.allTotalBytes;
    } else {
      const out: MediaItem[] = [];
      let bytes = 0;
      const items = this.allItems;
      const lowers = this.lowerNames;
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (kind !== "all" && item.kind !== kind) continue;
        if (q && !lowers[i].includes(q)) continue;
        out.push(item);
        bytes += item.bytes;
      }
      this.filtered = out;
      this.filteredTotalBytes = bytes;
    }
    const next = selected ? this.filtered.indexOf(selected) : -1;
    this.selectedIndex = this.filtered.length ? Math.max(0, next) : null;
  }

  private notify(message: string): void {
    this.notice = message;
    this.renderNotice();
    this.saveErrorEl.textContent = message;
    this.saveErrorEl.hidden = !this.settingsOpen;
  }

  private changeLayout(style: string): void {
    this.updateOptions(style === "standard" ? { experimentalUiEnabled: false }
      : { experimentalUiEnabled: true, uiStyle: style as UiStyle });
  }

  private updateOptions(patch: Partial<PlaybackOptions>): void {
    this.saveErrorEl.hidden = true;
    this.settings?.push(patch);
  }

  private toggleSettings(force?: boolean): void {
    this.settingsOpen = force ?? !this.settingsOpen;
    this.saveErrorEl.hidden = true;
    const drawer = this.root.querySelector<HTMLDialogElement>("#settings-drawer")!;
    if (this.settingsOpen) { if (!drawer.open) drawer.showModal(); }
    else if (drawer.open) drawer.close();
    this.root.querySelector("#btn-settings")!.setAttribute("aria-expanded", String(this.settingsOpen));
  }

  private applyAppearance(): void {
    this.shellEl.classList.toggle("no-sidebar", effectiveStyle(this.options) !== "workbench");
    if (this.options.experimentalThemeEnabled) {
      document.documentElement.dataset.tex = this.options.themePreset;
    } else {
      delete document.documentElement.dataset.tex;
    }
  }

  private openPreview(item: MediaItem, quick: boolean): void {
    const index = itemIndex(this.filtered, item);
    if (index >= 0) this.preview.open(this.filtered, index, quick);
    else this.preview.open([item], 0, quick);
  }

  private updateInspector(): void {
    const visible = this.wide.matches && effectiveStyle(this.options) === "standard";
    this.inspector.show(visible && this.selectedIndex !== null ? this.filtered[this.selectedIndex] : undefined);
  }

  private selectItem(index: number, scroll = true): void {
    if (!this.filtered[index]) return;
    const pane = this.paneEl;
    this.selectedIndex = index;
    this.updateInspector();
    if (!pane.querySelector(`[data-idx="${index}"]`)) this.refreshWindow?.(index);
    const previous = pane.querySelector(".selected");
    previous?.classList.remove("selected");
    previous?.setAttribute("aria-selected", "false");
    const active = pane.querySelector<HTMLElement>(`[data-idx="${index}"]`);
    if (!active) return;
    active.classList.add("selected");
    active.setAttribute("aria-selected", "true");
    pane.setAttribute("aria-activedescendant", active.id);
    if (scroll) active.scrollIntoView({ block: "nearest" });
  }

  private focusPane(): void {
    this.paneEl.focus({ preventScroll: true });
  }

  private renderAll(): void {
    this.renderSidebar();
    this.renderHeader();
    this.renderNotice();
    this.renderList();
    this.renderFooter();
    this.renderSettings();
  }

  private renderSidebar(): void {
    this.root.querySelectorAll<HTMLButtonElement>("[data-kind]").forEach((btn) => {
      const k = btn.dataset.kind as FilterKind;
      btn.classList.toggle("active", this.filterKind === k);
      btn.setAttribute("aria-pressed", String(this.filterKind === k));
      const badge = btn.querySelector<HTMLElement>(`[data-count="${k}"]`);
      if (badge) badge.textContent = String(this.counts[k]);
    });

    this.root.querySelector<HTMLSelectElement>("#filter-select")!.value = this.filterKind;
  }

  private renderHeader(): void {
    this.shellEl.classList.toggle("is-empty", !this.currentFolder);
    const title = this.root.querySelector<HTMLElement>("#header-title")!;
    title.textContent = this.currentFolder?.split(/[\\/]/).filter(Boolean).pop() || this.currentFolder || "媒体库";
    title.title = this.currentFolder ?? "";
    const style = effectiveStyle(this.options);
    const view = this.root.querySelector<HTMLSelectElement>("#btn-style")!;
    view.value = style;
    view.title = `切换视图：${layouts[style]}`;
    this.root.querySelector("#view-icon")!.innerHTML = layoutIcon(style);
  }

  private renderNotice(): void {
    this.noticeBarEl.style.display = this.notice ? "flex" : "none";
    this.noticeTextEl.textContent = this.notice ?? "";
  }

  private renderList(): void {
    this.updateInspector();
    this.refreshWindow = undefined;
    this.thumbQueue.clear();
    this.motionQueue.clear();
    this.thumbnails.disconnect();
    const pane = this.root.querySelector<HTMLElement>("#media-pane")!;
    for (const video of pane.querySelectorAll("video")) {
      video.removeAttribute("src");
      video.load();
    }
    pane.tabIndex = this.filtered.length ? 0 : -1;
    if (this.filtered.length) pane.setAttribute("role", "listbox");
    else pane.removeAttribute("role");
    if (this.selectedIndex !== null) pane.setAttribute("aria-activedescendant", "media-" + this.selectedIndex);
    else pane.removeAttribute("aria-activedescendant");
    if (this.filtered.length === 0) {
      if (!this.currentFolder) {
        pane.innerHTML = `
          <button class="empty-state drop-target" data-open="file" aria-label="打开文件，也可以拖入照片、视频、音频或文件夹">
            <img class="film" src="/film.svg" alt="" draggable="false" />
            <span class="drop-prompt">将照片、视频、音频或文件夹拖到这里</span>
            <span class="drop-release">松开即可打开</span>
          </button>`;
        return;
      }
      const filtered = this.searchQuery || this.filterKind !== "all";
      pane.innerHTML = `
        <div class="empty-state">
          ${icon(filtered ? "search" : "folder", 32)}
          <h2>${filtered ? "没有匹配的文件" : "此文件夹中没有图片、视频或音频"}</h2>
          <div class="empty-actions">
            ${filtered ? '<button class="btn" id="reset-filter">清除筛选</button>' : `
              <button class="btn btn-primary" data-open="file">${icon("file", 17)}打开文件</button>
              <button class="btn" data-open="folder">${icon("folder", 17)}打开文件夹</button>`}
          </div>
        </div>`;
      pane.querySelector("#reset-filter")?.addEventListener("click", () => {
        this.resetFilters();
        this.rebuildFilter();
        this.renderAll();
        this.focusPane();
      });
      return;
    }

    const style = effectiveStyle(this.options);
    const cinema = style === "cinema";
    const container = document.createElement("div");
    container.className = cinema ? "media-grid" : "media-list" + (style === "compact" ? " compact" : "");
    pane.replaceChildren(container);
    let from = -1, to = -1, lastWidth = -1;
    this.refreshWindow = (index?: number) => {
      const width = pane.clientWidth;
      if (!width || !pane.clientHeight) return;
      const cols = cinema ? Math.max(1, Math.floor((width + 6) / 181)) : 1;
      this.currentCols = cols;
      const card = (width - (cols - 1) * 6) / cols;
      // Include each layout's grid gap in the virtual scroll stride.
      const row = cinema ? Math.ceil((card - 12) * 10 / 16) + 78 : style === "compact" ? 46 : 76;
      const target = index === undefined ? pane.scrollTop : Math.max(0,
        Math.floor(index / cols) * row - Math.floor((pane.clientHeight - row) / 2));
      const range = windowRange(this.filtered.length, cols, row, pane.clientHeight, target);
      if (from !== range.start || to !== range.end || width !== lastWidth) {
        from = range.start; to = range.end; lastWidth = width;
        container.style.gridAutoRows = (row - (cinema ? 12 : 2)) + "px";
        container.style.paddingBlock = range.before + "px " + range.after + "px";
        const retained = new Map<number, HTMLElement>();
        for (const child of Array.from(container.children) as HTMLElement[]) {
          const i = Number(child.dataset.idx);
          if (i >= from && i < to) retained.set(i, child);
          else {
            this.motionQueue.delete(child);
            const image = child.querySelector("img");
            if (image) this.thumbQueue.delete(image);
            const video = child.querySelector("video");
            if (video) { this.thumbnails.unobserve(video); video.removeAttribute("src"); video.load(); }
            child.remove();
          }
        }
        if (retained.size === 0) {
          const frag = document.createDocumentFragment();
          for (let i = from; i < to; i++) frag.appendChild(this.mediaEntry(i, cinema));
          container.appendChild(frag);
        } else {
          for (let i = from; i < to; i++) {
            if (!retained.has(i)) container.insertBefore(this.mediaEntry(i, cinema), container.children[i - from] ?? null);
          }
        }
      }
      if (index !== undefined) pane.scrollTop = target;
    };
    this.refreshWindow(this.selectedIndex ?? 0);
  }

  private queueImage(image: HTMLImageElement, item: MediaItem, label: HTMLElement): void {
    const cacheKey = item.path + "|" + item.bytes;
    const cached = this.thumbCache.get(cacheKey);
    if (cached) {
      // Refresh LRU recency and paint immediately without crossing IPC.
      this.thumbCache.delete(cacheKey);
      this.thumbCache.set(cacheKey, cached);
      label.textContent = cached.dims;
      image.src = cached.url;
      return;
    }
    const gen = this.listGen;
    this.thumbQueue.set(image, async () => {
      if (!image.isConnected || gen !== this.listGen) return;
      try {
        const hit = this.thumbCache.get(cacheKey);
        let data: { url: string; dims: string };
        if (hit) {
          data = hit;
        } else {
          let pending = this.thumbInFlight.get(cacheKey);
          if (!pending) {
            pending = decodeImageData(item.path, true).then(decoded => {
              if (gen !== this.listGen) {
                URL.revokeObjectURL(decoded.url);
                throw new Error("stale");
              }
              this.putThumbCache(cacheKey, decoded);
              return decoded;
            }).finally(() => {
              if (this.thumbInFlight.get(cacheKey) === pending) this.thumbInFlight.delete(cacheKey);
            });
            this.thumbInFlight.set(cacheKey, pending);
          }
          data = await pending;
        }
        if (!image.isConnected || gen !== this.listGen) return;
        label.textContent = data.dims;
        image.src = data.url;
      } catch {
        if (!image.isConnected || gen !== this.listGen) return;
        if (/\.svg$/i.test(item.path)) image.src = mediaUrl(item);
        else { image.outerHTML = icon("image", 20); label.textContent = "无缩略图"; }
      }
    });
    queueMicrotask(() => this.pumpImages());
  }

  private pumpImages(): void {
    for (const [image, work] of this.thumbQueue) {
      if (this.decoding >= this.maxDecode) break;
      this.thumbQueue.delete(image);
      this.decoding++;
      void work().finally(() => { this.decoding--; this.pumpImages(); });
    }
  }

  private pumpMotion(): void {
    for (const [el, item] of this.motionQueue) {
      if (this.probing >= 3) break;
      this.motionQueue.delete(el);
      if (!el.isConnected) continue;
      this.probing++;
      void findMotion(item).then(motion => {
        if (!motion || !el.isConnected) return;
        const badge = document.createElement("span");
        badge.className = "live-badge";
        badge.setAttribute("role", "img");
        badge.setAttribute("aria-label", "实况");
        badge.innerHTML = liveMark + "<span>实况</span>";
        badge.title = "打开后按 L 播放实况";
        el.querySelector(".media-label")!.append(badge);
      }).finally(() => { this.probing--; this.pumpMotion(); });
    }
  }

  private mediaEntry(i: number, isCinema: boolean): HTMLElement {
    const item = this.filtered[i];
    const sizeStr = formatBytes(item.bytes);
    const thumbHtml =
      item.kind === "image"
        ? `<img alt="" decoding="async" />`
        : item.kind === "audio" ? icon("audio", isCinema ? 38 : 22)
        : `<video muted playsinline preload="metadata" data-src="${escapeAttr(mediaUrl(item))}#t=0.1"></video>
           <span class="video-symbol">${icon("video", 16)}</span>`;

    const el = document.createElement("div");
    el.dataset.idx = String(i);
    el.id = "media-" + i;
    el.setAttribute("role", "option");
    el.setAttribute("aria-selected", String(this.selectedIndex === i));
    el.setAttribute("aria-posinset", String(i + 1));
    el.setAttribute("aria-setsize", String(this.filtered.length));
    if (isCinema) {
      el.className = `grid-card${this.selectedIndex === i ? " selected" : ""}`;
      el.innerHTML = `
        <div class="grid-thumb">${thumbHtml}</div>
        <div class="grid-caption">
          <div class="media-label"><span class="row-name" title="${escapeAttr(item.name)}">${escapeHtml(item.name)}</span></div>
          <div class="grid-meta tabular"><span class="dimensions"></span><span>${sizeStr}</span></div>
        </div>
      `;
    } else {
      el.className = `media-row${this.selectedIndex === i ? " selected" : ""}`;
      el.innerHTML = `
        <div class="row-thumb">${thumbHtml}</div>
        <div class="row-info">
          <div class="media-label"><span class="row-name" title="${escapeAttr(item.name)}">${escapeHtml(item.name)}</span></div>
          <div class="row-meta tabular">
            <span class="dimensions"></span><span class="row-size">${sizeStr}</span>
          </div>
        </div>
      `;
    }
    const video = el.querySelector("video");
    const dimensions = el.querySelector<HTMLElement>(".dimensions")!;
    if (item.kind === "audio") dimensions.textContent = item.name.slice(item.name.lastIndexOf(".") + 1).toUpperCase() + " 音频";
    if (video) {
      video.addEventListener("loadedmetadata", () => {
        if (video.videoWidth && video.videoHeight) dimensions.textContent = `${video.videoWidth} × ${video.videoHeight}`;
        if (Number.isFinite(video.duration) && video.duration > 0) {
          const tag = el.querySelector<HTMLElement>(".video-symbol")!;
          tag.classList.add("duration", "tabular");
          tag.textContent = fmtTime(video.duration);
        }
      });
      this.thumbnails.observe(video);
    }
    const image = el.querySelector("img");
    if (image && motionPhoto.test(item.name)) {
      this.motionQueue.set(el, item);
      queueMicrotask(() => this.pumpMotion());
    }
    if (image && isTauriRuntime()) this.queueImage(image, item, dimensions);
    else if (image) { image.loading = "lazy"; image.src = mediaUrl(item); }
    if (!isTauriRuntime() || /\.svg$/i.test(item.path)) image?.addEventListener("load", () => {
      if (image.naturalWidth && image.naturalHeight) dimensions.textContent = `${image.naturalWidth} × ${image.naturalHeight}`;
    });
    image?.addEventListener("error", () => {
      if (!image.isConnected) return;
      image.outerHTML = icon("image", 20);
      dimensions.textContent = "无缩略图";
    });
    el.addEventListener("click", () => {
      this.focusPane();
      this.selectItem(i, false);
    });
    el.addEventListener("dblclick", () => {
      this.openPreview(item, false);
    });
    return el;
  }

  private renderFooter(): void {
    const el = this.footerStatusEl;
    if (!this.currentFolder) {
      el.textContent = "";
      return;
    }
    const count = this.filtered.length === this.allItems.length ? `${this.allItems.length}` : `${this.filtered.length} / ${this.allItems.length}`;
    el.textContent = `${count} 项　${formatBytes(this.filteredTotalBytes)}${
      this.truncated ? "（已截断）" : ""
    }`;
  }

  private renderSettings(): void {
    this.root.querySelector("#val-seek")!.textContent = this.options.seekSeconds.toFixed(1);
    this.root.querySelector("#sw-explorer")!.setAttribute("aria-checked", String(this.options.explorerPreviewEnabled));
    this.root.querySelector("#sw-hold")!.setAttribute("aria-checked", String(this.options.holdDoubleSpeed));
    this.root.querySelector("#sw-ctrl")!.setAttribute("aria-checked", String(this.options.showPreviewControls));
    this.root.querySelector("#sw-tex")!.setAttribute("aria-checked", String(this.options.experimentalThemeEnabled));

    this.root.querySelector<HTMLElement>("#theme-chips")!.hidden = !this.options.experimentalThemeEnabled;
    this.root.querySelectorAll<HTMLButtonElement>("#style-chips .chip").forEach((c) => {
      c.setAttribute("aria-pressed", String(c.dataset.style === effectiveStyle(this.options)));
    });
    this.root.querySelectorAll<HTMLButtonElement>("#theme-chips .chip").forEach((c) => {
      c.setAttribute("aria-pressed", String(c.dataset.preset === this.options.themePreset));
    });
  }
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeAttr(s: string): string {
  return escapeHtml(s).replace(/"/g, "&quot;");
}

new PotPlayerApp(document.getElementById("app")!);
