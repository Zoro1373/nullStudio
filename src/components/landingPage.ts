import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { TEMPLATES_GALLERY } from '../templates/gallery';
import { getTheme, toggleTheme } from '../utils/theme';

gsap.registerPlugin(ScrollTrigger);

export interface LandingPageCallbacks {
  onCreateWorkspace: () => void;
  onOpenDashboard: () => void;
  onOpenTemplate: (templateKey: string) => void;
  onReplayIntro?: () => void;
}

const ICONS = {
  grid: '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/></svg>',
  sync: '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/></svg>',
  workflow: '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="3"/><circle cx="18" cy="6" r="3"/><circle cx="12" cy="18" r="3"/><path d="M8.5 7.5 11 15.5"/><path d="M15.5 7.5 13 15.5"/></svg>',
  diagram: '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
  database: '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14a9 3 0 0 0 18 0V5"/><path d="M3 12a9 3 0 0 0 18 0"/></svg>',
  export: '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>',
  sun: '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>',
  moon: '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>'
};

/* ---------- Procedural Sketch-to-Painting Engine (1000 x 560) ---------- */
const W = 1000;
const H = 560;
type Pt = [number, number];
type Shape = { pts: Pt[]; fill: string; len: number };

function rng(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    return (((Math.imul(seed ^ (seed >>> 15), 1 | seed) + 0) >>> 0) / 4294967296);
  };
}

function buildPainting(seed = 5): Shape[] {
  const r = rng(seed);
  const out: Shape[] = [];
  const add = (pts: Pt[], fill: string) => {
    let len = 0;
    for (let i = 1; i < pts.length; i++) {
      len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    }
    out.push({ pts, fill, len });
  };
  const ridge = (base: number, amp: number, f: number, fill: string) => {
    const s = r() * 9;
    const pts: Pt[] = [];
    for (let x = 0; x <= W; x += 20) {
      pts.push([x, base - amp * (Math.sin(x * f + s) * 0.6 + Math.sin(x * f * 2.3 + s * 2) * 0.4)]);
    }
    pts.push([W, H], [0, H]);
    add(pts, fill);
  };

  // Sun
  add(
    Array.from({ length: 41 }, (_, i) => [
      720 + 70 * Math.cos((i / 40) * 6.283),
      150 + 70 * Math.sin((i / 40) * 6.283)
    ] as Pt),
    '#ffc857'
  );
  ridge(330, 110, 0.006, '#93a8e0');
  ridge(380, 70, 0.009, '#6a9c86');
  add([[0, 425], [W, 425], [W, H], [0, H]], '#7fd0e6');
  ridge(465, 38, 0.012, '#2f6b4f');

  for (let i = 0; i < 7; i++) {
    const x = 60 + i * 150 + r() * 60;
    const y = 470 + r() * 50;
    const s = 0.8 + r() * 0.8;
    add([[x, y - 120 * s], [x + 34 * s, y - 40 * s], [x - 34 * s, y - 40 * s]], '#1d4d3a');
    add([[x, y - 80 * s], [x + 48 * s, y], [x - 48 * s, y]], '#245c45');
  }

  for (let i = 0; i < 4; i++) {
    const x = 250 + i * 70 + r() * 30;
    const y = 120 + r() * 60;
    add([[x - 14, y - 4], [x, y + 3], [x + 14, y - 4]], 'rgba(0,0,0,0)');
  }

  return out;
}

function paintCanvas(ctx: CanvasRenderingContext2D, shapes: Shape[], t: number, w: number, h: number): void {
  ctx.setTransform(w / W, 0, 0, h / H, 0, 0);
  ctx.fillStyle = '#fbf8f1';
  ctx.fillRect(0, 0, W, H);

  const a = Math.min(t / 0.55, 1); // pencil phase
  const f = Math.max((t - 0.45) / 0.55, 0); // colour phase

  if (f > 0) {
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, '#ffd9c2');
    g.addColorStop(0.6, '#bfe3ff');
    g.addColorStop(1, '#e8f6ff');
    ctx.globalAlpha = Math.min(f * 1.6, 1);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    ctx.globalAlpha = 1;
  }

  const total = shapes.reduce((s, x) => s + x.len, 0);
  let remain = a * total;
  let pen: Pt | null = null;
  const N = shapes.length;

  shapes.forEach((s, i) => {
    const tl = Math.min(Math.max(f * (N + 3) - i, 0), 1);
    if (tl > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, W * tl, H);
      ctx.clip();
      ctx.beginPath();
      s.pts.forEach((p, k) => (k ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
      ctx.closePath();
      ctx.fillStyle = s.fill;
      ctx.fill();
      ctx.restore();
    }

    if (remain <= 0) return;
    ctx.beginPath();
    ctx.moveTo(s.pts[0][0], s.pts[0][1]);
    pen = s.pts[0];
    for (let k = 1; k < s.pts.length && remain > 0; k++) {
      const [x0, y0] = s.pts[k - 1];
      const [x1, y1] = s.pts[k];
      const d = Math.hypot(x1 - x0, y1 - y0);
      if (d === 0) continue;
      const u = Math.min(remain / d, 1);
      pen = [x0 + (x1 - x0) * u, y0 + (y1 - y0) * u];
      ctx.lineTo(pen[0], pen[1]);
      remain -= d;
    }
    ctx.strokeStyle = `rgba(27,26,23,${1 - f * 0.6})`;
    ctx.lineWidth = 1.6;
    ctx.lineJoin = 'round';
    ctx.stroke();
  });

  if (pen && a < 1) {
    ctx.beginPath();
    ctx.arc(pen[0], pen[1], 5, 0, 6.283);
    ctx.fillStyle = '#ff5a36';
    ctx.fill();
  }
}

export class LandingPage {
  private container: HTMLElement;
  private callbacks: LandingPageCallbacks;
  private cleanupFns: Array<() => void> = [];

  constructor(container: HTMLElement, callbacks: LandingPageCallbacks) {
    this.container = container;
    this.callbacks = callbacks;
    this.render();
  }

  private render(): void {
    this.cleanup();

    const templateKeys = Object.keys(TEMPLATES_GALLERY).slice(0, 6);
    const isDark = getTheme() === 'dark';
    const manifesto =
      'Every great design starts as a blank canvas. Invite your team, pick a template, and watch the empty page turn into something worth sharing.';
    const manifestoHtml = manifesto
      .split(' ')
      .map((w) => `<span data-mw>${w}</span>`)
      .join('');

    this.container.innerHTML = `
      <div class="landing-root ns-landing">
        <header>
          <nav class="ns-nav" aria-label="Primary Navigation">
            <div class="ns-nav-inner">
              <a href="#top" class="ns-brand" aria-label="NullStudio Home">
                <img src="/icon.svg" alt="" aria-hidden="true" width="22" height="22" />
                <span>null<span class="ns-brand-accent">studio</span></span>
              </a>

              <div class="ns-nav-links">
                <a href="#templates">Templates</a>
                <a href="#layers3d">3D Engine</a>
                <a href="#architecture">Specs</a>
                <a href="#team">Teams</a>
              </div>

              <div class="ns-nav-actions">
                <button type="button" id="landingReplayIntro" class="ns-link-btn" title="Replay launch intro">Replay intro</button>
                <button type="button" id="landingBtnDashboard" class="ns-link-btn">Dashboard</button>
                <button type="button" id="landingThemeToggle" class="ns-icon-btn" title="Toggle theme" aria-label="Toggle light or dark theme" aria-pressed="${String(!isDark)}">
                  ${isDark ? ICONS.sun : ICONS.moon}
                </button>
                <button type="button" id="landingBtnCreateNav" class="ns-pill-btn is-dark">Start a canvas</button>
              </div>
            </div>
            <div class="ns-scroll-progress" aria-hidden="true"></div>
          </nav>
        </header>

        <main id="landingMain" tabindex="-1">
        <!-- HERO: sticky 3D stage scrubbed by ScrollTrigger -->
        <section id="top" class="ns-hero" aria-label="Hero showcase">
          <div class="ns-stage">
            <div class="ns-ambient-orb" aria-hidden="true"></div>

            <div class="ns-frame" aria-hidden="true">
              <canvas id="nsHeroCanvas" aria-hidden="true"></canvas>

              <div class="ns-depth-chip" style="left:22px;top:20px;">
                <span class="ns-chip-dot"></span>
                <span>CRDT Synced • 60 fps</span>
              </div>
              <div class="ns-depth-chip" style="right:22px;bottom:20px;">
                <span>SpatialGrid • 0.06 ms</span>
              </div>

              <span class="ns-cursor" style="left:22%;top:30%;background:#344cd9;">
                <svg aria-hidden="true" class="ns-cursor-arrow" viewBox="0 0 24 24" fill="currentColor"><path d="M3 3l7 18 3-7 7-3L3 3z"/></svg>
                Mira
              </span>
              <span class="ns-cursor" style="left:68%;top:58%;background:#0d7a4f;">
                <svg aria-hidden="true" class="ns-cursor-arrow" viewBox="0 0 24 24" fill="currentColor"><path d="M3 3l7 18 3-7 7-3L3 3z"/></svg>
                Arjun
              </span>
            </div>

            <div class="ns-copy">
              <h1>
                <span class="ns-line"><span>Draw together on</span></span>
                <span class="ns-line"><span>a blank <span class="sr-only">canvas</span><span class="ns-morph" aria-hidden="true"><span class="ns-morph-word"></span></span></span></span>
              </h1>
              <p class="ns-sub">
                Templates to start fast. A shared CRDT canvas where your whole team sketches, diagrams, and runs workflows live.
              </p>
              <div class="ns-cta-row">
                <button type="button" id="landingHeroCreate" class="ns-pill-btn is-dark">Start a canvas</button>
                <a href="#templates" class="ns-pill-btn is-ghost" style="text-decoration:none;">Browse templates</a>
              </div>
            </div>

            <div class="ns-scroll-hint" aria-hidden="true">Scroll to paint &amp; expand</div>
          </div>
        </section>

        <!-- MANIFESTO: word-by-word scrubbed reveal -->
        <section class="ns-man" id="team">
          <div class="ns-kicker">Multiplayer Philosophy</div>
          <p>${manifestoHtml}</p>
        </section>

        <!-- 3D LAYERED ENGINE SHOWCASE -->
        <section class="ns-section" id="layers3d">
          <div class="ns-section-head">
            <div class="ns-kicker">3D Architecture Stack</div>
            <h2 class="ns-section-title">Three synchronized planes under every stroke</h2>
            <p class="ns-section-lead">
              Scroll to separate the live stack—viewport culling, offline Yjs convergence, and topological workflow execution work together without blocking the main thread.
            </p>
          </div>

          <div class="ns-layers-split">
            <div class="ns-stack-viewport">
              <div class="ns-stack-rig" id="nsStackRig">
                <div class="ns-stack-layer" data-layer="0" style="z-index:1;">
                  <div>
                    <div class="ns-layer-tag">Layer 01 • Render Plane</div>
                    <div class="ns-layer-title">SpatialGrid 2D Index</div>
                  </div>
                  <div class="ns-layer-meta">
                    <span>250×250 world cells</span>
                    <span>10,000+ objects @ 60 fps</span>
                  </div>
                </div>

                <div class="ns-stack-layer" data-layer="1" style="z-index:2;">
                  <div>
                    <div class="ns-layer-tag">Layer 02 • State Plane</div>
                    <div class="ns-layer-title">Yjs CRDT &amp; Isolated Undo</div>
                  </div>
                  <div class="ns-layer-meta">
                    <span>IndexedDB + .bin journal</span>
                    <span>LOCAL_ORIGIN Ctrl+Z</span>
                  </div>
                </div>

                <div class="ns-stack-layer" data-layer="2" style="z-index:3;">
                  <div>
                    <div class="ns-layer-tag">Layer 03 • Execution Plane</div>
                    <div class="ns-layer-title">Kahn DAG &amp; AI Synthesis</div>
                  </div>
                  <div class="ns-layer-meta">
                    <span>Dry-run &amp; live HTTP</span>
                    <span>DLQ replay &amp; clustering</span>
                  </div>
                </div>
              </div>
            </div>

            <div class="ns-layer-list">
              <div class="ns-layer-bullet">
                <h3>01. Constant-time spatial culling</h3>
                <p>Offscreen-cached dot grids, minimap radar, and 2D spatial hashing skip out-of-viewport geometry so panning stays effortless at scale.</p>
              </div>
              <div class="ns-layer-bullet">
                <h3>02. Zero-conflict offline convergence</h3>
                <p>Character-level Y.Text merges, soft tombstones, and scoped undo let peers edit disconnected and converge deterministically on reconnect.</p>
              </div>
              <div class="ns-layer-bullet">
                <h3>03. Executable workflows &amp; AI</h3>
                <p>Generate radial mind maps, cluster sticky notes into Kanban tasks, or run topological DAG pipelines with chaos testing and dead-letter replay.</p>
              </div>
            </div>
          </div>
        </section>

        <!-- SYSTEM INVARIANTS & CAPABILITIES -->
        <section class="ns-section" id="architecture">
          <div class="ns-section-head">
            <div class="ns-kicker">Benchmarks &amp; Invariants</div>
            <h2 class="ns-section-title">Engineered for speed, tested in real time</h2>
            <p class="ns-section-lead">Measured across the SpatialGrid engine, Yjs CRDT acceptance suite, and Node persistence relay.</p>
          </div>

          <div class="ns-grid-4" style="margin-bottom:28px;">
            <div class="ns-card-3d">
              <div class="ns-stat-num is-accent" data-count-to="0.06" data-count-decimals="2" data-count-suffix=" ms">0.06 ms</div>
              <div class="ns-stat-label">Spatial grid query</div>
              <div class="ns-stat-sub">Evaluates only visible bounds across 10,000+ objects.</div>
            </div>
            <div class="ns-card-3d">
              <div class="ns-stat-num" data-count-to="500" data-count-decimals="0" data-count-suffix=" ops">500 ops</div>
              <div class="ns-stat-label">Snapshot compaction</div>
              <div class="ns-stat-sub">Batched async writes to .bin journals with atomic snapshots.</div>
            </div>
            <div class="ns-card-3d">
              <div class="ns-stat-num" data-count-to="7" data-count-decimals="0" data-count-suffix=" / 7">7 / 7</div>
              <div class="ns-stat-label">CRDT invariants</div>
              <div class="ns-stat-sub">Y.Text merging, scalar badges, and user-scoped undo.</div>
            </div>
            <div class="ns-card-3d">
              <div class="ns-stat-num" data-count-to="6" data-count-decimals="0" data-count-suffix="">6</div>
              <div class="ns-stat-label">Export formats</div>
              <div class="ns-stat-sub">Vector SVG, PNG, PDF, Markdown, JSON v2, and task CSV.</div>
            </div>
          </div>

          <div class="ns-grid-3">
            <div class="ns-card-3d">
              <div class="ns-card-icon">${ICONS.grid}</div>
              <h3>Precision diagramming</h3>
              <p>Eight-point resize, rotation, marquee selection, alignment guides, snap-to-grid, and curved or elbow connectors.</p>
            </div>
            <div class="ns-card-3d">
              <div class="ns-card-icon">${ICONS.sync}</div>
              <h3>Dual-client &amp; 1,000-worker lab</h3>
              <p>Test CRDT convergence side-by-side with Alice &amp; Bob in-page, or stress-test 1,000 simulated concurrent peers.</p>
            </div>
            <div class="ns-card-3d">
              <div class="ns-card-icon">${ICONS.workflow}</div>
              <h3>Presentation &amp; voting</h3>
              <p>Turn slide frames into fullscreen presentations, resolve comment threads, and run ranked team voting sessions.</p>
            </div>
          </div>
        </section>

        <!-- TEMPLATES: launch directly into a pre-loaded CRDT board -->
        <section class="ns-section" id="templates">
          <div class="ns-section-head">
            <div class="ns-kicker">Blueprints</div>
            <h2 class="ns-section-title">Pick a template and start drawing</h2>
            <p class="ns-section-lead">Every blueprint opens an interactive NullStudio workspace pre-populated with nodes, connectors, and CRDT history.</p>
          </div>

          <div class="ns-grid-3">
            ${templateKeys
              .map((key) => {
                const tpl = TEMPLATES_GALLERY[key];
                return `
                  <button type="button" class="ns-card-3d ns-tpl-card" style="text-align:left;font-family:inherit;color:inherit;" data-template-key="${key}" aria-label="Use ${tpl.title} template (${tpl.nodes.length} nodes)">
                    <div>
                      <div class="ns-tpl-badge">${tpl.category} • ${tpl.nodes.length} nodes</div>
                      <h3 style="margin-top:8px;">${tpl.title}</h3>
                      <p>${tpl.description}</p>
                    </div>
                    <span class="ns-tpl-cta" aria-hidden="true">Use template →</span>
                  </button>
                `;
              })
              .join('')}
          </div>
        </section>

        <!-- FINALE -->
        <section class="ns-end" id="start">
          <h2>
            <span class="ns-line"><span>Your page is empty.</span></span>
            <span class="ns-line"><span class="ns-end-accent">Fill it in.</span></span>
          </h2>
          <div class="ns-end-actions">
            <button type="button" id="landingFooterCreate" class="ns-pill-btn is-accent" style="padding:14px 32px;font-size:0.95rem;">Open nullstudio</button>
            <button type="button" id="landingFooterDashboard" class="ns-pill-btn is-ghost" style="padding:14px 26px;font-size:0.95rem;">Open dashboard</button>
          </div>
        </section>
        </main>

        <footer class="ns-footer">
          <span>nullstudio • v2.0</span>
          <span>Yjs CRDT • SpatialGrid 60 fps • Offline-first PWA</span>
        </footer>
      </div>
    `;

    this.bindEvents();
    this.initChoreography();
  }

  private bindEvents(): void {
    const landingRoot = this.container.querySelector<HTMLElement>('.landing-root');

    this.container.querySelectorAll<HTMLAnchorElement>('.ns-nav-links a, .ns-cta-row a[href^="#"]').forEach((link) => {
      link.addEventListener('click', (e) => {
        const href = link.getAttribute('href');
        if (!href || !href.startsWith('#') || !landingRoot) return;
        const target = this.container.querySelector<HTMLElement>(href);
        if (target) {
          e.preventDefault();
          target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      });
    });

    document.getElementById('landingThemeToggle')?.addEventListener('click', () => {
      const next = toggleTheme();
      const btn = document.getElementById('landingThemeToggle');
      if (btn) {
        btn.innerHTML = next === 'dark' ? ICONS.sun : ICONS.moon;
        btn.setAttribute('aria-pressed', String(next === 'light'));
      }
    });

    document.getElementById('landingReplayIntro')?.addEventListener('click', () => this.callbacks.onReplayIntro?.());
    document.getElementById('landingBtnDashboard')?.addEventListener('click', () => this.callbacks.onOpenDashboard());
    document.getElementById('landingFooterDashboard')?.addEventListener('click', () => this.callbacks.onOpenDashboard());
    document.getElementById('landingBtnCreateNav')?.addEventListener('click', () => this.callbacks.onCreateWorkspace());
    document.getElementById('landingHeroCreate')?.addEventListener('click', () => this.callbacks.onCreateWorkspace());
    document.getElementById('landingFooterCreate')?.addEventListener('click', () => this.callbacks.onCreateWorkspace());

    this.container.querySelectorAll<HTMLElement>('.ns-tpl-card').forEach((card) => {
      const openTpl = () => {
        const key = card.getAttribute('data-template-key');
        if (key) this.callbacks.onOpenTemplate(key);
      };
      card.addEventListener('click', openTpl);
      card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openTpl();
        }
      });
    });
  }

  private initChoreography(): void {
    const scroller = this.container.querySelector<HTMLElement>('.landing-root');
    const canvas = this.container.querySelector<HTMLCanvasElement>('#nsHeroCanvas');
    const stage = this.container.querySelector<HTMLElement>('.ns-stage');
    const frame = this.container.querySelector<HTMLElement>('.ns-frame');
    const morphBox = this.container.querySelector<HTMLElement>('.ns-morph');
    const morphWord = this.container.querySelector<HTMLElement>('.ns-morph-word');

    if (!scroller || !canvas || !stage || !frame) return;

    const ctx2d = canvas.getContext('2d');
    if (!ctx2d) return;

    const shapes = buildPainting(5);
    const P = { a: 0, b: 0 }; // a: autoplay sketch, b: scroll completes painting
    const draw = () => paintCanvas(ctx2d, shapes, P.a * 0.45 + P.b * 0.55, canvas.width, canvas.height);

    const sizeCanvas = () => {
      const r = canvas.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return;
      const d = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(2, Math.round(r.width * d));
      canvas.height = Math.max(2, Math.round(r.height * d));
      draw();
    };

    const ro = new ResizeObserver(() => {
      sizeCanvas();
      ScrollTrigger.refresh();
    });
    ro.observe(canvas);
    sizeCanvas();

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    // 1. Morphing 3D word cycle
    const cleanupMorph = this.initMorphWord(morphBox, morphWord, reducedMotion);

    // 2. Interactive 3D tilt on hero canvas frame & 3D stack & cards
    const cleanup3D = this.init3DInteractions(scroller, stage, frame, reducedMotion);

    // 3. GSAP Timelines & ScrollTrigger choreography
    const q = (selector: string) => this.container.querySelectorAll<HTMLElement>(selector);

    const ctx = gsap.context(() => {
      if (reducedMotion) {
        P.a = 1;
        P.b = 1;
        draw();
        return;
      }

      // Arrival choreography (waits if LaunchReel currently covers #landingView)
      const playArrival = () => {
        gsap
          .timeline({ defaults: { ease: 'expo.out' } })
          .fromTo(q('.ns-nav'), { y: -28, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: 1.1 }, 0.1)
          .fromTo(q('.ns-hero .ns-line > span'), { yPercent: 115, rotate: 2.5 }, { yPercent: 0, rotate: 0, duration: 1.4, stagger: 0.12 }, 0.2)
          .fromTo(q('.ns-sub, .ns-cta-row'), { y: 16, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: 0.9, stagger: 0.1 }, 0.75)
          .fromTo(q('.ns-depth-chip'), { y: 12, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: 0.8, stagger: 0.12 }, 0.95)
          .to(P, { a: 1, duration: 6, ease: 'power1.inOut', onUpdate: draw }, 0.35);
      };

      let stagedObserver: MutationObserver | null = null;
      let arrivalPlayed = false;
      const triggerArrivalOnce = () => {
        if (arrivalPlayed) return;
        arrivalPlayed = true;
        playArrival();
      };

      const startCheckRaf = requestAnimationFrame(() => {
        if (this.container.classList.contains('is-reel-staged')) {
          stagedObserver = new MutationObserver(() => {
            if (!this.container.classList.contains('is-reel-staged')) {
              stagedObserver?.disconnect();
              stagedObserver = null;
              triggerArrivalOnce();
            }
          });
          stagedObserver.observe(this.container, { attributes: true, attributeFilter: ['class'] });
        } else {
          triggerArrivalOnce();
        }
      });
      this.cleanupFns.push(() => {
        cancelAnimationFrame(startCheckRaf);
        stagedObserver?.disconnect();
      });

      // Drifting multiplayer cursors
      q('.ns-cursor').forEach((node, idx) => {
        gsap.to(node, {
          x: 'random(-110,110)',
          y: 'random(-65,65)',
          duration: 3 + idx * 0.9,
          repeat: -1,
          yoyo: true,
          ease: 'sine.inOut'
        });
      });

      // Scroll-driven sticky stage: frame expands to full bleed, copy blurs away, painting finishes
      gsap
        .timeline({
          scrollTrigger: {
            trigger: q('.ns-hero')[0],
            scroller,
            start: 'top top',
            end: 'bottom bottom',
            scrub: 0.9
          }
        })
        .to(frame, { top: 0, right: 0, bottom: 0, left: 0, borderRadius: 0, rotateX: 0, rotateY: 0, ease: 'power2.inOut', duration: 1 }, 0)
        .to(P, { b: 1, ease: 'none', duration: 1, onUpdate: draw }, 0)
        .to(q('.ns-copy'), { y: () => -window.innerHeight * 0.16, scale: 0.92, autoAlpha: 0, filter: 'blur(10px)', ease: 'power1.in', duration: 0.45 }, 0.05)
        .to(q('.ns-cursor, .ns-depth-chip, .ns-scroll-hint'), { autoAlpha: 0, duration: 0.25 }, 0.55);

      // Word-by-word scrubbed manifesto
      gsap.fromTo(
        q('[data-mw]'),
        { opacity: 0.12 },
        {
          opacity: 1,
          stagger: 0.08,
          ease: 'none',
          scrollTrigger: {
            trigger: q('.ns-man')[0],
            scroller,
            start: 'top 78%',
            end: 'bottom 45%',
            scrub: true
          }
        }
      );

      // 3D Stacked Architecture Deck separates along Z & Y axes on scroll
      const layers = q('.ns-stack-layer');
      if (layers.length === 3) {
        gsap
          .timeline({
            scrollTrigger: {
              trigger: q('#layers3d')[0],
              scroller,
              start: 'top 75%',
              end: 'bottom 45%',
              scrub: 0.8
            }
          })
          .fromTo(layers[0], { y: 12, z: -20 }, { y: 74, z: -90, ease: 'none' }, 0)
          .fromTo(layers[1], { y: 0, z: 0 }, { y: 0, z: 0, ease: 'none' }, 0)
          .fromTo(layers[2], { y: -12, z: 20 }, { y: -74, z: 90, ease: 'none' }, 0);
      }

      // Count-up stats on scroll
      q('[data-count-to]').forEach((el) => {
        ScrollTrigger.create({
          trigger: el,
          scroller,
          start: 'top 86%',
          once: true,
          onEnter: () => this.animateCounter(el)
        });
      });

      // Finale masked line rise
      gsap.fromTo(
        q('.ns-end h2 .ns-line > span'),
        { yPercent: 115 },
        {
          yPercent: 0,
          duration: 1.3,
          stagger: 0.09,
          ease: 'expo.out',
          scrollTrigger: {
            trigger: q('.ns-end')[0],
            scroller,
            start: 'top 75%',
            once: true
          }
        }
      );

      // Top hairline scroll progress
      const progressBar = q('.ns-scroll-progress')[0];
      if (progressBar) {
        gsap.to(progressBar, {
          scaleX: 1,
          ease: 'none',
          scrollTrigger: {
            trigger: scroller,
            scroller,
            start: 'top top',
            end: () => `${Math.max(1, scroller.scrollHeight - scroller.clientHeight)} top`,
            scrub: true
          }
        });
      }
    }, this.container);

    const raf = requestAnimationFrame(() => ScrollTrigger.refresh());

    this.cleanupFns.push(() => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      ctx.revert();
      cleanupMorph();
      cleanup3D();
    });
  }

  private initMorphWord(
    box: HTMLElement | null,
    wordEl: HTMLElement | null,
    reducedMotion: boolean
  ): () => void {
    const words = ['canvas', 'poster', 'deck', 'brand', 'workflow'];
    if (!box || !wordEl) return () => {};

    let idx = 0;
    let active = true;
    let timerId: number | null = null;

    const renderWord = (text: string) => {
      wordEl.innerHTML = Array.from(text)
        .map((c) => `<span class="ns-ch">${c === ' ' ? '&nbsp;' : c}</span>`)
        .join('');
    };

    renderWord(words[0]);
    box.style.width = `${wordEl.offsetWidth}px`;

    document.fonts?.ready.then(() => {
      if (active) {
        box.style.width = `${wordEl.offsetWidth}px`;
      }
    });

    if (reducedMotion) return () => { active = false; };

    timerId = window.setInterval(() => {
      if (!active || document.hidden) return;
      const chars = Array.from(wordEl.children);
      gsap.to(chars, {
        yPercent: -105,
        rotateX: 80,
        opacity: 0,
        filter: 'blur(6px)',
        duration: 0.45,
        stagger: 0.03,
        ease: 'power3.in',
        onComplete: () => {
          if (!active) return;
          idx = (idx + 1) % words.length;
          renderWord(words[idx]);
          const nextWidth = wordEl.offsetWidth;
          gsap.to(box, { width: nextWidth, duration: 0.7, ease: 'expo.inOut' });
          gsap.fromTo(
            Array.from(wordEl.children),
            { yPercent: 105, rotateX: -80, opacity: 0, filter: 'blur(6px)' },
            {
              yPercent: 0,
              rotateX: 0,
              opacity: 1,
              filter: 'blur(0px)',
              duration: 0.9,
              stagger: 0.045,
              ease: 'expo.out',
              delay: 0.1,
              clearProps: 'filter'
            }
          );
        }
      });
    }, 3200);

    return () => {
      active = false;
      if (timerId !== null) window.clearInterval(timerId);
      gsap.killTweensOf(box);
      gsap.killTweensOf(Array.from(wordEl.children));
    };
  }

  private init3DInteractions(
    scroller: HTMLElement,
    stage: HTMLElement,
    frame: HTMLElement,
    reducedMotion: boolean
  ): () => void {
    if (reducedMotion) return () => {};

    const cleanups: Array<() => void> = [];

    // Hero 3D subtle perspective tilt (damps automatically as frame scrolls to full-bleed)
    const rxTo = gsap.quickTo(frame, 'rotateX', { duration: 0.55, ease: 'power3.out' });
    const ryTo = gsap.quickTo(frame, 'rotateY', { duration: 0.55, ease: 'power3.out' });

    const onStageMove = (e: PointerEvent) => {
      const heroEl = this.container.querySelector<HTMLElement>('.ns-hero');
      const heroHeight = heroEl ? heroEl.offsetHeight - window.innerHeight : 1;
      const scrollRatio = Math.min(1, Math.max(0, scroller.scrollTop / Math.max(1, heroHeight)));
      const damp = Math.max(0, 1 - scrollRatio * 2.2);
      if (damp <= 0.02) {
        rxTo(0);
        ryTo(0);
        return;
      }
      const rect = stage.getBoundingClientRect();
      const nx = (e.clientX - rect.left) / rect.width - 0.5;
      const ny = (e.clientY - rect.top) / rect.height - 0.5;
      rxTo(-ny * 5.5 * damp);
      ryTo(nx * 6.5 * damp);
    };

    const onStageLeave = () => {
      rxTo(0);
      ryTo(0);
    };

    stage.addEventListener('pointermove', onStageMove, { passive: true });
    stage.addEventListener('pointerleave', onStageLeave);
    cleanups.push(() => {
      stage.removeEventListener('pointermove', onStageMove);
      stage.removeEventListener('pointerleave', onStageLeave);
    });

    // 3D Stack Rig pointer parallax
    const stackRig = this.container.querySelector<HTMLElement>('#nsStackRig');
    const stackViewport = this.container.querySelector<HTMLElement>('.ns-stack-viewport');
    if (stackRig && stackViewport) {
      const onStackMove = (e: PointerEvent) => {
        const rect = stackViewport.getBoundingClientRect();
        const nx = (e.clientX - rect.left) / rect.width - 0.5;
        const ny = (e.clientY - rect.top) / rect.height - 0.5;
        stackRig.style.transform = `rotateX(${18 - ny * 10}deg) rotateY(${-16 + nx * 14}deg) rotateZ(2deg)`;
      };
      const onStackLeave = () => {
        stackRig.style.transform = 'rotateX(18deg) rotateY(-16deg) rotateZ(2deg)';
      };
      stackViewport.addEventListener('pointermove', onStackMove, { passive: true });
      stackViewport.addEventListener('pointerleave', onStackLeave);
      cleanups.push(() => {
        stackViewport.removeEventListener('pointermove', onStackMove);
        stackViewport.removeEventListener('pointerleave', onStackLeave);
      });
    }

    // 3D Card tilt + spotlight sheen
    this.container.querySelectorAll<HTMLElement>('.ns-card-3d').forEach((card) => {
      const onMove = (e: PointerEvent) => {
        const r = card.getBoundingClientRect();
        const px = (e.clientX - r.left) / r.width;
        const py = (e.clientY - r.top) / r.height;
        card.style.setProperty('--mx', `${(px * 100).toFixed(1)}%`);
        card.style.setProperty('--my', `${(py * 100).toFixed(1)}%`);
        card.style.setProperty('--rx', `${((0.5 - py) * 6).toFixed(2)}deg`);
        card.style.setProperty('--ry', `${((px - 0.5) * 6).toFixed(2)}deg`);
      };
      const onLeave = () => {
        card.style.setProperty('--rx', '0deg');
        card.style.setProperty('--ry', '0deg');
      };
      card.addEventListener('pointermove', onMove, { passive: true });
      card.addEventListener('pointerleave', onLeave);
      cleanups.push(() => {
        card.removeEventListener('pointermove', onMove);
        card.removeEventListener('pointerleave', onLeave);
      });
    });

    return () => cleanups.forEach((fn) => fn());
  }

  private animateCounter(el: HTMLElement): void {
    if (el.dataset.counted === 'true') return;
    el.dataset.counted = 'true';

    const target = parseFloat(el.dataset.countTo || '0');
    const decimals = parseInt(el.dataset.countDecimals || '0', 10);
    const suffix = el.dataset.countSuffix || '';
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      el.textContent = `${target.toFixed(decimals)}${suffix}`;
      return;
    }
    const obj = { val: 0 };

    gsap.to(obj, {
      val: target,
      duration: 0.75,
      ease: 'expo.out',
      onUpdate: () => {
        el.textContent = `${obj.val.toFixed(decimals)}${suffix}`;
      },
      onComplete: () => {
        el.textContent = `${target.toFixed(decimals)}${suffix}`;
      }
    });
  }

  private cleanup(): void {
    this.cleanupFns.forEach((fn) => fn());
    this.cleanupFns = [];
  }
}
