import type { CRDTStore } from '../store/crdt';
import type { SyncDebugState } from '../types/canvas';
import { escapeHtml } from '../utils/sanitize';

export class SyncDebuggerDrawer {
  private container: HTMLElement;
  private store: CRDTStore;
  private isOpen: boolean = false;
  private lastTriggerEl: HTMLElement | null = null;
  private boundKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && this.isOpen) {
      this.close();
    }
  };
  private currentState: SyncDebugState;
  private boundResolveConflict = (e: Event) => {
    const { id, keepOther } = (e as CustomEvent).detail;
    this.store.resolveConflict(id, keepOther);
    this.updateContent();
  };

  constructor(store: CRDTStore) {
    this.store = store;
    this.currentState = store.getSyncDebugState();

    const existing = document.getElementById('syncDebuggerDrawer');
    if (existing) existing.remove();

    this.container = document.createElement('aside');
    this.container.id = 'syncDebuggerDrawer';
    this.container.className = 'sync-debugger-drawer';
    this.container.setAttribute('aria-label', 'CRDT Sync and Conflict Debugger');
    this.container.setAttribute('aria-hidden', 'true');
    this.container.setAttribute('inert', '');
    document.body.appendChild(this.container);

    this.render();
    window.addEventListener('keydown', this.boundKeyDown);

    this.store.onSyncDebugChange((state) => {
      this.currentState = state;
      if (this.isOpen) {
        this.updateContent();
      }
    });

    window.addEventListener('resolve-conflict', this.boundResolveConflict);
  }

  public destroy(): void {
    window.removeEventListener('keydown', this.boundKeyDown);
    window.removeEventListener('resolve-conflict', this.boundResolveConflict);
    this.container.remove();
  }

  public toggle(): void {
    if (this.isOpen) {
      this.close();
    } else {
      this.open();
    }
  }

  public open(): void {
    if (!this.isOpen && document.activeElement instanceof HTMLElement) {
      this.lastTriggerEl = document.activeElement;
    }
    this.isOpen = true;
    this.container.classList.add('open');
    this.container.setAttribute('aria-hidden', 'false');
    this.container.toggleAttribute('inert', false);
    this.updateContent();
    this.container.querySelector<HTMLElement>('#btnCloseDebugger')?.focus();
  }

  public close(): void {
    this.isOpen = false;
    this.container.classList.remove('open');
    this.container.setAttribute('aria-hidden', 'true');
    this.container.toggleAttribute('inert', true);
    this.lastTriggerEl?.focus();
    this.lastTriggerEl = null;
  }

  private render(): void {
    this.container.innerHTML = `
      <div class="drawer-header">
        <div class="drawer-title-group">
          <svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" stroke="currentColor" fill="none" stroke-width="2">
            <path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/>
          </svg>
          <h2 class="drawer-title">CRDT Sync &amp; Conflict Debugger</h2>
        </div>
        <button type="button" id="btnCloseDebugger" class="btn-close-drawer" aria-label="Close sync debugger">&times;</button>
      </div>

      <div class="drawer-body">
        <!-- System Guarantees Badge -->
        <div class="guarantee-banner">
          <span class="guarantee-tag">Single Y.Doc (CRDT GC)</span>
          <span class="guarantee-tag">Y.Text Character Diffing</span>
          <span class="guarantee-tag">Tracked Local Origin</span>
        </div>

        <!-- Connection & Transports -->
        <div class="debug-section">
          <h3 class="debug-heading">Transports & Persistence</h3>
          <div class="transport-grid">
            <div class="transport-card">
              <div class="transport-label">Primary WebSocket Relay</div>
              <div class="transport-val" id="dbgWsStatus">Connected (Port 3000)</div>
            </div>
            <div class="transport-card">
              <div class="transport-label">Secondary WebRTC P2P</div>
              <div class="transport-val" id="dbgWebrtcStatus">Inactive</div>
              <button type="button" id="dbgBtnToggleWebrtc" class="btn-micro-action">Toggle WebRTC</button>
            </div>
            <div class="transport-card">
              <div class="transport-label">IndexedDB Persistence</div>
              <div class="transport-val" id="dbgIdbStatus">Synced (Offline Survivor)</div>
            </div>
            <div class="transport-card">
              <div class="transport-label">Pending Local Mutations</div>
              <div class="transport-val" id="dbgPendingCount">0 changes queued</div>
            </div>
          </div>
        </div>

        <!-- Tier A2: Network Controls Panel -->
        <div class="debug-section">
          <h3 class="debug-heading">Network Controls</h3>
          <div class="chaos-buttons-grid">
            <button type="button" id="dbgChaosNormal" class="btn-chaos active">Normal</button>
            <button type="button" id="dbgChaosOffline" class="btn-chaos">Simulate Offline</button>
            <button type="button" id="dbgChaosFlaky" class="btn-chaos">Flaky Network</button>
            <button type="button" id="dbgChaosReconnect" class="btn-chaos">Force Reconnect</button>
          </div>
        </div>

        <!-- Tier A3: Version Snapshots & History Slider -->
        <div class="debug-section">
          <div class="section-title-row">
            <h3 class="debug-heading">Version Snapshots & History (Tier A3)</h3>
            <button type="button" id="dbgBtnTakeSnapshot" class="btn-micro-action">+ Take Snapshot</button>
          </div>
          <div id="dbgSnapshotList" class="snapshot-list">
            <div class="empty-state">No saved snapshots yet. Take one to scrub history.</div>
          </div>
        </div>

        <!-- Active Conflicts Section -->
        <div class="debug-section">
          <div class="section-title-row">
            <h3 class="debug-heading">Active Scalar Conflicts (<span id="dbgConflictCount">0</span>)</h3>
          </div>
          <div id="dbgConflictList" class="conflict-list">
            <div class="empty-state">No active scalar conflicts detected.</div>
          </div>
        </div>

        <!-- Live Merge Log Section (Deep Observer) -->
        <div class="debug-section">
          <div class="section-title-row">
            <h3 class="debug-heading">Live CRDT Merge Log</h3>
            <span class="text-subtle">Last Sync: <span id="dbgLastSync">Just now</span></span>
          </div>
          <div id="dbgMergeLog" class="merge-log-list">
            <div class="empty-state">Waiting for peer operations...</div>
          </div>
        </div>
      </div>
    `;

    document.getElementById('btnCloseDebugger')?.addEventListener('click', () => this.close());
    document.getElementById('dbgBtnToggleWebrtc')?.addEventListener('click', () => {
      this.store.toggleWebrtc();
      this.updateContent();
    });

    // Chaos Handlers
    document.getElementById('dbgChaosNormal')?.addEventListener('click', () => {
      this.store.setChaosMode('none');
      this.updateContent();
    });
    document.getElementById('dbgChaosOffline')?.addEventListener('click', () => {
      this.store.setChaosMode('offline');
      this.updateContent();
    });
    document.getElementById('dbgChaosFlaky')?.addEventListener('click', () => {
      this.store.setChaosMode('flaky');
      this.updateContent();
    });
    document.getElementById('dbgChaosReconnect')?.addEventListener('click', () => {
      this.store.setChaosMode('none');
      this.updateContent();
    });

    // Snapshot Handlers
    document.getElementById('dbgBtnTakeSnapshot')?.addEventListener('click', () => {
      this.store.createSnapshot();
      this.updateContent();
    });
  }

  private updateContent(): void {
    const wsEl = document.getElementById('dbgWsStatus');
    const webrtcEl = document.getElementById('dbgWebrtcStatus');
    const idbEl = document.getElementById('dbgIdbStatus');
    const pendingEl = document.getElementById('dbgPendingCount');
    const lastSyncEl = document.getElementById('dbgLastSync');
    const conflictCountEl = document.getElementById('dbgConflictCount');
    const conflictListEl = document.getElementById('dbgConflictList');
    const mergeLogEl = document.getElementById('dbgMergeLog');
    const snapshotListEl = document.getElementById('dbgSnapshotList');
    const toggleWebrtcBtn = document.getElementById('dbgBtnToggleWebrtc');

    if (wsEl) {
      wsEl.textContent = this.store.connectionStatus === 'connected' ? 'Connected (Relay :3000)' : this.store.connectionStatus.toUpperCase();
      wsEl.className = `transport-val status-${this.store.connectionStatus}`;
    }

    if (webrtcEl) {
      webrtcEl.textContent = this.currentState.webrtcActive ? 'Active (P2P Mesh)' : 'Inactive';
      webrtcEl.style.color = this.currentState.webrtcActive ? 'var(--accent-emerald)' : 'var(--text-secondary)';
    }

    if (toggleWebrtcBtn) {
      toggleWebrtcBtn.textContent = this.currentState.webrtcActive ? 'Disable WebRTC' : 'Enable WebRTC';
      toggleWebrtcBtn.setAttribute('aria-pressed', String(this.currentState.webrtcActive));
    }

    if (idbEl) {
      idbEl.textContent = this.currentState.indexedDbSynced ? 'Synced (IndexedDB Ready)' : 'Syncing...';
    }

    if (pendingEl) {
      pendingEl.textContent = `${this.currentState.pendingChanges} mutation(s) uncommitted`;
      pendingEl.style.color = this.currentState.pendingChanges > 0 ? 'var(--accent-amber)' : 'var(--accent-emerald)';
    }

    if (lastSyncEl) {
      lastSyncEl.textContent = this.currentState.lastSyncAt ? new Date(this.currentState.lastSyncAt).toLocaleTimeString() : 'Never';
    }

    // Render Snapshots
    const snapshots = this.store.getSnapshots();
    if (snapshotListEl) {
      if (snapshots.length === 0) {
        snapshotListEl.innerHTML = '<div class="empty-state">No saved snapshots yet. Take one to scrub history.</div>';
      } else {
        snapshotListEl.innerHTML = snapshots.map((s) => `
          <div class="snapshot-row">
            <span class="snapshot-label">${escapeHtml(s.label)}</span>
            <button class="btn-micro-restore" data-snapshot-id="${escapeHtml(s.id)}">Restore</button>
          </div>
        `).join('');
        snapshotListEl.querySelectorAll('.btn-micro-restore').forEach((btn) => {
          btn.addEventListener('click', () => {
            const snapId = btn.getAttribute('data-snapshot-id');
            if (snapId) {
              window.dispatchEvent(new CustomEvent('restore-snapshot', { detail: { id: snapId } }));
            }
          });
        });
      }
    }

    // Render Active Conflicts
    const conflicts = Array.from(this.store.getActiveConflicts().values());
    if (conflictCountEl) conflictCountEl.textContent = conflicts.length.toString();

    if (conflictListEl) {
      if (conflicts.length === 0) {
        conflictListEl.innerHTML = '<div class="empty-state">No scalar conflicts. All properties converged cleanly.</div>';
      } else {
        conflictListEl.innerHTML = conflicts.map(c => {
          const safeId = escapeHtml(c.elementId);
          const safeField = escapeHtml(c.field);
          const safeWinning = escapeHtml(JSON.stringify(c.winning) ?? '');
          const safeLosingJson = escapeHtml(JSON.stringify(c.losing) ?? '');
          const safeLosingText = escapeHtml(String(c.losing ?? ''));
          return `
          <div class="conflict-item">
            <div class="conflict-info">
              <span class="conflict-badge">COLLISION</span>
              <span class="conflict-field">Property: <strong>${safeField}</strong> on #${escapeHtml(c.elementId.slice(0, 8))}</span>
              <span class="conflict-details">Converged: <code>${safeWinning}</code> | Local: <code>${safeLosingJson}</code></span>
            </div>
            <div class="conflict-actions">
              <button class="btn-resolve-win" data-conflict-id="${safeId}" data-keep-other="false">Keep Merged</button>
              <button class="btn-resolve-lose" data-conflict-id="${safeId}" data-keep-other="true">Keep Other (${safeLosingText})</button>
            </div>
          </div>
        `;
        }).join('');
        conflictListEl.querySelectorAll('.btn-resolve-win, .btn-resolve-lose').forEach((btn) => {
          btn.addEventListener('click', () => {
            const id = btn.getAttribute('data-conflict-id');
            const keepOther = btn.getAttribute('data-keep-other') === 'true';
            if (id) {
              window.dispatchEvent(new CustomEvent('resolve-conflict', { detail: { id, keepOther } }));
            }
          });
        });
      }
    }

    // Render Merge Log
    if (mergeLogEl) {
      if (this.currentState.mergeLog.length === 0) {
        mergeLogEl.innerHTML = '<div class="empty-state">Waiting for remote peer mutations...</div>';
      } else {
        mergeLogEl.innerHTML = this.currentState.mergeLog.slice(0, 20).map(m => `
          <div class="merge-log-row">
            <span class="log-time">${escapeHtml(new Date(m.timestamp).toLocaleTimeString().slice(0, 8))}</span>
            <span class="log-origin">${escapeHtml(m.remoteOrigin.slice(0, 10))}</span>
            <span class="log-desc">mutated <strong>${escapeHtml(m.field)}</strong> on #${escapeHtml(m.elementId.slice(0, 10))}</span>
          </div>
        `).join('');
      }
    }
  }
}
