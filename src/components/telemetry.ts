import type { ConnectionStatus } from '../types/canvas';

export interface TelemetryCallbacks {
  onToggleConnection?: () => void;
  onToggleCulling?: (enabled: boolean) => void;
}

export class TelemetryHUD {
  private container: HTMLElement;
  private isCullingEnabled = true;
  private connectionStatus: ConnectionStatus = 'connecting';
  private stats: { total: number; visible: number; culled: number; drawTimeMs?: number; peers?: number } = {
    total: 0,
    visible: 0,
    culled: 0
  };
  private callbacks: TelemetryCallbacks;

  // Cached DOM elements
  private elFps: HTMLElement | null = null;
  private elFrameTime: HTMLElement | null = null;
  private elBudgetBar: HTMLElement | null = null;
  private elSummary: HTMLElement | null = null;
  private elTotal: HTMLElement | null = null;
  private elVisible: HTMLElement | null = null;
  private elCulled: HTMLElement | null = null;
  private elStatusBadge: HTMLElement | null = null;
  private elStatusText: HTMLElement | null = null;
  private elToggleOffline: HTMLElement | null = null;
  private elToggleCulling: HTMLElement | null = null;

  // Rock-solid FPS & Frame Time Stabilization
  private frameCount = 0;
  private windowStartTime = performance.now();
  private smoothedFps = 0;
  private smoothedFrameTime = 0;
  private lastDisplayedFps = 0;
  private lastDisplayedFrameTime = 0;
  private readonly sampleIntervalMs = 350; // Refresh display every 350ms to eliminate nervous flickering
  private lastRenderedCounts = { total: -1, visible: -1, culled: -1 };

  constructor(container: HTMLElement, callbacks: TelemetryCallbacks = {}) {
    this.container = container;
    this.callbacks = callbacks;
    this.render();
    this.startFpsLoop();
  }

  public setConnectionStatus(status: ConnectionStatus): void {
    this.connectionStatus = status;
    this.updateStatusPill();
  }

  private liveDrawTimeMs = 0;

  public setDrawTimeMs(ms: number): void {
    this.liveDrawTimeMs = ms;
  }

  public setStats(stats: { total: number; visible: number; culled: number; drawTimeMs?: number; peers?: number }): void {
    this.stats = stats;
    if (stats.drawTimeMs !== undefined) {
      this.liveDrawTimeMs = stats.drawTimeMs;
    }
    this.updateObjectCounts();
  }

  public setCulling(enabled: boolean): void {
    this.isCullingEnabled = enabled;
    if (this.elToggleCulling) {
      this.elToggleCulling.textContent = `Culling: ${enabled ? 'ON' : 'OFF'}`;
      this.elToggleCulling.className = `hud-btn ${enabled ? 'active' : ''}`;
    }
  }

  private startFpsLoop(): void {
    const tick = (now: number) => {
      this.frameCount++;
      const elapsed = now - this.windowStartTime;

      if (elapsed >= this.sampleIntervalMs) {
        const measuredFps = (this.frameCount * 1000) / elapsed;
        const measuredFrameTime = elapsed / this.frameCount;

        if (this.smoothedFps === 0) {
          this.smoothedFps = measuredFps;
          this.smoothedFrameTime = measuredFrameTime;
        } else {
          // Exponential Moving Average filter (70% previous, 30% new window sample)
          this.smoothedFps = this.smoothedFps * 0.7 + measuredFps * 0.3;
          this.smoothedFrameTime = this.smoothedFrameTime * 0.7 + measuredFrameTime * 0.3;
        }

        // Lock onto standard target refresh rates when running smoothly within ±2.5 FPS margin
        let stableFps = Math.round(this.smoothedFps);
        if (Math.abs(this.smoothedFps - 60) <= 2.2) stableFps = 60;
        else if (Math.abs(this.smoothedFps - 120) <= 2.8) stableFps = 120;
        else if (Math.abs(this.smoothedFps - 144) <= 3.2) stableFps = 144;
        else if (Math.abs(this.smoothedFps - 165) <= 3.5) stableFps = 165;
        else if (Math.abs(this.smoothedFps - 240) <= 4.0) stableFps = 240;

        // Deadband filter: don't change displayed number for jitter under 2 FPS
        if (this.lastDisplayedFps === 0 || Math.abs(stableFps - this.lastDisplayedFps) >= 2) {
          this.lastDisplayedFps = stableFps;
        }

        const stableFt = parseFloat(this.smoothedFrameTime.toFixed(1));
        if (this.lastDisplayedFrameTime === 0 || Math.abs(stableFt - this.lastDisplayedFrameTime) >= 0.3) {
          this.lastDisplayedFrameTime = stableFt;
        }

        this.updateFpsDisplay(this.lastDisplayedFps, this.lastDisplayedFrameTime);

        this.frameCount = 0;
        this.windowStartTime = now;
      }

      requestAnimationFrame(tick);
    };

    requestAnimationFrame(tick);
  }

  private render(): void {
    this.container.innerHTML = `
      <div class="telemetry-card" id="telemetryCard">
        <div class="hud-header">
          <div class="hud-header-left">
            <span class="hud-title">REALTIME TELEMETRY</span>
            <div id="hudStatusBadge" class="status-pill status-connecting" role="status" aria-live="polite">
              <span class="status-dot" aria-hidden="true"></span>
              <span id="hudStatusText">Connecting</span>
            </div>
            <span id="hudCollapsedSummary" class="hud-collapsed-summary">60 FPS • 16.6ms</span>
          </div>
          <button type="button" id="btnCollapseHud" class="btn-hud-toggle" title="Minimize / Expand Telemetry HUD" aria-label="Toggle Telemetry HUD" aria-expanded="true" aria-controls="hudBodyContent">▾</button>
        </div>

        <div id="hudBodyContent" class="hud-body">
          <div class="hud-metrics-row">
            <div class="hud-metric">
              <span class="hud-label">FPS</span>
              <span id="hudFpsValue" class="hud-value hud-fps">60</span>
            </div>
            <div class="hud-metric">
              <span class="hud-label">FRAME TIME</span>
              <div class="frame-time-group">
                <span id="hudFrameTimeValue" class="hud-value">16.6ms</span>
                <div class="budget-bar-container" title="Budget: 16.7ms for 60fps">
                  <div id="hudBudgetBar" class="budget-bar" style="width: 50%;"></div>
                </div>
              </div>
            </div>
          </div>

          <div class="hud-stats-grid">
            <div class="hud-stat-box">
              <span class="stat-num" id="hudTotalObjects">0</span>
              <span class="stat-lbl">Total Objects</span>
            </div>
            <div class="hud-stat-box">
              <span class="stat-num" id="hudVisibleObjects">0</span>
              <span class="stat-lbl">Visible (In View)</span>
            </div>
            <div class="hud-stat-box">
              <span class="stat-num" id="hudCulledObjects">0</span>
              <span class="stat-lbl">Culled</span>
            </div>
          </div>

          <div class="hud-controls">
            <button type="button" id="hudToggleCulling" class="hud-btn active" title="Toggle frustum culling on/off" aria-pressed="true">
              Culling: ON
            </button>
            <button type="button" id="hudToggleOffline" class="hud-btn hud-btn-offline" title="Simulate dropping/reconnecting network" aria-pressed="false">
              Simulate Offline
            </button>
          </div>
        </div>
      </div>
    `;

    // Cache element references once to avoid querySelector in the render loop
    this.elFps = this.container.querySelector('#hudFpsValue');
    this.elFrameTime = this.container.querySelector('#hudFrameTimeValue');
    this.elBudgetBar = this.container.querySelector('#hudBudgetBar');
    this.elSummary = this.container.querySelector('#hudCollapsedSummary');
    this.elTotal = this.container.querySelector('#hudTotalObjects');
    this.elVisible = this.container.querySelector('#hudVisibleObjects');
    this.elCulled = this.container.querySelector('#hudCulledObjects');
    this.elStatusBadge = this.container.querySelector('#hudStatusBadge');
    this.elStatusText = this.container.querySelector('#hudStatusText');
    this.elToggleOffline = this.container.querySelector('#hudToggleOffline');
    this.elToggleCulling = this.container.querySelector('#hudToggleCulling');

    const card = this.container.querySelector('#telemetryCard') as HTMLElement | null;
    const toggleBtn = this.container.querySelector('#btnCollapseHud') as HTMLButtonElement | null;
    const toggleCollapse = (e: Event) => {
      e.stopPropagation();
      const collapsed = card?.classList.toggle('collapsed') ?? false;
      if (toggleBtn) {
        toggleBtn.textContent = collapsed ? '▸' : '▾';
        toggleBtn.setAttribute('aria-expanded', String(!collapsed));
      }
    };
    toggleBtn?.addEventListener('click', toggleCollapse);
    card?.addEventListener('click', (e) => {
      if (card?.classList.contains('collapsed')) {
        toggleCollapse(e);
      }
    });

    this.elToggleCulling?.addEventListener('click', () => {
      this.isCullingEnabled = !this.isCullingEnabled;
      this.setCulling(this.isCullingEnabled);
      this.callbacks.onToggleCulling?.(this.isCullingEnabled);
    });

    this.elToggleOffline?.addEventListener('click', () => {
      this.callbacks.onToggleConnection?.();
    });
  }

  private updateFpsDisplay(fps: number, frameTimeMs: number): void {
    if (this.elFps) {
      this.elFps.textContent = `${fps}`;
      this.elFps.style.color =
        fps >= 55 ? 'var(--accent-emerald)' : fps >= 30 ? 'var(--accent-amber)' : 'var(--accent-rose)';
    }
    const drawMs = this.liveDrawTimeMs;
    const drawLabel = `${drawMs.toFixed(1)}ms draw`;
    if (this.elFrameTime) {
      this.elFrameTime.textContent = `${frameTimeMs}ms • ${drawLabel}`;
    }
    if (this.elSummary) {
      const peersPart = this.stats.peers ? ` • ${this.stats.peers} peers` : '';
      this.elSummary.textContent = `${fps} FPS • ${drawLabel}${peersPart}`;
    }
    if (this.elBudgetBar) {
      const pct = Math.min(100, Math.max(8, Math.round((frameTimeMs / 16.7) * 100)));
      this.elBudgetBar.style.width = `${pct}%`;
      this.elBudgetBar.style.backgroundColor =
        frameTimeMs <= 17.5
          ? 'var(--accent-emerald)'
          : frameTimeMs <= 33
            ? 'var(--accent-amber)'
            : 'var(--accent-rose)';
    }
  }

  private updateObjectCounts(): void {
    if (
      this.lastRenderedCounts.total === this.stats.total &&
      this.lastRenderedCounts.visible === this.stats.visible &&
      this.lastRenderedCounts.culled === this.stats.culled
    ) {
      return; // Skip DOM writes if counts haven't changed
    }
    this.lastRenderedCounts = { ...this.stats };

    if (this.elTotal) this.elTotal.textContent = this.stats.total.toLocaleString();
    if (this.elVisible) this.elVisible.textContent = this.stats.visible.toLocaleString();
    if (this.elCulled) this.elCulled.textContent = this.stats.culled.toLocaleString();
  }

  private updateStatusPill(): void {
    if (!this.elStatusBadge || !this.elStatusText) return;

    this.elStatusBadge.className = `status-pill status-${this.connectionStatus}`;
    if (this.connectionStatus === 'connected') {
      this.elStatusText.textContent = 'Connected (Syncing)';
      if (this.elToggleOffline) this.elToggleOffline.textContent = 'Go Offline';
    } else if (this.connectionStatus === 'reconnecting') {
      this.elStatusText.textContent = 'Reconnecting...';
      if (this.elToggleOffline) this.elToggleOffline.textContent = 'Cancel';
    } else {
      this.elStatusText.textContent = 'Offline (Local Only)';
      if (this.elToggleOffline) this.elToggleOffline.textContent = 'Reconnect';
    }
  }
}
