import { TEMPLATES_GALLERY } from '../templates/gallery';
import { escapeHtml } from '../utils/sanitize';
import { getTheme, toggleTheme } from '../utils/theme';
import { initCardHoverEffects } from '../utils/motion';
import { showAlert, showConfirm, showPrompt } from './studioModal';
import { ensureAuthSession, unlockAdminSession } from '../utils/authClient';
import { getErrorMessage, isRecord } from '../utils/errors';
import { deleteIndexedDbDatabase } from '../utils/indexedDb';
import {
  TiltedGridCarousel,
  buildBoardPreviewSvg,
  type TiltedCarouselItem
} from './tiltedGridCarousel';

export interface BoardRecord {
  id: string;
  name: string;
  workspace: string;
  owner: string;
  createdAtMs: number;
  updatedAtMs: number;
  updatedAt: string;
  shared: boolean;
  activePeers: number;
  role: string;
}

export interface DashboardCallbacks {
  onOpenBoard: (roomId: string, templateKey?: string) => void;
  onGoLanding: () => void;
}

const USER_STORAGE_KEY = 'obsidian-studio-user';
const WORKSPACES = ['Core Studio', 'Architecture Lab', 'Sprint Planning'];

const DASH_ICONS = {
  recent: '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/></svg>',
  shared: '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
  activity: '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>',
  templates: '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18"/><path d="M9 21V9"/></svg>',
  settings: '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
  sun: '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>',
  moon: '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>',
  bell: '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>',
  plus: '<svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>',
  chevronLeft: '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>',
  chevronRight: '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>',
  trash: '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>'
};

function formatRelativeTimestamp(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return 'Unknown time';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 45) return 'Just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  if (diffSec < 604800) return `${Math.floor(diffSec / 86400)}d ago`;
  return new Date(ts).toLocaleDateString();
}

type DashboardTab = 'recent' | 'shared' | 'activity' | 'templates' | 'settings';

function isDashboardTab(value: string | null): value is DashboardTab {
  return (
    value === 'recent' ||
    value === 'shared' ||
    value === 'activity' ||
    value === 'templates' ||
    value === 'settings'
  );
}

export class DashboardView {
  private container: HTMLElement;
  private callbacks: DashboardCallbacks;
  private activeTab: 'recent' | 'shared' | 'activity' | 'templates' | 'settings' = 'recent';
  private activeWorkspace = WORKSPACES[0];
  private searchQuery = '';
  private sidebarCollapsed = false;
  private showNotifications = false;
  private boards: BoardRecord[] = [];
  private isLoading = true;
  private isCreating = false;
  private loadError: string | null = null;
  private cleanupCardHover: (() => void) | null = null;
  private carousel: TiltedGridCarousel | null = null;
  private selectedCarouselItem: TiltedCarouselItem | null = null;
  private previewCache = new Map<string, string>();

  constructor(container: HTMLElement, callbacks: DashboardCallbacks) {
    this.container = container;
    this.callbacks = callbacks;
    void this.loadBoards();
  }

  public reload(): Promise<void> {
    return this.loadBoards();
  }

  private getUserName(): string {
    return localStorage.getItem(USER_STORAGE_KEY) || 'Alice (Client A)';
  }

  private mapRoomRecord(rawId: string, raw: unknown): BoardRecord {
    const r = isRecord(raw) ? raw : {};
    const id = String(r.id || rawId || '').trim();
    const owner = String(r.owner || 'Workspace Owner');
    const createdAtMs = Number(r.createdAt) || 0;
    const updatedAtMs = Number(r.updatedAt) || createdAtMs;
    const activePeers = Number(r.activePeers) || 0;
    const serverRole = String(r.myRole || 'viewer');
    const isShared =
      serverRole === 'editor' ||
      serverRole === 'viewer' ||
      activePeers > 1 ||
      Number(r.activeShareCount || 0) > 0;

    return {
      id,
      name: String(r.name || id),
      workspace: String(r.workspace || 'Core Studio'),
      owner,
      createdAtMs,
      updatedAtMs,
      updatedAt: formatRelativeTimestamp(updatedAtMs || createdAtMs),
      shared: isShared,
      activePeers,
      role: serverRole
    };
  }

  private async loadBoards(): Promise<void> {
    this.isLoading = true;
    this.loadError = null;
    this.render();

    try {
      await ensureAuthSession();
      const res = await fetch('/api/rooms', { credentials: 'same-origin' });
      if (!res.ok) {
        throw new Error(`Server returned HTTP ${res.status}`);
      }
      const data: unknown = await res.json();
      const rawRooms = isRecord(data) && 'rooms' in data ? data.rooms : data;
      const entries: Array<[string, unknown]> = Array.isArray(rawRooms)
        ? rawRooms.map((item, i) => [String(isRecord(item) && item.id ? item.id : i), item])
        : isRecord(rawRooms)
        ? Object.entries(rawRooms)
        : [];

      this.boards = entries
        .map(([id, val]) => this.mapRoomRecord(id, val))
        .filter((b) => Boolean(b.id))
        .sort((a, b) => (b.updatedAtMs || b.createdAtMs) - (a.updatedAtMs || a.createdAtMs));
    } catch (err: unknown) {
      this.boards = [];
      this.loadError = getErrorMessage(err, 'Unable to connect to room server');
    }

    this.isLoading = false;
    this.render();
  }

  private async createBoardOnServer(name: string, templateKey?: string): Promise<void> {
    if (this.isCreating) return;
    this.isCreating = true;
    this.render();

    try {
      await ensureAuthSession();
      const res = await fetch('/api/rooms', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name,
          owner: this.getUserName(),
          workspace: this.activeWorkspace
        })
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.room?.id) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }

      const created = this.mapRoomRecord(data.room.id, data.room);
      this.boards = [created, ...this.boards.filter((b) => b.id !== created.id)];
      this.isCreating = false;
      this.callbacks.onOpenBoard(created.id, templateKey);
    } catch (err: unknown) {
      this.isCreating = false;
      this.render();
      await showAlert({
        title: 'Could Not Create Board',
        message: getErrorMessage(err, 'Failed to create workspace room on the server.'),
        tone: 'danger',
        confirmLabel: 'OK'
      });
    }
  }

  private async createNewBoard(): Promise<void> {
    const slug = Math.random().toString(36).slice(2, 7);
    await this.createBoardOnServer(`Untitled Board (${slug})`);
  }

  private async openTemplateAsBoard(templateKey: string): Promise<void> {
    const tpl = TEMPLATES_GALLERY[templateKey];
    const title = tpl?.title || `Template Board (${templateKey})`;
    await this.createBoardOnServer(title, templateKey);
  }

  private getBoardPreview(board: BoardRecord, index: number): string {
    const key = `board:${board.id}:${board.name}`;
    const cached = this.previewCache.get(key);
    if (cached) return cached;
    const src = buildBoardPreviewSvg({
      title: board.name,
      subtitle: `room://${board.id} • ${board.updatedAt}`,
      tag: board.shared ? 'SHARED ROOM' : board.workspace.toUpperCase(),
      seed: index
    });
    this.previewCache.set(key, src);
    return src;
  }

  private getTemplatePreview(key: string, index: number): string {
    const cacheKey = `tpl:${key}`;
    const cached = this.previewCache.get(cacheKey);
    if (cached) return cached;
    const tpl = TEMPLATES_GALLERY[key];
    const cat = tpl.category || 'Blueprint';
    const src = buildBoardPreviewSvg({
      title: tpl.title,
      subtitle: `${tpl.nodes.length} nodes • ${cat}`,
      tag: cat.toUpperCase(),
      seed: index + 2
    });
    this.previewCache.set(cacheKey, src);
    return src;
  }

  private async deleteBoard(id: string): Promise<void> {
    const board = this.boards.find((b) => b.id === id);
    if (!board) return;
    const confirmed = await showConfirm({
      title: 'Delete Board',
      message: `Delete board "${board.name}"? This closes any active collaborators and removes stored backups.`,
      confirmLabel: 'Delete Board',
      cancelLabel: 'Cancel',
      tone: 'danger'
    });
    if (!confirmed) return;

    try {
      const res = await fetch(`/api/rooms/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        credentials: 'same-origin'
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
    } catch (err: unknown) {
      await showAlert({
        title: 'Delete Failed',
        message: getErrorMessage(err, 'Could not delete board on the server.'),
        tone: 'danger',
        confirmLabel: 'OK'
      });
      return;
    }

    const prefixedDb = id.startsWith('board-v1-') ? id : `board-v1-${id}`;
    await deleteIndexedDbDatabase(prefixedDb);
    if (prefixedDb !== id) {
      await deleteIndexedDbDatabase(id);
    }

    this.boards = this.boards.filter((b) => b.id !== id);
    this.render();
  }

  private getWorkspaceBoards(query = ''): BoardRecord[] {
    const q = query.trim().toLowerCase();
    return this.boards.filter((b) => {
      if (b.workspace !== this.activeWorkspace) return false;
      if (q && !b.name.toLowerCase().includes(q) && !b.id.toLowerCase().includes(q)) return false;
      return true;
    });
  }

  private getNotificationItems(): Array<{ title: string; meta: string }> {
    if (this.loadError) {
      return [{ title: 'Room sync error', meta: this.loadError }];
    }
    const items: Array<{ title: string; meta: string }> = [];
    for (const b of this.boards.slice(0, 4)) {
      const peerNote = b.activePeers > 0 ? ` • ${b.activePeers} online` : '';
      items.push({
        title: b.name,
        meta: `${b.workspace} • ${b.updatedAt}${peerNote}`
      });
    }
    return items;
  }

  public render(): void {
    this.carousel?.destroy();
    this.carousel = null;
    this.selectedCarouselItem = null;

    const isDark = getTheme() === 'dark';
    const userName = this.getUserName();
    const safeUserName = escapeHtml(userName);
    const notifItems = this.getNotificationItems();

    this.container.innerHTML = `
      <div class="dash-root">
        <aside class="dash-sidebar ${this.sidebarCollapsed ? 'collapsed' : ''}" aria-label="Workspace Sidebar">
          <div class="dash-top">
            <div class="dash-brand-row">
              <button type="button" id="dashGoLanding" class="dash-brand-btn" title="Back to Landing Page" aria-label="NullStudio Home">
                <img src="/icon.svg" alt="" aria-hidden="true" width="22" height="22" />
                <span class="dash-label">null<span class="dash-brand-accent">studio</span></span>
              </button>
              <button type="button" id="dashCollapseSidebar" class="dash-collapse-btn" title="${this.sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}" aria-label="${this.sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}" aria-expanded="${String(!this.sidebarCollapsed)}">
                ${this.sidebarCollapsed ? DASH_ICONS.chevronRight : DASH_ICONS.chevronLeft}
              </button>
            </div>

            <button type="button" id="dashWorkspaceSwitcher" class="dash-ws-switcher" title="Switch workspace">
              <div class="dash-ws-avatar" aria-hidden="true">${escapeHtml(this.activeWorkspace[0] || 'C')}</div>
              <div class="dash-ws-meta">
                <div style="font-size:0.84rem;font-weight:600;line-height:1.2;">${escapeHtml(this.activeWorkspace)}</div>
                <div style="font-family:var(--font-mono);font-size:0.68rem;color:var(--dash-text-muted);margin-top:2px;">Switch workspace</div>
              </div>
            </button>

            <div class="dash-sidebar-kicker">Studio</div>

            <nav class="dash-nav" aria-label="Dashboard Sections">
              <button type="button" class="dash-nav-item ${this.activeTab === 'recent' ? 'active' : ''}" data-tab="recent" ${this.activeTab === 'recent' ? 'aria-current="page"' : ''}>
                <span style="display:inline-flex;width:16px;justify-content:center;" aria-hidden="true">${DASH_ICONS.recent}</span><span class="dash-label">Recent boards</span>
              </button>
              <button type="button" class="dash-nav-item ${this.activeTab === 'shared' ? 'active' : ''}" data-tab="shared" ${this.activeTab === 'shared' ? 'aria-current="page"' : ''}>
                <span style="display:inline-flex;width:16px;justify-content:center;" aria-hidden="true">${DASH_ICONS.shared}</span><span class="dash-label">Shared boards</span>
              </button>
              <button type="button" class="dash-nav-item ${this.activeTab === 'activity' ? 'active' : ''}" data-tab="activity" ${this.activeTab === 'activity' ? 'aria-current="page"' : ''}>
                <span style="display:inline-flex;width:16px;justify-content:center;" aria-hidden="true">${DASH_ICONS.activity}</span><span class="dash-label">Team activity</span>
              </button>
              <button type="button" class="dash-nav-item ${this.activeTab === 'templates' ? 'active' : ''}" data-tab="templates" ${this.activeTab === 'templates' ? 'aria-current="page"' : ''}>
                <span style="display:inline-flex;width:16px;justify-content:center;" aria-hidden="true">${DASH_ICONS.templates}</span><span class="dash-label">Templates</span>
              </button>
              <button type="button" class="dash-nav-item ${this.activeTab === 'settings' ? 'active' : ''}" data-tab="settings" ${this.activeTab === 'settings' ? 'aria-current="page"' : ''}>
                <span style="display:inline-flex;width:16px;justify-content:center;" aria-hidden="true">${DASH_ICONS.settings}</span><span class="dash-label">Settings</span>
              </button>
            </nav>
          </div>

          <div class="dash-sidebar-footer">
            <div class="dash-user-card">
              <div class="dash-ws-avatar" aria-hidden="true">${escapeHtml((userName[0] || 'A').toUpperCase())}</div>
              <div class="dash-user-meta">
                <div style="font-size:0.82rem;font-weight:600;line-height:1.2;">${safeUserName}</div>
                <div style="font-family:var(--font-mono);font-size:0.69rem;color:${this.loadError ? 'var(--accent-rose)' : 'var(--accent-success)'};display:flex;align-items:center;gap:6px;margin-top:3px;" role="status" aria-live="polite">
                  <span class="dash-status-dot" aria-hidden="true" style="${this.loadError ? 'background:var(--accent-rose);' : 'background:var(--accent-success);'}"></span>${this.loadError ? 'Server offline' : 'CRDT ready'}
                </div>
              </div>
            </div>
          </div>
        </aside>

        <div class="dash-main">
          <header class="dash-topbar">
            <div class="dash-search-wrap">
              <input id="dashSearchInput" class="dash-search-input" type="search" placeholder="Search boards, rooms, or templates..." value="${escapeHtml(this.searchQuery)}" aria-label="Search boards or templates" />
            </div>

            <div class="dash-topbar-actions">
              <button type="button" id="dashBackLandingBtn" class="dash-ghost-pill" title="Back to Hero Landing">← Hero</button>
              <button type="button" id="dashThemeBtn" class="dash-icon-pill" title="Toggle theme" aria-label="Toggle light or dark theme" aria-pressed="${String(!isDark)}">
                ${isDark ? DASH_ICONS.sun : DASH_ICONS.moon}
              </button>
              <button type="button" id="dashNotifBtn" class="dash-icon-pill" title="Notifications" aria-label="Notifications" aria-expanded="${String(this.showNotifications)}" aria-controls="dashNotifPopover">
                ${DASH_ICONS.bell}
                ${notifItems.length > 0 ? '<span class="dash-notif-dot" aria-hidden="true"></span>' : ''}
              </button>
              <button type="button" id="dashNewBoardBtn" class="dash-primary-pill" ${this.isCreating ? 'disabled' : ''}>
                ${DASH_ICONS.plus}
                <span>${this.isCreating ? 'Creating...' : 'New board'}</span>
              </button>
              ${
                this.showNotifications
                  ? `<div id="dashNotifPopover" class="dash-notif-popover" role="region" aria-label="Notifications and sync status">
                      <div style="font-weight:600;font-size:0.88rem;margin-bottom:8px;">Notifications & Sync Status</div>
                      <div style="font-size:0.75rem;color:var(--dash-text-muted);padding-bottom:8px;border-bottom:1px solid var(--dash-border);">
                        ${this.loadError ? `Server unreachable: ${escapeHtml(this.loadError)}` : `Connected to room server (${this.boards.length} room${this.boards.length === 1 ? '' : 's'})`}
                      </div>
                      ${
                        notifItems.length === 0
                          ? `<div style="font-size:0.78rem;color:var(--dash-text-muted);padding:10px 0 2px;">No recent room activity yet.</div>`
                          : notifItems
                              .map(
                                (item, i) => `
                                <div style="font-size:0.78rem;padding:8px 0;${i < notifItems.length - 1 ? 'border-bottom:1px solid var(--dash-border);' : 'padding-bottom:2px;'}">
                                  <div style="color:var(--dash-text);font-weight:600;">${escapeHtml(item.title)}</div>
                                  <div style="color:var(--dash-text-muted);font-size:0.72rem;margin-top:2px;">${escapeHtml(item.meta)}</div>
                                </div>
                              `
                              )
                              .join('')
                      }
                    </div>`
                  : ''
              }
            </div>
          </header>

          <main id="dashMainContent" class="dash-content" tabindex="-1">
            <div class="dash-content-inner">
              ${this.renderTabContent()}
            </div>
          </main>
        </div>
      </div>
    `;

    this.bindEvents();
    this.mountCarouselIfPresent();
    this.cleanupCardHover?.();
    this.cleanupCardHover = initCardHoverEffects(this.container);
  }

  private renderTabContent(): string {
    const q = this.searchQuery.trim().toLowerCase();

    if (this.isLoading) {
      return `<div class="dash-empty-state" role="status" aria-live="polite">Loading workspace boards...</div>`;
    }

    if (this.activeTab === 'templates') {
      const keys = Object.keys(TEMPLATES_GALLERY).filter((k) => {
        const t = TEMPLATES_GALLERY[k];
        return !q || t.title.toLowerCase().includes(q) || (t.category || '').toLowerCase().includes(q);
      });

      return `
        <div class="dash-header-row">
          <div>
            <h1 class="dash-editorial-title">Pick a <span class="dash-editorial-serif">template</span>. Start drawing.</h1>
            <p class="dash-header-sub">Scroll infinitely, drag, or click any blueprint tile to create and launch a live CRDT room in ${escapeHtml(this.activeWorkspace)}.</p>
          </div>
        </div>

        ${
          keys.length === 0
            ? `<div class="dash-empty-state">No templates match "${escapeHtml(this.searchQuery)}".</div>`
            : `
              <div class="dash-tgh-panel" data-carousel-mode="templates">
                <div id="dashTiltedCarouselHost" class="tgh-host"></div>
                <div class="tgh-overlay">
                  <div class="tgh-overlay-top">
                    <span class="tgh-overlay-kicker">3D Infinite Blueprint Cylinder</span>
                    <h2 class="tgh-overlay-heading">Scroll or drag to browse templates</h2>
                  </div>
                  <div class="tgh-controls">
                    <button id="tghPrevBtn" class="tgh-nav-btn" aria-label="Previous template">${DASH_ICONS.chevronLeft}</button>
                    <span id="tghSelectedReadout" class="tgh-selected-label">Select a template</span>
                    <button id="tghNextBtn" class="tgh-nav-btn" aria-label="Next template">${DASH_ICONS.chevronRight}</button>
                    <button id="tghUseSelectedBtn" class="dash-primary-pill" style="height:32px;padding:0 14px;font-size:0.8rem;" ${this.isCreating ? 'disabled' : ''}>Use template</button>
                  </div>
                </div>
              </div>

              <div class="dash-section-label">
                <span>All Templates (${keys.length})</span>
                <span>Click to create & launch</span>
              </div>
              <div class="dash-boards-grid">
                ${keys
                  .map((key, idx) => {
                    const t = TEMPLATES_GALLERY[key];
                    const preview = this.getTemplatePreview(key, idx);
                    return `
                      <button type="button" class="board-card dash-template-card" style="text-align:left;font-family:inherit;color:inherit;" data-template="${escapeHtml(key)}" aria-label="Create board from ${escapeHtml(t.title)} template (${t.nodes.length} nodes)">
                        <div class="board-thumb"><img src="${preview}" alt="" aria-hidden="true" /></div>
                        <div>
                          <div style="font-weight:600;font-size:0.95rem;">${escapeHtml(t.title)}</div>
                          <div style="font-size:0.78rem;color:var(--dash-text-muted);margin-top:4px;">${escapeHtml(t.category || 'Blueprint')} • ${t.nodes.length} nodes</div>
                        </div>
                      </button>
                    `;
                  })
                  .join('')}
              </div>
            `
        }
      `;
    }

    if (this.activeTab === 'settings') {
      const isDark = getTheme() === 'dark';
      return `
        <div class="dash-header-row">
          <div>
            <h1 class="dash-editorial-title">Workspace <span class="dash-editorial-serif">settings</span></h1>
            <p class="dash-header-sub">Appearance and collaborator identity</p>
          </div>
        </div>
        <div class="board-card" style="max-width:520px;gap:18px;cursor:default;">
          <div>
            <label for="dashUserNameInput" style="display:block;font-size:0.82rem;font-weight:600;margin-bottom:8px;">Display name</label>
            <input id="dashUserNameInput" class="dash-search-input" type="text" value="${escapeHtml(this.getUserName())}" />
          </div>
          <div style="display:flex;align-items:center;justify-content:space-between;">
            <div>
              <div style="font-size:0.88rem;font-weight:600;">Theme</div>
              <div style="font-size:0.76rem;color:var(--dash-text-muted);">${isDark ? 'Dark studio' : 'Editorial light paper'}</div>
            </div>
            <button id="dashSettingsThemeBtn" class="dash-ghost-pill">Switch to ${isDark ? 'light' : 'dark'}</button>
          </div>
          <div style="display:flex;align-items:center;justify-content:space-between;">
            <div>
              <div style="font-size:0.88rem;font-weight:600;">Admin Access</div>
              <div style="font-size:0.76rem;color:var(--dash-text-muted);">Unlock legacy ownerless rooms with ADMIN_KEY</div>
            </div>
            <button id="dashAdminUnlockBtn" class="dash-ghost-pill">Unlock Admin</button>
          </div>
          <div>
            <button id="dashSaveSettingsBtn" class="dash-primary-pill">Save settings</button>
          </div>
        </div>
      `;
    }

    if (this.loadError) {
      return `
        <div class="dash-header-row">
          <div>
            <h1 class="dash-editorial-title">Unable to reach <span class="dash-editorial-serif">rooms</span></h1>
            <p class="dash-header-sub">Workspace: ${escapeHtml(this.activeWorkspace)}</p>
          </div>
        </div>
        <div class="dash-empty-state" role="alert" aria-live="assertive">
          <p style="margin-bottom:14px;color:var(--accent-rose);">Failed to load rooms from server: ${escapeHtml(this.loadError)}</p>
          <button type="button" id="dashRetryLoadBtn" class="dash-primary-pill">Retry Connection</button>
        </div>
      `;
    }

    if (this.activeTab === 'activity') {
      const sorted = [...this.getWorkspaceBoards(q)].sort(
        (a, b) => (b.updatedAtMs || b.createdAtMs) - (a.updatedAtMs || a.createdAtMs)
      );
      return `
        <div class="dash-header-row">
          <div>
            <h1 class="dash-editorial-title">Team <span class="dash-editorial-serif">activity</span></h1>
            <p class="dash-header-sub">Recent room updates in ${escapeHtml(this.activeWorkspace)} sorted by timestamp.</p>
          </div>
        </div>
        ${
          sorted.length === 0
            ? `<div class="dash-empty-state">
                <p style="margin-bottom:14px;">${q ? `No activity matches "${escapeHtml(this.searchQuery)}".` : `No recorded room activity in ${escapeHtml(this.activeWorkspace)} yet.`}</p>
                <button id="dashEmptyNewBtn" class="dash-primary-pill" ${this.isCreating ? 'disabled' : ''}>Create New Board</button>
              </div>`
            : `<div style="display:flex;flex-direction:column;gap:12px;max-width:740px;">
                ${sorted
                  .map(
                    (b) => `
                    <div class="board-card" style="flex-direction:row;align-items:center;justify-content:space-between;padding:16px 20px;">
                      <div>
                        <div style="font-weight:600;font-size:0.94rem;">${escapeHtml(b.name)}</div>
                        <div style="font-size:0.78rem;color:var(--dash-text-muted);margin-top:3px;">Workspace: ${escapeHtml(b.workspace)} • Owner: ${escapeHtml(b.owner)} • Updated ${escapeHtml(b.updatedAt)}${b.activePeers > 0 ? ` • ${b.activePeers} online` : ''}</div>
                      </div>
                      <div style="display:flex;align-items:center;gap:8px;">
                        <button class="dash-ghost-pill dash-open-board-btn" data-board="${escapeHtml(b.id)}">Open →</button>
                        <button class="dash-icon-pill dash-delete-board-btn" data-board="${escapeHtml(b.id)}" title="Delete board" aria-label="Delete ${escapeHtml(b.name)}">${DASH_ICONS.trash}</button>
                      </div>
                    </div>
                  `
                  )
                  .join('')}
              </div>`
        }
      `;
    }

    const filtered = this.getWorkspaceBoards(q).filter((b) => {
      if (this.activeTab === 'shared' && !b.shared) return false;
      return true;
    });

    const headingPrefix = this.activeTab === 'shared' ? 'Shared' : 'Recent';
    const emptyMsg = q
      ? `No boards match "${escapeHtml(this.searchQuery)}" in ${escapeHtml(this.activeWorkspace)}.`
      : this.activeTab === 'shared'
        ? `No shared boards in ${escapeHtml(this.activeWorkspace)} yet.`
        : `No boards in ${escapeHtml(this.activeWorkspace)} yet. Create your first collaborative canvas.`;

    return `
      <div class="dash-header-row">
        <div>
          <h1 class="dash-editorial-title">${headingPrefix} <span class="dash-editorial-serif">boards</span></h1>
          <p class="dash-header-sub">Workspace: ${escapeHtml(this.activeWorkspace)} • Infinite 3D scroll carousel—drag, wheel, or click any board to select</p>
        </div>
      </div>

      ${
        filtered.length === 0
          ? `<div class="dash-empty-state">
              <p style="margin-bottom:14px;">${emptyMsg}</p>
              <button id="dashEmptyNewBtn" class="dash-primary-pill" ${this.isCreating ? 'disabled' : ''}>Create New Board</button>
            </div>`
          : `
            <div class="dash-tgh-panel" data-carousel-mode="boards">
              <div id="dashTiltedCarouselHost" class="tgh-host"></div>
              <div class="tgh-overlay">
                <div class="tgh-overlay-top">
                  <span class="tgh-overlay-kicker">Infinite 3D Board Reel</span>
                  <h2 class="tgh-overlay-heading">Scroll, drag or click a board</h2>
                </div>
                <div class="tgh-controls">
                  <button id="tghPrevBtn" class="tgh-nav-btn" aria-label="Previous board">${DASH_ICONS.chevronLeft}</button>
                  <span id="tghSelectedReadout" class="tgh-selected-label">Select a board</span>
                  <button id="tghNextBtn" class="tgh-nav-btn" aria-label="Next board">${DASH_ICONS.chevronRight}</button>
                  <button id="tghUseSelectedBtn" class="dash-primary-pill" style="height:32px;padding:0 14px;font-size:0.8rem;">Open board</button>
                </div>
              </div>
            </div>

            <div class="dash-section-label">
              <span>All ${headingPrefix} Boards (${filtered.length})</span>
              <span>Click to open</span>
            </div>
            <div class="dash-boards-grid">
              ${filtered
                .map((b, idx) => {
                  const preview = this.getBoardPreview(b, idx);
                  const canDelete = b.role === 'owner' || b.role === 'admin';
                  return `
                    <div class="board-card" data-board="${escapeHtml(b.id)}">
                      ${
                        canDelete
                          ? `<button type="button" class="board-delete-btn dash-delete-board-btn" data-board="${escapeHtml(b.id)}" title="Delete board" aria-label="Delete ${escapeHtml(b.name)}">
                              ${DASH_ICONS.trash}
                            </button>`
                          : ''
                      }
                      <button type="button" class="board-card-open-trigger dash-open-board-btn" data-board="${escapeHtml(b.id)}" aria-label="Open board ${escapeHtml(b.name)}">
                        <div class="board-thumb"><img src="${preview}" alt="" aria-hidden="true" /></div>
                        <div>
                          <div style="font-weight:600;font-size:0.95rem;">${escapeHtml(b.name)}</div>
                          <div class="board-meta" style="margin-top:6px;">
                            <span>${escapeHtml(b.updatedAt)}</span>
                            <span>${escapeHtml(b.role.toUpperCase())} • ${b.shared ? 'Shared' : 'Private'}${b.activePeers > 0 ? ` • ${b.activePeers} live` : ''}</span>
                          </div>
                        </div>
                      </button>
                    </div>
                  `;
                })
                .join('')}
            </div>
          `
      }
    `;
  }

  private mountCarouselIfPresent(): void {
    const host = this.container.querySelector<HTMLElement>('#dashTiltedCarouselHost');
    const panel = this.container.querySelector<HTMLElement>('.dash-tgh-panel');
    if (!host || !panel) return;

    const mode = panel.getAttribute('data-carousel-mode');
    const q = this.searchQuery.trim().toLowerCase();

    let items: TiltedCarouselItem[];
    if (mode === 'templates') {
      const keys = Object.keys(TEMPLATES_GALLERY).filter((k) => {
        const t = TEMPLATES_GALLERY[k];
        return !q || t.title.toLowerCase().includes(q) || (t.category || '').toLowerCase().includes(q);
      });
      items = keys.map((key, idx) => {
        const tpl = TEMPLATES_GALLERY[key];
        return {
          id: key,
          src: this.getTemplatePreview(key, idx),
          label: tpl.title,
          meta: `${tpl.nodes.length} nodes`,
          badge: tpl.category
        };
      });
    } else {
      const filtered = this.getWorkspaceBoards(q).filter((b) => {
        if (this.activeTab === 'shared' && !b.shared) return false;
        return true;
      });
      items = filtered.map((b, idx) => ({
        id: b.id,
        src: this.getBoardPreview(b, idx),
        label: b.name,
        meta: b.updatedAt,
        badge: b.shared ? 'Shared' : 'Private'
      }));
    }

    if (items.length === 0) return;

    const readoutEl = this.container.querySelector<HTMLElement>('#tghSelectedReadout');
    const useBtn = this.container.querySelector<HTMLButtonElement>('#tghUseSelectedBtn');

    const updateSelectedUI = (item: TiltedCarouselItem | null) => {
      this.selectedCarouselItem = item;
      if (readoutEl) {
        readoutEl.textContent = '';
        if (item) {
          readoutEl.appendChild(document.createTextNode(item.label));
          const span = document.createElement('span');
          span.className = 'tgh-selected-meta';
          span.textContent = item.meta ?? '';
          readoutEl.appendChild(span);
        } else {
          readoutEl.textContent = `Scroll, drag or click ${mode === 'templates' ? 'a template' : 'a board'}`;
        }
      }
      if (useBtn) useBtn.disabled = !item || this.isCreating;

      if (mode === 'boards') {
        this.container.querySelectorAll<HTMLElement>('.dash-open-board-btn').forEach((btn) => {
          const card = btn.closest<HTMLElement>('.board-card') || btn;
          card.classList.toggle('is-selected', Boolean(item && btn.getAttribute('data-board') === item.id));
        });
      }
    };

    const openItem = (item: TiltedCarouselItem) => {
      if (mode === 'templates') {
        void this.openTemplateAsBoard(item.id);
      } else {
        this.callbacks.onOpenBoard(item.id);
      }
    };

    updateSelectedUI(null);

    this.carousel = new TiltedGridCarousel(host, {
      items,
      speed: 5.5,
      autoplay: true,
      wheel: 'always',
      defaultSelected: null,
      tileHeight: 48,
      aspectRatio: 16 / 9,
      gap: 6,
      axis: 52,
      curve: 78,
      fade: 12,
      onSelect: (item) => updateSelectedUI(item),
      onActivate: (item) => openItem(item)
    });

    this.container.querySelector('#tghPrevBtn')?.addEventListener('click', () => this.carousel?.scrollBy(-1));
    this.container.querySelector('#tghNextBtn')?.addEventListener('click', () => this.carousel?.scrollBy(1));
    useBtn?.addEventListener('click', () => {
      if (this.selectedCarouselItem) openItem(this.selectedCarouselItem);
    });
  }

  private bindEvents(): void {
    document.getElementById('dashGoLanding')?.addEventListener('click', () => this.callbacks.onGoLanding());
    document.getElementById('dashBackLandingBtn')?.addEventListener('click', () => this.callbacks.onGoLanding());
    document.getElementById('dashCollapseSidebar')?.addEventListener('click', () => {
      this.sidebarCollapsed = !this.sidebarCollapsed;
      this.render();
    });
    document.getElementById('dashWorkspaceSwitcher')?.addEventListener('click', () => {
      const idx = WORKSPACES.indexOf(this.activeWorkspace);
      this.activeWorkspace = WORKSPACES[(idx + 1) % WORKSPACES.length];
      this.render();
    });
    document.getElementById('dashThemeBtn')?.addEventListener('click', () => {
      toggleTheme();
      this.render();
    });
    document.getElementById('dashNotifBtn')?.addEventListener('click', () => {
      this.showNotifications = !this.showNotifications;
      this.render();
    });
    document.getElementById('dashNewBoardBtn')?.addEventListener('click', () => void this.createNewBoard());
    document.getElementById('dashEmptyNewBtn')?.addEventListener('click', () => void this.createNewBoard());
    document.getElementById('dashRetryLoadBtn')?.addEventListener('click', () => void this.loadBoards());

    const searchInput = document.getElementById('dashSearchInput') as HTMLInputElement | null;
    searchInput?.addEventListener('input', (e) => {
      this.searchQuery = (e.target as HTMLInputElement).value;
      this.render();
      const restored = document.getElementById('dashSearchInput') as HTMLInputElement | null;
      if (restored) {
        restored.focus();
        restored.setSelectionRange(this.searchQuery.length, this.searchQuery.length);
      }
    });

    this.container.querySelectorAll('.dash-nav-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.getAttribute('data-tab');
        if (isDashboardTab(tab)) {
          this.activeTab = tab;
          this.render();
        }
      });
    });

    this.container.querySelectorAll('.dash-open-board-btn').forEach((el) => {
      el.addEventListener('click', () => {
        const id = el.getAttribute('data-board');
        if (id) this.callbacks.onOpenBoard(id);
      });
    });

    this.container.querySelectorAll('.dash-delete-board-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.getAttribute('data-board');
        if (id) void this.deleteBoard(id);
      });
    });

    this.container.querySelectorAll('.dash-template-card').forEach((el) => {
      el.addEventListener('click', () => {
        const tpl = el.getAttribute('data-template');
        if (tpl) void this.openTemplateAsBoard(tpl);
      });
    });

    document.getElementById('dashSettingsThemeBtn')?.addEventListener('click', () => {
      toggleTheme();
      this.render();
    });

    document.getElementById('dashAdminUnlockBtn')?.addEventListener('click', async () => {
      const key = await showPrompt({
        title: 'Admin Key Unlock',
        message: 'Enter the server ADMIN_KEY to access and manage ownerless legacy rooms:',
        placeholder: 'ADMIN_KEY',
        confirmLabel: 'Unlock'
      });
      if (!key) return;
      const outcome = await unlockAdminSession(key);
      if (outcome.ok) {
        await showAlert({
          title: 'Admin Session Active',
          message: 'Your HttpOnly session now has admin permissions to view and share legacy rooms.',
          tone: 'info'
        });
        await this.loadBoards();
      } else {
        await showAlert({
          title: 'Admin Unlock Failed',
          message: outcome.error || 'Invalid admin key.',
          tone: 'danger'
        });
      }
    });

    document.getElementById('dashSaveSettingsBtn')?.addEventListener('click', () => {
      const input = document.getElementById('dashUserNameInput') as HTMLInputElement | null;
      if (input && input.value.trim()) {
        localStorage.setItem(USER_STORAGE_KEY, input.value.trim());
        this.render();
      }
    });
  }
}
