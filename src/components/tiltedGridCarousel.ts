/**
 * TiltedGridCarousel — Interactive 3D Curved Cylinder Infinite Gallery
 *
 * Ports the 16-slice curved cylinder projection & single-`pos` rAF physics
 * (wheel/trackpad, pointer drag with momentum, ArrowLeft/Right, prev/next
 * `scrollBy`, idle autoplay with hover/input pause, and click-to-select glide)
 * into Vanilla TypeScript for NullStudio's Dashboard.
 */

const SLICES = 16;
const CAMERA = 1.6;
const MAX_WIDTH = 55;

export interface TiltedCarouselItem {
  id: string;
  src: string;
  alt?: string;
  label: string;
  meta?: string;
  badge?: string;
}

export interface TiltedCarouselOptions {
  items: TiltedCarouselItem[];
  /** Seconds per tile while autoplaying. @default 4 */
  speed?: number;
  /** Drift on its own when idle. Pauses on hover and 2s after input. @default true */
  autoplay?: boolean;
  /** "horizontal" | "always" | "off". @default "always" */
  wheel?: 'horizontal' | 'always' | 'off';
  /** Index selected on mount. @default 0 */
  defaultSelected?: number | null;
  tileHeight?: number;
  aspectRatio?: number;
  gap?: number;
  axis?: number;
  curve?: number;
  fade?: number;
  onSelect?: (item: TiltedCarouselItem, index: number) => void;
  onActivate?: (item: TiltedCarouselItem, index: number) => void;
}

function arc(bend: number): number {
  return (CAMERA - 1 + Math.cos(bend)) / (2 * CAMERA * Math.sin(bend));
}

function measure(
  width: number,
  height: number,
  tile: number,
  aspect: number,
  gap: number,
  bend: number
) {
  const h = Math.min((tile / 100) * height, ((MAX_WIDTH / 100) * width) / aspect);
  const radius = width * arc(bend);
  if (!(h > 0) || !(radius > 0)) {
    return { columns: 2, sweep: 0, unit: 0, limit: 0, px: 1 };
  }
  const deg = (rad: number) => (rad * 180) / Math.PI;
  const unit = deg(h / radius);
  const pitch = (aspect + gap / 100) * unit;
  const limit = deg(bend) + (aspect * unit) / 2;
  const columns = Math.min(60, Math.max(2, Math.ceil((2 * limit) / pitch)));
  const round = (n: number) => +n.toFixed(4);
  const sweep = round((columns * pitch) / 2);
  return {
    columns,
    sweep,
    unit: round(unit),
    limit: round(Math.min(sweep, limit)),
    px: Math.max(1, (aspect + gap / 100) * h)
  };
}

const mod = (n: number, m: number) => ((n % m) + m) % m;

/**
 * Generates an offline-safe, high-contrast artboard SVG preview data URI
 * tailored to each board or template so every tile on the 3D cylinder looks crisp.
 */
export function buildBoardPreviewSvg(opts: {
  title: string;
  subtitle: string;
  tag: string;
  seed?: number;
  accent?: string;
}): string {
  const palette = [
    { bg1: '#181a22', bg2: '#23191b', accent: '#ff5a36', secondary: '#4f6bff' },
    { bg1: '#131822', bg2: '#182534', accent: '#38bdf8', secondary: '#ff5a36' },
    { bg1: '#141d19', bg2: '#1d2b24', accent: '#34d399', secondary: '#ffc857' },
    { bg1: '#1e1924', bg2: '#292034', accent: '#fb7185', secondary: '#a78bfa' },
    { bg1: '#1b1915', bg2: '#2a241b', accent: '#f59e0b', secondary: '#ff5a36' }
  ];
  const idx = Math.abs(opts.seed ?? 0) % palette.length;
  const pal = palette[idx];
  const accent = opts.accent || pal.accent;

  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  const title = esc(opts.title.slice(0, 26));
  const subtitle = esc(opts.subtitle.slice(0, 34));
  const tag = esc(opts.tag.slice(0, 18));

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="450" viewBox="0 0 800 450">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${pal.bg1}"/>
      <stop offset="100%" stop-color="${pal.bg2}"/>
    </linearGradient>
    <radialGradient id="glow" cx="72%" cy="28%" r="55%">
      <stop offset="0%" stop-color="${accent}" stop-opacity="0.28"/>
      <stop offset="100%" stop-color="${accent}" stop-opacity="0"/>
    </radialGradient>
    <pattern id="dots" width="24" height="24" patternUnits="userSpaceOnUse">
      <circle cx="12" cy="12" r="1.2" fill="rgba(251,248,241,0.13)"/>
    </pattern>
  </defs>
  <rect width="800" height="450" fill="url(#g)"/>
  <rect width="800" height="450" fill="url(#dots)"/>
  <rect width="800" height="450" fill="url(#glow)"/>
  <!-- Connected canvas nodes -->
  <path d="M 245 168 C 320 168, 330 232, 410 232" stroke="${accent}" stroke-width="3" fill="none" stroke-linecap="round"/>
  <path d="M 555 232 C 605 232, 585 148, 635 148" stroke="${pal.secondary}" stroke-width="2.5" stroke-dasharray="6 5" fill="none" stroke-linecap="round"/>
  <rect x="86" y="118" width="160" height="98" rx="14" fill="rgba(251,248,241,0.07)" stroke="rgba(251,248,241,0.22)" stroke-width="1.5"/>
  <rect x="104" y="136" width="54" height="8" rx="4" fill="${accent}"/>
  <rect x="104" y="158" width="112" height="10" rx="5" fill="rgba(251,248,241,0.72)"/>
  <rect x="104" y="178" width="84" height="8" rx="4" fill="rgba(251,248,241,0.34)"/>
  <rect x="410" y="176" width="176" height="112" rx="16" fill="rgba(251,248,241,0.11)" stroke="${accent}" stroke-width="2"/>
  <rect x="430" y="196" width="66" height="9" rx="4.5" fill="${pal.secondary}"/>
  <rect x="430" y="218" width="128" height="11" rx="5.5" fill="#fbf8f1"/>
  <rect x="430" y="240" width="96" height="9" rx="4.5" fill="rgba(251,248,241,0.45)"/>
  <rect x="620" y="104" width="118" height="86" rx="14" fill="rgba(251,248,241,0.06)" stroke="rgba(251,248,241,0.18)" stroke-width="1.5"/>
  <circle cx="650" cy="134" r="10" fill="${accent}"/>
  <rect x="668" y="129" width="50" height="9" rx="4.5" fill="rgba(251,248,241,0.75)"/>
  <rect x="638" y="158" width="80" height="8" rx="4" fill="rgba(251,248,241,0.35)"/>
  <!-- Floating cursor pill -->
  <rect x="330" y="122" width="66" height="24" rx="12" fill="${accent}"/>
  <text x="363" y="138" text-anchor="middle" font-family="Inter,system-ui,sans-serif" font-size="11" font-weight="700" fill="#ffffff">LIVE</text>
  <!-- Bottom board label -->
  <rect x="0" y="330" width="800" height="120" fill="rgba(10,12,16,0.68)"/>
  <rect x="38" y="352" width="136" height="22" rx="11" fill="rgba(255,90,54,0.18)" stroke="${accent}" stroke-width="1"/>
  <text x="106" y="367" text-anchor="middle" font-family="JetBrains Mono,monospace" font-size="11" font-weight="600" fill="${accent}">${tag}</text>
  <text x="38" y="405" font-family="Space Grotesk,Inter,sans-serif" font-size="26" font-weight="700" fill="#fbf8f1">${title}</text>
  <text x="38" y="430" font-family="JetBrains Mono,monospace" font-size="13" fill="rgba(251,248,241,0.68)">${subtitle}</text>
</svg>`;

  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export class TiltedGridCarousel {
  private host: HTMLElement;
  private options: Required<Omit<TiltedCarouselOptions, 'onSelect' | 'onActivate'>> &
    Pick<TiltedCarouselOptions, 'onSelect' | 'onActivate'>;

  private stageEl!: HTMLElement;
  private cylEl!: HTMLElement;
  private tileEls: HTMLElement[] = [];
  private tileImgEls: Array<Array<HTMLImageElement | null>> = [];
  private tileSliceEls: HTMLElement[][] = [];

  private layout: ReturnType<typeof measure> | null = null;
  private shown: Record<number, number> = {};
  private selected: number | null;
  private lap: number[] = [];

  private state = {
    pos: 0,
    vel: 0,
    target: null as number | null,
    drive: 1,
    touched: 0,
    hover: false,
    drag: false,
    moved: 0
  };

  private rafId = 0;
  private ro: ResizeObserver | null = null;
  private cleanupFns: Array<() => void> = [];
  private radiusStr = '120cqw';

  constructor(host: HTMLElement, options: TiltedCarouselOptions) {
    this.host = host;
    this.options = {
      items: options.items,
      speed: options.speed ?? 4,
      autoplay: options.autoplay ?? true,
      wheel: options.wheel ?? 'always',
      defaultSelected: options.defaultSelected ?? (options.items.length > 0 ? 0 : null),
      tileHeight: options.tileHeight ?? 48,
      aspectRatio: options.aspectRatio ?? 16 / 9,
      gap: options.gap ?? 6,
      axis: options.axis ?? 54,
      curve: options.curve ?? 78,
      fade: options.fade ?? 12,
      onSelect: options.onSelect,
      onActivate: options.onActivate
    };
    this.selected = this.options.defaultSelected;
    this.mount();
  }

  public scrollBy(tilesBy: number): void {
    this.state.touched = performance.now();
    this.state.target = (this.state.target ?? this.state.pos) + tilesBy;
  }

  public getSelectedIndex(): number | null {
    return this.selected;
  }

  public destroy(): void {
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.ro?.disconnect();
    this.cleanupFns.forEach((fn) => fn());
    this.cleanupFns = [];
  }

  private bendRad(): number {
    return (Math.min(85, Math.max(5, this.options.curve)) * Math.PI) / 180;
  }

  private u(v: number): string {
    const { tileHeight, aspectRatio } = this.options;
    return `calc(${+v.toFixed(4)} * min(${tileHeight}cqh, ${+(MAX_WIDTH / aspectRatio).toFixed(4)}cqw))`;
  }

  private mount(): void {
    const { fade, axis } = this.options;
    const bend = this.bendRad();
    const r = 100 * arc(bend);
    this.radiusStr = `${+r.toFixed(3)}cqw`;
    const mask = `linear-gradient(90deg,transparent,#000 ${fade}%,#000 ${100 - fade}%,transparent)`;

    this.host.innerHTML = '';
    const stage = document.createElement('div');
    stage.className = 'tgh-stage';
    stage.tabIndex = 0;
    stage.setAttribute('role', 'listbox');
    stage.setAttribute('aria-label', 'Infinite 3D board gallery. Scroll, drag, or use arrow keys to browse and click to select.');
    stage.style.containerType = 'size';
    stage.style.touchAction = 'pan-y';

    const cyl = document.createElement('div');
    cyl.className = 'tgh-cylinder';
    cyl.style.opacity = '0';
    cyl.style.perspective = `${+(r * CAMERA).toFixed(3)}cqw`;
    cyl.style.perspectiveOrigin = `50% ${axis}%`;
    cyl.style.maskImage = mask;
    cyl.style.webkitMaskImage = mask;

    stage.appendChild(cyl);
    this.host.appendChild(stage);
    this.stageEl = stage;
    this.cylEl = cyl;

    this.bindInputEvents();

    const initialRect = stage.getBoundingClientRect();
    if (initialRect.width > 0 && initialRect.height > 0) {
      this.applyLayout(
        measure(
          initialRect.width,
          initialRect.height,
          this.options.tileHeight,
          this.options.aspectRatio,
          this.options.gap,
          bend
        )
      );
    }

    this.ro = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width <= 0 || height <= 0) return;
      const next = measure(
        width,
        height,
        this.options.tileHeight,
        this.options.aspectRatio,
        this.options.gap,
        bend
      );
      if (
        this.layout &&
        this.layout.columns === next.columns &&
        this.layout.sweep === next.sweep &&
        this.layout.unit === next.unit &&
        Math.round(this.layout.px) === Math.round(next.px)
      ) {
        return;
      }
      this.applyLayout(next);
    });
    this.ro.observe(stage);

    this.startLoop();
  }

  private applyLayout(next: ReturnType<typeof measure>): void {
    const prevColumns = this.layout?.columns;
    this.layout = next;
    this.cylEl.style.opacity = '1';

    if (prevColumns === next.columns && this.tileEls.length === next.columns) {
      return;
    }

    // Rebuild cylinder tiles when column count changes
    this.cylEl.innerHTML = '';
    this.tileEls = [];
    this.tileImgEls = [];
    this.tileSliceEls = [];
    this.lap = [];
    this.shown = {};

    const { columns, unit } = next;
    const { aspectRatio, axis, items } = this.options;
    const share = aspectRatio / SLICES;
    const n = Math.max(items.length, 1);

    // Centre defaultSelected tile at mount if set
    if (this.selected !== null && columns > 0) {
      const targetCol = Math.floor(columns / 2);
      const initFirst = columns - 1 - targetCol;
      const delta = mod(this.selected - initFirst, n);
      this.state.pos = delta;
    }

    for (let t = 0; t < columns; t++) {
      const first = columns - 1 - t;
      const imgIdx = mod(this.shown[t] ?? first, n);

      const tile = document.createElement('div');
      tile.className = 'tgh-tile';
      tile.setAttribute('role', 'option');
      tile.style.left = `calc(50% - ${this.u(aspectRatio / 2)})`;
      tile.style.top = `calc(${axis}% - ${this.u(0.5)})`;
      tile.style.width = this.u(aspectRatio);
      tile.style.height = this.u(1);
      tile.style.transformStyle = 'preserve-3d';
      tile.style.visibility = 'hidden';

      const sliceImgs: Array<HTMLImageElement | null> = [];
      const slices: HTMLElement[] = [];

      for (let k = 0; k < SLICES; k++) {
        const slice = document.createElement('div');
        slice.className = 'tgh-slice';
        slice.setAttribute('aria-hidden', 'true');
        if (k === 0) slice.classList.add('is-first');
        if (k === SLICES - 1) slice.classList.add('is-last');
        slice.style.left = this.u((aspectRatio - share) / 2);
        slice.style.width = k === SLICES - 1 ? this.u(share) : `calc(${this.u(share)} + 1px)`;
        slice.style.height = this.u(1);
        slice.style.transform = `translateZ(${this.radiusStr}) rotateY(${+((aspectRatio / 2 - (k + 0.5) * share) * unit).toFixed(4)}deg) translateZ(-${this.radiusStr})`;

        const imgEl = document.createElement('img');
        imgEl.draggable = false;
        imgEl.alt = '';
        imgEl.className = 'tgh-slice-img';
        imgEl.style.left = this.u(-k * share);
        imgEl.style.width = this.u(aspectRatio);
        imgEl.style.height = this.u(1);
        slice.appendChild(imgEl);
        tile.appendChild(slice);

        sliceImgs.push(imgEl);
        slices.push(slice);
      }

      tile.addEventListener('click', () => {
        const currentImgIdx = mod(this.shown[t] ?? first, n);
        this.pickTile(t, currentImgIdx);
      });

      tile.addEventListener('dblclick', () => {
        if (this.state.moved > 6) return;
        const currentImgIdx = mod(this.shown[t] ?? first, n);
        const item = items[currentImgIdx];
        if (item) this.options.onActivate?.(item, currentImgIdx);
      });

      this.cylEl.appendChild(tile);
      this.tileEls.push(tile);
      this.tileImgEls.push(sliceImgs);
      this.tileSliceEls.push(slices);
      this.updateTileContent(t, imgIdx);
    }

    this.refreshSelectionVisuals();
  }

  private updateTileContent(t: number, imgIdx: number): void {
    const items = this.options.items;
    const tile = this.tileEls[t];
    if (!tile) return;

    const item = items[imgIdx];
    const isSel = this.selected === imgIdx;
    tile.setAttribute('aria-selected', String(isSel));
    tile.setAttribute('aria-label', item?.label ?? item?.alt ?? '');
    tile.style.opacity = this.selected === null || isSel ? '1' : '0.4';

    const imgs = this.tileImgEls[t];
    const slices = this.tileSliceEls[t];
    for (let k = 0; k < SLICES; k++) {
      const imgEl = imgs[k];
      if (imgEl && item && imgEl.dataset.src !== item.src) {
        imgEl.dataset.src = item.src;
        imgEl.src = item.src;
        imgEl.alt = '';
      }
      const slice = slices[k];
      if (slice) {
        slice.style.boxShadow = isSel
          ? `inset 0 3px 0 #fff, inset 0 -3px 0 #fff${k === 0 ? ', inset 3px 0 0 #fff' : ''}${k === SLICES - 1 ? ', inset -3px 0 0 #fff' : ''}`
          : '';
      }
    }
  }

  private refreshSelectionVisuals(): void {
    const columns = this.layout?.columns ?? 0;
    const n = Math.max(this.options.items.length, 1);
    for (let t = 0; t < columns; t++) {
      const first = columns - 1 - t;
      const imgIdx = mod(this.shown[t] ?? first, n);
      this.updateTileContent(t, imgIdx);
    }
  }

  private pickTile(t: number, imgIdx: number): void {
    if (this.state.moved > 6) return;
    const columns = this.layout?.columns ?? 2;
    const goal = columns / 2 - t;
    this.state.target = goal + Math.round((this.state.pos - goal) / columns) * columns;
    this.state.touched = performance.now();

    if (this.selected === imgIdx) {
      const item = this.options.items[imgIdx];
      if (item) this.options.onActivate?.(item, imgIdx);
      return;
    }

    this.selected = imgIdx;
    this.refreshSelectionVisuals();
    const item = this.options.items[imgIdx];
    if (item) this.options.onSelect?.(item, imgIdx);
  }

  private startLoop(): void {
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const turn = (deg: number) =>
      `translateZ(${this.radiusStr}) rotateY(${+deg.toFixed(3)}deg) translateZ(-${this.radiusStr})`;

    let prev = performance.now();
    const frame = (now: number) => {
      const dt = Math.min((now - prev) / 1000, 0.05);
      prev = now;
      const st = this.state;

      if (!st.drag) {
        if (st.target !== null) {
          st.pos += (st.target - st.pos) * Math.min(1, dt * 8);
          st.vel = 0;
          if (Math.abs(st.target - st.pos) < 0.002) {
            st.pos = st.target;
            st.target = null;
          }
        } else {
          const idle = this.options.autoplay && !reduce && !st.hover && now - st.touched > 2000;
          st.drive += ((idle ? 1 : 0) - st.drive) * Math.min(1, dt * 2);
          st.pos += (st.vel + st.drive / this.options.speed) * dt;
          st.vel *= Math.exp(-dt * 4);
        }
      }

      if (this.layout) {
        const { columns, sweep, limit } = this.layout;
        const n = Math.max(this.options.items.length, 1);
        for (let t = 0; t < columns; t++) {
          const el = this.tileEls[t];
          if (!el) continue;
          const raw = t + st.pos;
          const l = Math.floor(raw / columns);
          const angle = -sweep + ((raw - l * columns) / columns) * 2 * sweep;
          el.style.transform = turn(angle);
          el.style.visibility = Math.abs(angle) > limit ? 'hidden' : 'visible';

          if (this.lap[t] !== l) {
            this.lap[t] = l;
            const nextImgIdx = l * columns + (columns - 1 - t);
            this.shown[t] = nextImgIdx;
            this.updateTileContent(t, mod(nextImgIdx, n));
          }
        }
      }

      this.rafId = requestAnimationFrame(frame);
    };

    this.rafId = requestAnimationFrame(frame);
  }

  private bindInputEvents(): void {
    const stage = this.stageEl;

    const onWheel = (e: WheelEvent) => {
      const mode = this.options.wheel;
      if (mode === 'off') return;
      const horiz = Math.abs(e.deltaX) > Math.abs(e.deltaY);
      const d = horiz ? e.deltaX : mode === 'always' || e.shiftKey ? e.deltaY : 0;
      if (!d) return;
      e.preventDefault();
      const px = this.layout?.px ?? 1;
      const st = this.state;
      st.target = null;
      st.vel = 0;
      st.touched = performance.now();
      st.pos += d / px;
    };
    stage.addEventListener('wheel', onWheel, { passive: false });

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      const st = this.state;
      st.drag = true;
      st.moved = 0;
      st.target = null;
      st.vel = 0;
      let lastX = e.clientX;
      let lastT = performance.now();

      const move = (ev: PointerEvent) => {
        const now = performance.now();
        const dx = ev.clientX - lastX;
        const px = this.layout?.px ?? 1;
        st.moved += Math.abs(dx);
        st.pos -= dx / px;
        const dt = Math.max((now - lastT) / 1000, 0.001);
        st.vel = st.vel * 0.6 + (-dx / px / dt) * 0.4;
        lastX = ev.clientX;
        lastT = now;
      };

      const up = () => {
        st.drag = false;
        st.touched = performance.now();
        if (performance.now() - lastT > 80) st.vel = 0;
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
      };

      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
    };
    stage.addEventListener('pointerdown', onPointerDown);

    const onEnter = () => {
      this.state.hover = true;
    };
    const onLeave = () => {
      this.state.hover = false;
    };
    stage.addEventListener('pointerenter', onEnter);
    stage.addEventListener('pointerleave', onLeave);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        this.scrollBy(1);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        this.scrollBy(-1);
      } else if (e.key === 'Enter' && this.selected !== null) {
        e.preventDefault();
        const item = this.options.items[this.selected];
        if (item) this.options.onActivate?.(item, this.selected);
      }
    };
    stage.addEventListener('keydown', onKeyDown);

    this.cleanupFns.push(() => {
      stage.removeEventListener('wheel', onWheel);
      stage.removeEventListener('pointerdown', onPointerDown);
      stage.removeEventListener('pointerenter', onEnter);
      stage.removeEventListener('pointerleave', onLeave);
      stage.removeEventListener('keydown', onKeyDown);
    });
  }
}
