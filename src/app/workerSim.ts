import type { CanvasEngine } from '../canvas/controller';
import type { CRDTStore } from '../store/crdt';
import type { UserPresence } from '../types/canvas';
import type { ShowToastFn } from './types';

interface SimWorker {
  id: number;
  name: string;
  color: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
}

/**
 * Manages the live 1,000-worker simulation loop and periodic batched CRDT position ticks.
 */
export class WorkerSimulationController {
  private active = false;
  private rafId: number | null = null;
  private lastCrdtTick = 0;
  private workers: SimWorker[] = [];
  private elementIds: string[] = [];

  public isActive(): boolean {
    return this.active;
  }

  public getActiveWorkerEntries(): Array<{ id: number; presence: UserPresence }> {
    if (!this.active) return [];
    return this.workers.map((w) => ({
      id: w.id,
      presence: {
        name: w.name,
        color: w.color,
        cursor: { x: Math.round(w.x), y: Math.round(w.y) },
        selectedIds: []
      }
    }));
  }

  public stop(syncPeers?: () => void): void {
    this.active = false;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.workers = [];
    this.elementIds = [];
    syncPeers?.();
  }

  public toggle(opts: {
    store: CRDTStore;
    primaryEngine: CanvasEngine;
    getSecondaryEngine: () => CanvasEngine | null;
    isDualMode: () => boolean;
    getPrimaryPeers: () => Map<number, UserPresence>;
    syncPrimaryPeers: () => void;
    showToast: ShowToastFn;
  }): void {
    const btn = document.getElementById('btnSimulate1000Workers');
    if (this.active) {
      this.stop(opts.syncPrimaryPeers);
      if (btn) {
        btn.classList.remove('btn-accent-active');
        btn.innerHTML = '<span>👥 1000 Workers</span>';
      }
      opts.showToast('Stopped 1,000-worker simulation', 'info');
      return;
    }

    const { store, primaryEngine } = opts;
    this.active = true;
    const cam = primaryEngine.getCamera();

    if (store.getAllElements().size < 200) {
      store.spawnStressTest(250, cam.x, cam.y);
    }

    this.elementIds = Array.from(store.getAllElements().keys()).filter((id) => {
      const el = store.getAllElements().get(id);
      return Boolean(el && !el.deleted && el.type !== 'connector');
    });

    const colors = ['#3b82f6', '#ec4899', '#10b981', '#f59e0b', '#8b5cf6', '#06b6d4', '#f43f5e'];
    this.workers = [];
    const simPeerEntries: Array<{ id: number; presence: UserPresence }> = [];
    for (let i = 0; i < 1000; i++) {
      const angle = (i / 1000) * Math.PI * 2;
      const dist = 120 + ((i * 73) % 1400);
      const sx = cam.x + Math.cos(angle) * dist;
      const sy = cam.y + Math.sin(angle) * (dist * 0.65);
      const color = colors[i % colors.length];
      const name = `Worker-${i + 1}`;
      const id = 50000 + i;
      this.workers.push({
        id,
        name,
        color,
        x: sx,
        y: sy,
        vx: ((i % 7) - 3) * 1.4 || 1.2,
        vy: (((i * 3) % 7) - 3) * 1.2 || -1.1
      });
      simPeerEntries.push({
        id,
        presence: {
          name,
          color,
          cursor: { x: Math.round(sx), y: Math.round(sy) },
          selectedIds: []
        }
      });
    }

    const persistentSimPeers = new Map<number, UserPresence>(opts.getPrimaryPeers());
    for (const entry of simPeerEntries) {
      persistentSimPeers.set(entry.id, entry.presence);
    }

    if (btn) {
      btn.classList.add('btn-accent-active');
      btn.innerHTML = '<span>👥 Stop 1000</span>';
    }
    opts.showToast('Live 1,000-worker simulation active (60 FPS)', 'success');

    this.lastCrdtTick = performance.now();
    let lastSimFrameAt = 0;
    const step = (now: number) => {
      if (!this.active) return;

      if (now - lastSimFrameAt < 15.5) {
        this.rafId = requestAnimationFrame(step);
        return;
      }
      lastSimFrameAt = now;

      const minX = cam.x - 1600;
      const maxX = cam.x + 1600;
      const minY = cam.y - 1000;
      const maxY = cam.y + 1000;

      for (let i = 0; i < this.workers.length; i++) {
        const w = this.workers[i];
        w.x += w.vx;
        w.y += w.vy;
        if (w.x < minX || w.x > maxX) w.vx = -w.vx;
        if (w.y < minY || w.y > maxY) w.vy = -w.vy;
        const c = simPeerEntries[i].presence.cursor!;
        c.x = w.x;
        c.y = w.y;
      }

      primaryEngine.setPeers(persistentSimPeers);
      const secEngine = opts.getSecondaryEngine();
      if (opts.isDualMode() && secEngine) {
        secEngine.markDirty();
      }

      if (now - this.lastCrdtTick >= 250 && this.elementIds.length > 0) {
        this.lastCrdtTick = now;
        const batch: Array<{ id: string; x: number; y: number }> = [];
        const all = store.getAllElements();
        const baseIdx = Math.floor(now / 250) % this.elementIds.length;
        for (let k = 0; k < Math.min(16, this.elementIds.length); k++) {
          const id = this.elementIds[(baseIdx + k * 13) % this.elementIds.length];
          const el = all.get(id);
          if (el && !el.locked) {
            batch.push({
              id,
              x: el.x + ((k % 2 === 0 ? 1 : -1) * 4),
              y: el.y + ((k % 3 === 0 ? 1 : -1) * 3)
            });
          }
        }
        if (batch.length > 0) {
          store.updateElementsPositions(batch);
        }
      }

      this.rafId = requestAnimationFrame(step);
    };

    this.rafId = requestAnimationFrame(step);
  }
}
