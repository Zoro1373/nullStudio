import type { CRDTStore } from '../store/crdt';
import type { CanvasElement } from '../types/canvas';
import { escapeHtml, sanitizeCssColor } from '../utils/sanitize';

export interface LayersPanelCallbacks {
  onSelectElement?: (id: string) => void;
  onFocusElement?: (id: string) => void;
}

export class LayersPanel {
  private store: CRDTStore;
  private callbacks: LayersPanelCallbacks;
  private isOpen: boolean = false;

  private renderScheduled = false;

  constructor(store: CRDTStore, callbacks: LayersPanelCallbacks = {}) {
    this.store = store;
    this.callbacks = callbacks;
    this.render();
    this.store.onElementsChange(() => {
      if (this.isOpen && !this.renderScheduled) {
        this.renderScheduled = true;
        requestAnimationFrame(() => {
          this.renderScheduled = false;
          if (this.isOpen) {
            const query = (document.getElementById('txtSearchLayers') as HTMLInputElement | null)?.value.toLowerCase() || '';
            this.renderList(query);
          }
        });
      }
    });
  }

  public toggle(open?: boolean): boolean {
    this.isOpen = open !== undefined ? open : !this.isOpen;
    const panel = document.getElementById('layersPanelDrawer');
    if (panel) {
      panel.classList.toggle('open', this.isOpen);
      if (this.isOpen) this.renderList();
    }
    return this.isOpen;
  }

  private render(): void {
    let panel = document.getElementById('layersPanelDrawer');
    if (!panel) {
      panel = document.createElement('div');
      panel.id = 'layersPanelDrawer';
      panel.className = 'layers-drawer';
      document.body.appendChild(panel);
    }

    panel.innerHTML = `
      <div class="drawer-header">
        <div class="drawer-title">
          <span class="drawer-icon">📑</span>
          <h3>Canvas Layers</h3>
        </div>
        <button id="btnCloseLayersPanel" class="btn-close-drawer">&times;</button>
      </div>
      <div class="layers-search-box">
        <input type="text" id="txtSearchLayers" placeholder="Filter layers..." class="input-form-sm" />
      </div>
      <div class="layers-body" id="layersListContainer"></div>
    `;

    panel.querySelector('#btnCloseLayersPanel')?.addEventListener('click', () => {
      this.toggle(false);
    });

    panel.querySelector('#txtSearchLayers')?.addEventListener('input', (e) => {
      const query = (e.target as HTMLInputElement).value.toLowerCase();
      this.renderList(query);
    });
  }

  public renderList(filterQuery = ''): void {
    const container = document.getElementById('layersListContainer');
    if (!container) return;

    const list = Array.from(this.store.getAllElements().values())
      .filter((e) => !e.deleted)
      .sort((a, b) => b.zIndex - a.zIndex); // highest zIndex on top

    const filtered = filterQuery
      ? list.filter((e) => (e.text || e.type).toLowerCase().includes(filterQuery))
      : list;

    if (filtered.length === 0) {
      container.innerHTML = '<p class="text-muted text-center py-4">No layers found.</p>';
      return;
    }

    const displayLimit = 200;
    const capped = filtered.slice(0, displayLimit);
    const overflowNotice =
      filtered.length > displayLimit
        ? `<p class="text-muted text-center py-2">Showing top ${displayLimit} of ${filtered.length.toLocaleString()} layers (use search to filter)</p>`
        : '';

    container.innerHTML =
      overflowNotice +
      capped
        .map((el) => {
        const typeIcon = this.getTypeIcon(el.type);
        const title = el.text ? el.text.slice(0, 32) : `Untitled ${el.type}`;
        const safeId = escapeHtml(el.id);
        const safeColor = escapeHtml(sanitizeCssColor(el.color, '#fef08a'));
        const safeTitleAttr = escapeHtml(el.text || el.type);
        const safeTitle = escapeHtml(title);
        return `
        <div class="layer-item ${el.locked ? 'locked' : ''} ${el.hidden ? 'hidden-layer' : ''}" data-layer-id="${safeId}">
          <div class="layer-item-left">
            <span class="layer-drag-handle">⠿</span>
            <span class="layer-type-icon">${typeIcon}</span>
            <span class="layer-color-dot" style="background:${safeColor}"></span>
            <span class="layer-name" title="${safeTitleAttr}">${safeTitle}</span>
          </div>
          <div class="layer-item-actions">
            <button class="btn-layer-action btn-lock-toggle" data-layer-id="${safeId}" title="${el.locked ? 'Unlock' : 'Lock'}">
              ${el.locked ? '🔒' : '🔓'}
            </button>
            <button class="btn-layer-action btn-hide-toggle" data-layer-id="${safeId}" title="${el.hidden ? 'Show' : 'Hide'}">
              ${el.hidden ? '👁️‍🗨️' : '👁️'}
            </button>
            <button class="btn-layer-action btn-bring-front" data-layer-id="${safeId}" title="Bring to Front">↑</button>
            <button class="btn-layer-action btn-send-back" data-layer-id="${safeId}" title="Send to Back">↓</button>
          </div>
        </div>
      `;
      })
      .join('');

    // Attach click events
    container.querySelectorAll('.layer-item').forEach((item) => {
      item.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).closest('.btn-layer-action')) return;
        const id = item.getAttribute('data-layer-id');
        if (id) {
          this.callbacks.onSelectElement?.(id);
          this.callbacks.onFocusElement?.(id);
        }
      });
    });

    container.querySelectorAll('.btn-lock-toggle').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-layer-id');
        if (id) {
          const el = this.store.getAllElements().get(id);
          if (el) {
            this.store.updateElement(id, { locked: !el.locked });
            this.renderList(filterQuery);
          }
        }
      });
    });

    container.querySelectorAll('.btn-hide-toggle').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-layer-id');
        if (id) {
          const el = this.store.getAllElements().get(id);
          if (el) {
            this.store.updateElement(id, { hidden: !el.hidden });
            this.renderList(filterQuery);
          }
        }
      });
    });

    container.querySelectorAll('.btn-bring-front').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-layer-id');
        if (id) this.store.bringToFront(id);
      });
    });

    container.querySelectorAll('.btn-send-back').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-layer-id');
        if (id) this.store.sendToBack(id);
      });
    });
  }

  private getTypeIcon(type: string): string {
    const icons: Record<string, string> = {
      sticky: '📝',
      rectangle: '▢',
      circle: '○',
      text: 'T',
      connector: '↗',
      frame: '🖼️',
      image: '📷',
      group: '📁'
    };
    return icons[type] || '•';
  }
}
