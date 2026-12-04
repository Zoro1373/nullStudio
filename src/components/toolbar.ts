import type { ConnectionStatus, ElementType, UserPresence } from '../types/canvas';
import { escapeHtml } from '../utils/sanitize';
import { showConfirm } from './studioModal';

export interface ToolbarCallbacks {
  onToolSelect: (tool: 'select' | 'sticky' | 'rectangle' | 'circle' | 'text' | 'connector' | 'pan' | 'frame') => void;
  onAddElement: (type: ElementType, color: string) => void;
  onColorChange: (color: string) => void;
  onUndo: () => void;
  onRedo: () => void;
  onDeleteSelected: () => void;
  onDuplicateSelected?: () => void;
  onGroupSelected?: () => void;
  onUngroupSelected?: () => void;
  onAlign?: (alignment: 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom') => void;
  onDistribute?: (direction: 'horizontal' | 'vertical') => void;
  onBringToFront?: () => void;
  onSendToBack?: () => void;
  onLockToggle?: () => void;
  onToggleSnapGrid?: () => boolean;
  onToggleLayers?: () => void;
  onToggleAi?: () => void;
  onToggleComments?: () => void;
  onToggleVoting?: () => void;
  onToggleTasks?: () => void;
  onToggleTimeline?: () => void;
  onToggleNotifications?: () => void;
  onStartPresentation?: () => void;
  onSpawn500: (count: number) => void;
  onSimulate1000Workers?: () => void;
  onClearBoard: () => void;
  onToggleDualClient: () => void;
  onResetView: () => void;
  onToggleDebugger?: () => void;
  onFitContent?: () => void;
  onZoomIn?: () => void;
  onZoomOut?: () => void;
  onZoomReset?: () => void;
  onToggleMinimap?: () => void;
  onExportPNG?: () => void;
  onExportSVG?: () => void;
  onExportPDF?: () => void;
  onExportMarkdown?: () => void;
  onExportJSON?: () => void;
  onExportCSV?: () => void;
  onImportJSON?: () => void;
  onTakeSnapshot?: () => void;
  onShare?: () => void;
  onInstallApp?: () => void;
  onToggleTheme?: () => void;
}

export class CollaborativeToolbar {
  private container: HTMLElement;
  private currentTool: 'select' | 'sticky' | 'rectangle' | 'circle' | 'text' | 'connector' | 'pan' | 'frame' = 'select';
  private currentColor: string = '#fef08a';
  private callbacks: ToolbarCallbacks;
  private isDualMode: boolean = false;
  private isSnapGridActive: boolean = false;
  private localUser: { name: string; color: string } = { name: 'Alice (Client A)', color: '#3b82f6' };

  constructor(container: HTMLElement, callbacks: ToolbarCallbacks) {
    this.container = container;
    this.callbacks = callbacks;
    this.render();
  }

  public setTool(tool: 'select' | 'sticky' | 'rectangle' | 'circle' | 'text' | 'connector' | 'pan' | 'frame'): void {
    this.currentTool = tool;
    this.container.querySelectorAll('.tool-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-tool') === tool);
    });
  }

  public setColor(color: string): void {
    this.currentColor = color;
    this.container.querySelectorAll('.color-dot').forEach((dot) => {
      dot.classList.toggle('active', dot.getAttribute('data-color') === color);
    });
  }

  public setZoom(zoom: number): void {
    const label = document.getElementById('btnZoomReset');
    if (label) {
      label.textContent = `${Math.round(zoom * 100)}%`;
    }
  }

  public setSyncStatus(status: ConnectionStatus): void {
    const pill = document.getElementById('headerSyncStatus');
    const textEl = document.getElementById('headerSyncStatusText');
    if (!pill || !textEl) return;

    pill.classList.remove('sync-connected', 'sync-connecting', 'sync-reconnecting', 'sync-offline');
    if (status === 'connected') {
      pill.classList.add('sync-connected');
      textEl.textContent = 'Live Sync';
    } else if (status === 'connecting') {
      pill.classList.add('sync-connecting');
      textEl.textContent = 'Connecting';
    } else if (status === 'reconnecting') {
      pill.classList.add('sync-reconnecting');
      textEl.textContent = 'Reconnecting';
    } else {
      pill.classList.add('sync-offline');
      textEl.textContent = 'Offline Local';
    }
  }

  public setLocalUser(name: string, color: string): void {
    this.localUser = { name, color };
    this.renderPresenceAvatars(new Map());
  }

  public setPeers(peers: Map<number, UserPresence>): void {
    this.renderPresenceAvatars(peers);
  }

  private renderPresenceAvatars(peers: Map<number, UserPresence>): void {
    const host = document.getElementById('headerPresenceAvatars');
    if (!host) return;

    const avatars: Array<{ name: string; color: string }> = [
      { name: this.localUser.name || 'You', color: this.localUser.color || '#3b82f6' }
    ];

    for (const peer of peers.values()) {
      if (avatars.length >= 50) break;
      avatars.push({
        name: peer.name || 'Peer',
        color: peer.color || '#ec4899'
      });
    }

    const visibleLimit = 4;
    const shown = avatars.slice(0, visibleLimit);
    const overflow = peers.size > visibleLimit - 1 ? Math.max(0, peers.size - (visibleLimit - 1)) : 0;

    let html = shown
      .map((u) => {
        const cleanName = escapeHtml(u.name);
        const cleanColor = escapeHtml(u.color);
        const initial = escapeHtml((u.name.trim()[0] || '?').toUpperCase());
        return `<span class="header-avatar-chip" style="background:${cleanColor};" title="${cleanName}">${initial}</span>`;
      })
      .join('');

    if (overflow > 0) {
      html += `<span class="header-avatar-overflow" title="${overflow} more active collaborators">+${overflow}</span>`;
    }

    host.innerHTML = html;
  }

  public setDualMode(active: boolean): void {
    this.isDualMode = active;
    const btn = document.getElementById('btnDualClientToggle');
    if (btn) {
      btn.classList.toggle('btn-accent-active', active);
      btn.innerHTML = active
        ? `<svg viewBox="0 0 24 24" width="15" height="15" stroke="currentColor" fill="none" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"></rect><line x1="12" y1="3" x2="12" y2="21"></line></svg> Single View`
        : `<svg viewBox="0 0 24 24" width="15" height="15" stroke="currentColor" fill="none" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"></rect><line x1="12" y1="3" x2="12" y2="21"></line></svg> In-Page Simulation`;
    }
  }

  public updateSelectionState(_hasSelection: boolean, selectionCount: number): void {
    const countEl = document.getElementById('selectionCountTag');
    if (countEl && selectionCount > 0) {
      countEl.textContent = `${selectionCount} selected`;
    }
  }

  public setExportBusy(busy: boolean, label: string = 'Exporting...'): void {
    const btn = document.getElementById('btnExportMenu') as HTMLButtonElement | null;
    const textEl = document.getElementById('btnExportLabel');
    if (btn) {
      btn.disabled = busy;
      btn.classList.toggle('btn-busy', busy);
    }
    if (textEl) {
      textEl.innerHTML = busy ? escapeHtml(label) : 'Export &#9662;';
    }
  }

  private render(): void {
    this.container.innerHTML = `
      <div class="toolbar-wrapper studio-header-row">
        <!-- Left: Brand & Board Info -->
        <div class="brand-section">
          <div class="brand-logo" title="Collab Canva 2.0 — Hybrid WebGL Studio">
            <img src="/icon.svg" alt="Collab Canva 2.0" class="brand-crest-img" width="22" height="22" />
            <span class="brand-text coc-display">Collab <span class="accent-gold">Canva</span></span>
            <span class="brand-ver-pill">2.0</span>
          </div>
          <span class="header-divider"></span>
          <span class="app-title-editable" id="docTitle" contenteditable="true" spellcheck="false" title="Click to rename board">Clan War Room</span>
          <span class="badge-offline-first" id="brandPersistenceBadge" title="Offline-First IndexedDB Persistent">Synced</span>
        </div>

        <!-- Center: Cursor Mode, Undo/Redo/Edit & Zoom Controls -->
        <div class="tools-center-section">
          <div class="tools-group studio-header-cluster">
            <button class="tool-btn active" data-tool="select" title="Select & Marquee Box (V)">
              <svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" fill="none" stroke-width="2"><path d="M3 3l7 18 3-7 7-3L3 3z"></path></svg>
            </button>
            <button class="tool-btn" data-tool="pan" title="Pan Hand Tool (H / Space)">
              <svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" fill="none" stroke-width="2"><path d="M18 11V6a2 2 0 0 0-4 0v5"></path><path d="M14 10V4a2 2 0 0 0-4 0v6"></path><path d="M10 10.5V6a2 2 0 0 0-4 0v8"></path><path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.83L7 15"></path></svg>
            </button>
          </div>

          <div class="history-group studio-header-cluster">
            <button id="btnUndo" class="btn-action btn-icon-only" title="User-Isolated Undo (Ctrl+Z)">
              <svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" fill="none" stroke-width="2"><path d="M3 7v6h6"></path><path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"></path></svg>
            </button>
            <button id="btnRedo" class="btn-action btn-icon-only" title="Redo (Ctrl+Y)">
              <svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" fill="none" stroke-width="2"><path d="M21 7v6h-6"></path><path d="M3 17a9 9 0 0 1 9-9 9 9 0 0 1 6 2.3l3 2.7"></path></svg>
            </button>
            <button id="btnDeleteSelected" class="btn-action btn-icon-only text-danger" title="Delete Selected (Del)">
              <svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" fill="none" stroke-width="2"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
            </button>
            <button id="btnClearBoard" class="btn-action text-danger" title="Clear Entire Canvas (Ctrl+Z to undo)">
              <svg viewBox="0 0 24 24" width="13" height="13" stroke="currentColor" fill="none" stroke-width="2"><path d="M3 6h18"></path><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path><line x1="10" y1="11" x2="10" y2="17"></line><line x1="14" y1="11" x2="14" y2="17"></line></svg>
              <span>Clear</span>
            </button>
          </div>

          <div class="zoom-controls-group studio-header-cluster" aria-label="Zoom Controls">
            <button id="btnZoomOut" class="btn-action btn-icon-only" title="Zoom Out">&minus;</button>
            <button id="btnZoomReset" class="btn-action btn-zoom-readout" title="Reset Zoom to 100%">100%</button>
            <button id="btnZoomIn" class="btn-action btn-icon-only" title="Zoom In">+</button>
            <button id="btnFitView" class="btn-action" title="Fit Board to Screen (0)">Fit</button>
          </div>
        </div>

        <!-- Right: Presence Avatars, Sync Status & Drawer/Export Triggers -->
        <div class="actions-group actions-right-section">
          <div id="headerPresenceAvatars" class="header-presence-group" title="Active collaborators"></div>

          <button id="headerSyncStatus" class="header-sync-pill sync-offline" title="CRDT Sync Status & Debugger">
            <span class="header-sync-dot"></span>
            <span id="headerSyncStatusText">Offline Local</span>
          </button>

          <!-- AI Assistant (hidden while mocked AI backend is disabled) -->
          <button id="btnToggleAiAssistant" class="btn-action btn-ai-sparkle hidden-feature" style="display:none;" hidden title="AI Assistant: Summarize, Mindmap, Cluster, Deduplicate">
            <svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" fill="none" stroke-width="2"><path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"></path></svg>
            <span>AI Assist</span>
          </button>

          <button id="btnToggleLayers" class="btn-action" title="Layers Panel">
            <svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" fill="none" stroke-width="2"><polygon points="12 2 2 7 12 12 22 7 12 2"></polygon><polyline points="2 17 12 22 22 17"></polyline><polyline points="2 12 12 17 22 12"></polyline></svg>
            <span>Layers</span>
          </button>

          <div class="team-dropdown-wrapper">
            <button id="btnTeamMenu" class="btn-action" title="Team Collaboration (Comments, Votes, Tasks, Timeline)">
              <svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" fill="none" stroke-width="2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path><circle cx="9" cy="7" r="4"></circle><path d="M23 21v-2a4 4 0 0 0-3-3.87"></path><path d="M16 3.13a4 4 0 0 1 0 7.75"></path></svg>
              <span>Team &#9662;</span>
              <span id="navVotingBadge" class="nav-badge-pulse" style="display:none;"></span>
            </button>
            <div id="teamDropdownMenu" class="team-menu-card" style="display:none;">
              <button class="team-menu-item" id="btnToggleComments">
                <svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" fill="none" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path></svg>
                <span>Comments &amp; Threads</span>
              </button>
              <button class="team-menu-item" id="btnToggleVoting">
                <svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" fill="none" stroke-width="2"><path d="M18 10V6a2 2 0 0 0-2-2H8a2 2 0 0 0-2 2v4"></path><rect x="4" y="10" width="16" height="10" rx="2"></rect></svg>
                <span>Voting Sessions</span>
              </button>
              <button class="team-menu-item" id="btnToggleTasks">
                <svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" fill="none" stroke-width="2"><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"></path><rect x="8" y="2" width="8" height="4" rx="1" ry="1"></rect></svg>
                <span>Task Backlog</span>
              </button>
              <button class="team-menu-item" id="btnToggleTimeline">
                <svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" fill="none" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>
                <span>Activity Timeline</span>
              </button>
            </div>
          </div>

          <button id="btnStartPresentation" class="btn-action btn-pres" title="Launch Presentation Mode">
            <svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" fill="none" stroke-width="2"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>
            <span>Present</span>
          </button>

          <div class="export-dropdown-wrapper">
            <button id="btnExportMenu" class="btn-action" title="Export / Import Canvas">
              <svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" fill="none" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>
              <span id="btnExportLabel">Export &#9662;</span>
            </button>
            <div id="exportDropdownMenu" class="export-menu-card" style="display:none;">
              <button class="export-menu-item" id="menuExportPNG">📷 High-Res PNG</button>
              <button class="export-menu-item" id="menuExportSVG">📐 Vector SVG</button>
              <button class="export-menu-item" id="menuExportPDF">📄 Printable PDF</button>
              <button class="export-menu-item" id="menuExportMD">📝 Markdown Notes</button>
              <button class="export-menu-item" id="menuExportJSON">📦 Board JSON</button>
              <button class="export-menu-item" id="menuExportCSV">📊 Tasks CSV</button>
              <div class="export-menu-divider"></div>
              <button class="export-menu-item" id="menuImportJSON">📥 Import JSON Board</button>
              <div class="export-menu-divider"></div>
              <button class="export-menu-item text-danger" id="menuClearBoard">🗑️ Clear Canvas</button>
            </div>
          </div>

          <button id="btnShareApp" class="btn-action btn-share-primary" title="Copy shareable board URL">
            <svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" fill="none" stroke-width="2"><circle cx="18" cy="5" r="3"></circle><circle cx="6" cy="12" r="3"></circle><circle cx="18" cy="19" r="3"></circle><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"></line><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"></line></svg>
            <span>Share</span>
          </button>
        </div>
      </div>
    `;

    this.renderPresenceAvatars(new Map());
    this.bindEvents();
  }

  private bindEvents(): void {
    // Sanitize inline board title edits to plain text
    const titleEl = document.getElementById('docTitle');
    titleEl?.addEventListener('blur', () => {
      const clean = (titleEl.textContent || '').trim() || 'Untitled Board';
      titleEl.textContent = clean;
    });
    titleEl?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        titleEl.blur();
      }
    });

    // Header tool buttons (Select / Pan)
    this.container.querySelectorAll('.tool-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tool = btn.getAttribute('data-tool') as any;
        this.setTool(tool);
        this.callbacks.onToolSelect(tool);
        if (['sticky', 'rectangle', 'circle', 'text', 'frame'].includes(tool)) {
          this.callbacks.onAddElement(tool, this.currentColor);
        }
      });
    });

    // Action & Zoom buttons
    document.getElementById('btnUndo')?.addEventListener('click', () => this.callbacks.onUndo());
    document.getElementById('btnRedo')?.addEventListener('click', () => this.callbacks.onRedo());
    document.getElementById('btnDeleteSelected')?.addEventListener('click', () => this.callbacks.onDeleteSelected());

    document.getElementById('btnZoomOut')?.addEventListener('click', () => this.callbacks.onZoomOut?.());
    document.getElementById('btnZoomIn')?.addEventListener('click', () => this.callbacks.onZoomIn?.());
    document.getElementById('btnZoomReset')?.addEventListener('click', () => this.callbacks.onZoomReset?.());
    document.getElementById('btnFitView')?.addEventListener('click', () => this.callbacks.onFitContent?.());

    document.getElementById('headerSyncStatus')?.addEventListener('click', () => this.callbacks.onToggleDebugger?.());

    const handleClearCanvas = async () => {
      const confirmed = await showConfirm({
        title: 'Clear Canvas',
        message: 'Are you sure you want to clear the entire canvas? (You can press Ctrl+Z immediately to undo)',
        confirmLabel: 'Clear Canvas',
        cancelLabel: 'Cancel',
        tone: 'danger'
      });
      if (confirmed) {
        this.callbacks.onClearBoard();
      }
    };
    document.getElementById('btnClearBoard')?.addEventListener('click', handleClearCanvas);
    document.getElementById('menuClearBoard')?.addEventListener('click', handleClearCanvas);

    document.getElementById('btnShareApp')?.addEventListener('click', () => this.callbacks.onShare?.());
    document.getElementById('btnInstallApp')?.addEventListener('click', () => this.callbacks.onInstallApp?.());

    // Drawer Triggers
    document.getElementById('btnToggleLayers')?.addEventListener('click', () => this.callbacks.onToggleLayers?.());
    document.getElementById('btnToggleAiAssistant')?.addEventListener('click', () => this.callbacks.onToggleAi?.());
    document.getElementById('btnToggleComments')?.addEventListener('click', () => this.callbacks.onToggleComments?.());
    document.getElementById('btnToggleVoting')?.addEventListener('click', () => this.callbacks.onToggleVoting?.());
    document.getElementById('btnToggleTasks')?.addEventListener('click', () => this.callbacks.onToggleTasks?.());
    document.getElementById('btnToggleTimeline')?.addEventListener('click', () => this.callbacks.onToggleTimeline?.());
    document.getElementById('btnStartPresentation')?.addEventListener('click', () => this.callbacks.onStartPresentation?.());

    // Export Dropdown menu
    const exportBtn = document.getElementById('btnExportMenu');
    const exportMenu = document.getElementById('exportDropdownMenu');
    exportBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      if (exportMenu) {
        exportMenu.style.display = exportMenu.style.display === 'none' ? 'block' : 'none';
      }
    });

    // Team Dropdown menu
    const teamBtn = document.getElementById('btnTeamMenu');
    const teamMenu = document.getElementById('teamDropdownMenu');
    teamBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      if (teamMenu) {
        teamMenu.style.display = teamMenu.style.display === 'none' ? 'flex' : 'none';
      }
    });

    // Global document click listener for dropdowns & delegated workflow-bar buttons
    document.addEventListener('click', (e) => {
      if (teamMenu) teamMenu.style.display = 'none';
      if (exportMenu) exportMenu.style.display = 'none';

      const target = (e.target as HTMLElement).closest('button');
      if (!target) return;
      if (target.id === 'btnSpawnStress') {
        this.callbacks.onSpawn500(500);
      } else if (target.id === 'btnSimulate1000Workers') {
        this.callbacks.onSimulate1000Workers?.();
      } else if (target.id === 'btnDualClientToggle') {
        this.callbacks.onToggleDualClient();
      } else if (target.id === 'btnSyncDebugger') {
        this.callbacks.onToggleDebugger?.();
      } else if (target.id === 'btnToggleSnapGrid') {
        this.isSnapGridActive = this.callbacks.onToggleSnapGrid ? this.callbacks.onToggleSnapGrid() : !this.isSnapGridActive;
        target.classList.toggle('btn-accent-active', this.isSnapGridActive);
      }
    });

    document.getElementById('menuExportPNG')?.addEventListener('click', () => this.callbacks.onExportPNG?.());
    document.getElementById('menuExportSVG')?.addEventListener('click', () => this.callbacks.onExportSVG?.());
    document.getElementById('menuExportPDF')?.addEventListener('click', () => this.callbacks.onExportPDF?.());
    document.getElementById('menuExportMD')?.addEventListener('click', () => this.callbacks.onExportMarkdown?.());
    document.getElementById('menuExportJSON')?.addEventListener('click', () => this.callbacks.onExportJSON?.());
    document.getElementById('menuExportCSV')?.addEventListener('click', () => this.callbacks.onExportCSV?.());
    document.getElementById('menuImportJSON')?.addEventListener('click', () => this.callbacks.onImportJSON?.());
  }
}
