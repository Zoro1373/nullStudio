export interface LaunchReelOptions {
  onTransitionStart?: (skipped: boolean) => void;
  onComplete: () => void;
}

interface ReelBeat {
  id: string;
  durationMs: number;
}

const BEATS: ReelBeat[] = [
  { id: 'beat-draw', durationMs: 700 },
  { id: 'beat-sync', durationMs: 700 },
  { id: 'beat-execute', durationMs: 700 },
  { id: 'beat-canvas', durationMs: 900 },
  { id: 'beat-engine', durationMs: 1400 },
  { id: 'beat-flow', durationMs: 1350 },
  { id: 'beat-01', durationMs: 750 },
  { id: 'beat-02', durationMs: 750 },
  { id: 'beat-03', durationMs: 750 },
  { id: 'beat-brand', durationMs: 1200 }
];

export class LaunchReel {
  private container: HTMLElement;
  private onTransitionStart?: (skipped: boolean) => void;
  private onComplete: () => void;
  private timerId: number | null = null;
  private finishTimerId: number | null = null;
  private finished = false;
  private boundKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') this.finish(true);
  };

  constructor(container: HTMLElement, options: LaunchReelOptions) {
    this.container = container;
    this.onTransitionStart = options.onTransitionStart;
    this.onComplete = options.onComplete;
  }

  public start(): void {
    if (this.timerId !== null) {
      window.clearTimeout(this.timerId);
      this.timerId = null;
    }
    if (this.finishTimerId !== null) {
      window.clearTimeout(this.finishTimerId);
      this.finishTimerId = null;
    }

    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) {
      this.finished = true;
      this.container.innerHTML = '';
      this.onTransitionStart?.(true);
      this.onComplete();
      return;
    }

    this.finished = false;
    this.render();
    window.addEventListener('keydown', this.boundKeyDown);
    this.playBeat(0);
  }

  private render(): void {
    this.container.innerHTML = `
      <div id="launchReelOverlay" class="launch-reel-overlay" role="dialog" aria-modal="true" aria-label="Product launch preview">
        <!-- Beat 1a: Draw -->
        <div class="reel-scene reel-bg-blue" data-beat="beat-draw">
          <div class="reel-word-giant">Draw</div>
          <div class="reel-sub-mono">SpatialGrid • 10,000+ objects at 60 fps</div>
        </div>

        <!-- Beat 1b: Sync -->
        <div class="reel-scene reel-bg-rose" data-beat="beat-sync">
          <div class="reel-word-giant">Sync</div>
          <div class="reel-sub-mono">yjs.doc → offline-first CRDT convergence</div>
        </div>

        <!-- Beat 1c: Execute -->
        <div class="reel-scene reel-bg-amber" data-beat="beat-execute">
          <div class="reel-word-giant">Execute</div>
          <div class="reel-sub-mono">Kahn topological DAG • dry-run &amp; live HTTP</div>
        </div>

        <!-- Beat 1d: All from One Canvas -->
        <div class="reel-scene reel-bg-obsidian" data-beat="beat-canvas">
          <div style="font-family:var(--font-display);font-size:clamp(2.2rem,6vw,4rem);font-weight:600;letter-spacing:-0.025em;text-align:center;">
            <div>All from</div>
            <div class="reel-highlight-box">One Canvas</div>
          </div>
        </div>

        <!-- Beat 2: One engine -->
        <div class="reel-scene reel-bg-light" data-beat="beat-engine">
          <div style="font-family:var(--font-display);font-size:clamp(2.2rem,5vw,3.4rem);font-weight:600;letter-spacing:-0.025em;">
            One <span style="color:#2563EB;">engine</span>
          </div>
          <div class="reel-code-window">
            <div class="reel-code-bar">
              <div class="reel-code-dots"><span></span><span></span><span></span></div>
              <span>src/store/crdt.ts</span>
            </div>
            <div class="reel-code-body">
              <span style="color:#3B82F6;">const</span> store = <span style="color:#A6A8B1;">new</span> CRDTStore({ room: <span style="color:#4CC38A;">'nullstudio-hq'</span> });
            </div>
          </div>
          <div class="reel-pills-row">
            <span class="reel-method-pill" style="animation-delay:40ms;">.createElement()</span>
            <span class="reel-method-pill" style="animation-delay:90ms;">.undoLocal()</span>
            <span class="reel-method-pill" style="animation-delay:140ms;">.runDAG()</span>
            <span class="reel-method-pill" style="animation-delay:190ms;">.clusterAI()</span>
            <span class="reel-method-pill" style="animation-delay:240ms;">.exportSVG()</span>
          </div>
          <div style="margin-top:16px;font-size:0.875rem;color:#50535C;">
            Every canvas command, CRDT-backed and offline-safe
          </div>
        </div>

        <!-- Beat 3: Ideas in, workflows out -->
        <div class="reel-scene reel-bg-blue" data-beat="beat-flow">
          <div style="font-family:var(--font-display);font-size:clamp(2rem,4.5vw,3rem);font-weight:600;letter-spacing:-0.025em;">
            Ideas in. <span style="color:#BFDBFE;">Workflows out</span>
          </div>
          <div class="reel-flow-row">
            <div class="reel-doc-card">
              <div style="color:#BFDBFE;margin-bottom:8px;">sticky.note</div>
              <div>Trigger: PR Merged</div>
              <div style="opacity:0.8;margin-top:4px;">Cluster &amp; assign</div>
            </div>
            <div class="reel-flow-node" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg>
            </div>
            <div class="reel-doc-card">
              <div style="color:#4CC38A;margin-bottom:8px;">dag.graph</div>
              <div>6 nodes sorted</div>
              <div style="opacity:0.8;margin-top:4px;">DLQ replay ready</div>
            </div>
          </div>
          <div class="reel-terminal-bar">
            <div><span style="color:#7C7F89;">&gt;</span> workflow.runSimulation(<span style="color:#4CC38A;">'live'</span>)</div>
            <div style="color:#4CC38A;margin-top:4px;">6/6 steps converged • 0.06 ms spatial query</div>
          </div>
        </div>

        <!-- Beat 4a: 01 -->
        <div class="reel-scene reel-bg-amber" data-beat="beat-01">
          <div class="reel-watermark-num">01</div>
          <div class="reel-word-giant">0.06 ms</div>
          <div class="reel-sub-mono">SpatialGrid.query(viewportBounds) at 10,000 objects</div>
        </div>

        <!-- Beat 4b: 02 -->
        <div class="reel-scene reel-bg-rose" data-beat="beat-02">
          <div class="reel-watermark-num">02</div>
          <div class="reel-word-giant">Zero data loss</div>
          <div class="reel-sub-mono">y-indexeddb + append-only .bin journal compaction</div>
        </div>

        <!-- Beat 4c: 03 -->
        <div class="reel-scene reel-bg-teal" data-beat="beat-03">
          <div class="reel-watermark-num">03</div>
          <div class="reel-word-giant">Local synthesis</div>
          <div class="reel-sub-mono">summarize • mindmap • cluster • duplicates • tasks</div>
        </div>

        <!-- Beat 5: Brand Reveal -->
        <div class="reel-scene reel-bg-obsidian" data-beat="beat-brand">
          <div class="reel-brand-lockup">
            <img src="/icon.svg" alt="" aria-hidden="true" width="52" height="52" />
            <div class="reel-brand-title">Null<span class="reel-brand-accent">Studio</span><span class="reel-brand-slash">//</span></div>
          </div>
          <div class="reel-sub-mono" style="color:#A6A8B1;">
            Offline-first canvas • Yjs CRDT • 60 fps
          </div>
        </div>

        <div class="reel-controls">
          <div class="reel-progress-track" aria-hidden="true">
            <div id="reelProgressFill" class="reel-progress-fill"></div>
          </div>
          <button type="button" id="reelSkipBtn" class="reel-skip-btn" aria-label="Skip intro animation">Skip Intro (Esc)</button>
        </div>

        <div class="reel-transition-aura" aria-hidden="true"></div>
      </div>
    `;

    this.container.querySelector('#reelSkipBtn')?.addEventListener('click', () => this.finish(true));
  }

  private playBeat(idx: number): void {
    if (this.finished) return;
    if (idx >= BEATS.length) {
      this.finish(false);
      return;
    }

    const beat = BEATS[idx];
    const overlay = this.container.querySelector('#launchReelOverlay');
    if (!overlay) return;

    overlay.querySelectorAll('.reel-scene').forEach((s) => s.classList.remove('is-active'));
    const active = overlay.querySelector(`[data-beat="${beat.id}"]`);
    if (active) active.classList.add('is-active');

    const progress = this.container.querySelector('#reelProgressFill') as HTMLElement | null;
    if (progress) {
      progress.style.width = `${Math.round(((idx + 1) / BEATS.length) * 100)}%`;
    }

    this.timerId = window.setTimeout(() => this.playBeat(idx + 1), beat.durationMs);
  }

  public finish(skipped = false): void {
    if (this.finished) return;
    this.finished = true;
    if (this.timerId !== null) {
      window.clearTimeout(this.timerId);
      this.timerId = null;
    }
    window.removeEventListener('keydown', this.boundKeyDown);

    const overlay = this.container.querySelector('#launchReelOverlay');
    this.onTransitionStart?.(skipped);

    if (overlay) {
      if (skipped) {
        overlay.classList.add('is-quick-exit');
      }
      overlay.classList.add('is-finished');
      const exitDurationMs = skipped ? 400 : 820;
      this.finishTimerId = window.setTimeout(() => {
        this.finishTimerId = null;
        this.container.innerHTML = '';
        this.onComplete();
      }, exitDurationMs);
    } else {
      this.container.innerHTML = '';
      this.onComplete();
    }
  }
}
