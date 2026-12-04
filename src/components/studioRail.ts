import type { ElementType } from '../types/canvas';
import { escapeHtml } from '../utils/sanitize';
import { TEMPLATES_GALLERY } from '../templates/gallery';

export type StudioTabId = 'templates' | 'elements' | 'fonts' | 'media';
export type StudioToolId = 'select' | 'sticky' | 'rectangle' | 'circle' | 'text' | 'connector' | 'pan' | 'frame';

export interface StudioRailCallbacks {
  onToolSelect: (tool: StudioToolId) => void;
  onAddElement: (type: ElementType, color: string) => void;
  onColorChange: (color: string) => void;
  onSelectTemplate?: (templateKey: string) => void;
  onSelectFont?: (fontFamily: string) => void;
  onSelectMediaFile?: (file: File) => void;
}

const STUDIO_COLOR_SWATCHES = [
  { hex: '#fef08a', label: 'Solar Yellow' },
  { hex: '#bbf7d0', label: 'Mint Green' },
  { hex: '#fbcfe8', label: 'Rose Pink' },
  { hex: '#bfdbfe', label: 'Sky Blue' },
  { hex: '#fed7aa', label: 'Warm Amber' },
  { hex: '#ddd6fe', label: 'Soft Violet' }
];

const STUDIO_FONT_PRESETS = [
  {
    id: 'inter',
    name: 'Inter Sans',
    family: 'Inter, system-ui, sans-serif',
    sample: 'Clean geometric UI & note copy',
    badge: 'Default'
  },
  {
    id: 'space-grotesk',
    name: 'Space Grotesk',
    family: 'Space Grotesk, Inter, sans-serif',
    sample: 'Architectural headings & callouts',
    badge: 'Display'
  },
  {
    id: 'jetbrains-mono',
    name: 'JetBrains Mono',
    family: 'JetBrains Mono, Consolas, monospace',
    sample: 'System specs & code blocks',
    badge: 'Mono'
  },
  {
    id: 'editorial-serif',
    name: 'Editorial Serif',
    family: 'Georgia, Cambria, serif',
    sample: 'Structured briefs & annotations',
    badge: 'Serif'
  }
];

const TAB_META: Record<StudioTabId, { label: string; subtitle: string }> = {
  templates: {
    label: 'Templates',
    subtitle: 'Starter boards & structured blueprints'
  },
  elements: {
    label: 'Elements',
    subtitle: 'Shapes, sticky notes, frames & connectors'
  },
  fonts: {
    label: 'Fonts',
    subtitle: 'Typography pairings for canvas text'
  },
  media: {
    label: 'Media',
    subtitle: 'WebP off-thread image upload pipeline'
  }
};

export class StudioRail {
  private container: HTMLElement;
  private callbacks: StudioRailCallbacks;
  private activeTab: StudioTabId | null = null;
  private currentTool: StudioToolId = 'select';
  private currentColor = '#fef08a';

  private drawerEl: HTMLElement | null = null;
  private drawerTitleEl: HTMLElement | null = null;
  private drawerSubtitleEl: HTMLElement | null = null;

  private boundKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && this.activeTab !== null) {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      this.closeDrawer();
    }
  };

  constructor(container: HTMLElement, callbacks: StudioRailCallbacks) {
    this.container = container;
    this.callbacks = callbacks;
    this.render();
    this.bindEvents();
    window.addEventListener('keydown', this.boundKeyDown);
  }

  public openTab(tab: StudioTabId): void {
    this.activeTab = tab;
    this.syncTabUi();
  }

  public toggleTab(tab: StudioTabId): void {
    if (this.activeTab === tab) {
      this.closeDrawer();
    } else {
      this.openTab(tab);
    }
  }

  public closeDrawer(): void {
    if (this.activeTab === null) return;
    this.activeTab = null;
    this.syncTabUi();
  }

  public isOpen(): boolean {
    return this.activeTab !== null;
  }

  public getActiveTab(): StudioTabId | null {
    return this.activeTab;
  }

  public setTool(tool: StudioToolId): void {
    this.currentTool = tool;
    this.container.querySelectorAll('.studio-tool-card').forEach((btn) => {
      const isMatch = btn.getAttribute('data-tool') === tool;
      btn.classList.toggle('active', isMatch);
      btn.setAttribute('aria-pressed', String(isMatch));
    });
  }

  public setColor(color: string): void {
    this.currentColor = color;
    this.container.querySelectorAll('.studio-color-dot').forEach((dot) => {
      const isMatch = dot.getAttribute('data-color') === color;
      dot.classList.toggle('active', isMatch);
      dot.setAttribute('aria-pressed', String(isMatch));
    });
  }

  public destroy(): void {
    window.removeEventListener('keydown', this.boundKeyDown);
    this.container.innerHTML = '';
  }

  private render(): void {
    const templatesHtml = Object.entries(TEMPLATES_GALLERY)
      .slice(0, 8)
      .map(
        ([key, tpl]) => `
        <button
          type="button"
          class="studio-template-card"
          data-template-key="${escapeHtml(key)}"
          title="${escapeHtml(tpl.description)}"
        >
          <div class="studio-template-meta">
            <span class="studio-template-cat">${escapeHtml(tpl.category)}</span>
            <span class="studio-template-count">${tpl.nodes.length} items</span>
          </div>
          <div class="studio-template-name">${escapeHtml(tpl.name)}</div>
          <div class="studio-template-desc">${escapeHtml(tpl.description)}</div>
        </button>
      `
      )
      .join('');

    const swatchesHtml = STUDIO_COLOR_SWATCHES.map(
      (s) => `
      <button
        type="button"
        class="studio-color-dot color-dot${s.hex === this.currentColor ? ' active' : ''}"
        data-color="${escapeHtml(s.hex)}"
        style="background:${escapeHtml(s.hex)};"
        title="${escapeHtml(s.label)}"
        aria-label="${escapeHtml(s.label)}"
        aria-pressed="${s.hex === this.currentColor ? 'true' : 'false'}"
      ></button>
    `
    ).join('');

    const fontsHtml = STUDIO_FONT_PRESETS.map(
      (f) => `
      <button
        type="button"
        class="studio-font-card"
        data-font-id="${escapeHtml(f.id)}"
        data-font-family="${escapeHtml(f.family)}"
      >
        <div class="studio-font-top">
          <span class="studio-font-name">${escapeHtml(f.name)}</span>
          <span class="studio-font-badge">${escapeHtml(f.badge)}</span>
        </div>
        <div class="studio-font-sample" style="font-family:${escapeHtml(f.family)};">${escapeHtml(f.sample)}</div>
      </button>
    `
    ).join('');

    this.container.innerHTML = `
      <div class="studio-rail-shell" role="region" aria-label="Studio Tool Rail">
        <nav class="studio-rail-bar" aria-label="Studio Sections">
          <button
            type="button"
            class="studio-rail-tab"
            data-studio-tab="templates"
            aria-expanded="false"
            title="Templates"
          >
            <svg viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" fill="none" stroke-width="1.9"><rect x="3" y="3" width="7" height="7" rx="1.5"></rect><rect x="14" y="3" width="7" height="7" rx="1.5"></rect><rect x="3" y="14" width="7" height="7" rx="1.5"></rect><rect x="14" y="14" width="7" height="7" rx="1.5"></rect></svg>
            <span>Templates</span>
          </button>

          <button
            type="button"
            class="studio-rail-tab"
            data-studio-tab="elements"
            aria-expanded="false"
            title="Elements (Sticky, Box, Circle, Text, Frame, Connector)"
          >
            <svg viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" fill="none" stroke-width="1.9"><rect x="3" y="3" width="9" height="9" rx="2"></rect><circle cx="16.5" cy="16.5" r="4.5"></circle><path d="M14 5l6 6"></path></svg>
            <span>Elements</span>
          </button>

          <button
            type="button"
            class="studio-rail-tab"
            data-studio-tab="fonts"
            aria-expanded="false"
            title="Fonts"
          >
            <svg viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" fill="none" stroke-width="1.9"><polyline points="4 7 4 4 20 4 20 7"></polyline><line x1="9" y1="20" x2="15" y2="20"></line><line x1="12" y1="4" x2="12" y2="20"></line></svg>
            <span>Fonts</span>
          </button>

          <button
            type="button"
            class="studio-rail-tab"
            data-studio-tab="media"
            aria-expanded="false"
            title="Media"
          >
            <svg viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" fill="none" stroke-width="1.9"><rect x="3" y="3" width="18" height="18" rx="2.5"></rect><circle cx="8.5" cy="8.5" r="1.5"></circle><polyline points="21 15 16 10 5 21"></polyline></svg>
            <span>Media</span>
          </button>
        </nav>

        <aside id="studioRailDrawer" class="studio-rail-drawer" aria-hidden="true">
          <div class="studio-drawer-header">
            <div class="studio-drawer-heading">
              <h3 id="studioDrawerTitle">${escapeHtml(TAB_META.elements.label)}</h3>
              <p id="studioDrawerSubtitle">${escapeHtml(TAB_META.elements.subtitle)}</p>
            </div>
            <button
              type="button"
              id="btnCloseStudioDrawer"
              class="studio-drawer-close"
              title="Close panel (Esc)"
              aria-label="Close panel"
            >&times;</button>
          </div>

          <div class="studio-drawer-body">
            <!-- Templates Panel (Phase 4 Ready Container) -->
            <div class="studio-tab-panel" data-studio-panel="templates" hidden>
              <div class="studio-section-label">Blueprints & Workflows</div>
              <div class="studio-templates-list" data-hook="studio-templates-list">
                ${templatesHtml}
              </div>
            </div>

            <!-- Elements Panel (Live Canvas Tools & Swatches) -->
            <div class="studio-tab-panel" data-studio-panel="elements" hidden>
              <div class="studio-section-label">Cursor Mode</div>
              <div class="studio-mode-row" data-hook="studio-elements-modes">
                <button type="button" class="studio-tool-card tool-btn active" data-tool="select" aria-pressed="true" title="Select & Marquee (V)">
                  <svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" fill="none" stroke-width="2"><path d="M3 3l7 18 3-7 7-3L3 3z"></path></svg>
                  <span>Select</span>
                  <kbd>V</kbd>
                </button>
                <button type="button" class="studio-tool-card tool-btn" data-tool="pan" aria-pressed="false" title="Pan Hand Tool (H / Space)">
                  <svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" fill="none" stroke-width="2"><path d="M18 11V6a2 2 0 0 0-4 0v5"></path><path d="M14 10V4a2 2 0 0 0-4 0v6"></path><path d="M10 10.5V6a2 2 0 0 0-4 0v8"></path><path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.83L7 15"></path></svg>
                  <span>Pan</span>
                  <kbd>H</kbd>
                </button>
              </div>

              <div class="studio-section-label">Insert Elements</div>
              <div class="studio-elements-grid" data-hook="studio-elements-tools">
                <button type="button" class="studio-tool-card tool-btn" data-tool="sticky" aria-pressed="false" title="Add Sticky Note (N)">
                  <svg viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" fill="none" stroke-width="1.9"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline></svg>
                  <span>Sticky Note</span>
                  <kbd>N</kbd>
                </button>

                <button type="button" class="studio-tool-card tool-btn" data-tool="rectangle" aria-pressed="false" title="Add Rectangle Box (R)">
                  <svg viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" fill="none" stroke-width="1.9"><rect x="3" y="4" width="18" height="16" rx="2.5"></rect></svg>
                  <span>Rectangle</span>
                  <kbd>R</kbd>
                </button>

                <button type="button" class="studio-tool-card tool-btn" data-tool="circle" aria-pressed="false" title="Add Circle Node (C)">
                  <svg viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" fill="none" stroke-width="1.9"><circle cx="12" cy="12" r="9"></circle></svg>
                  <span>Circle</span>
                  <kbd>C</kbd>
                </button>

                <button type="button" class="studio-tool-card tool-btn" data-tool="text" aria-pressed="false" title="Add Text Block (T)">
                  <svg viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" fill="none" stroke-width="1.9"><polyline points="4 7 4 4 20 4 20 7"></polyline><line x1="9" y1="20" x2="15" y2="20"></line><line x1="12" y1="4" x2="12" y2="20"></line></svg>
                  <span>Text</span>
                  <kbd>T</kbd>
                </button>

                <button type="button" class="studio-tool-card tool-btn" data-tool="frame" aria-pressed="false" title="Add Presentation Frame (F)">
                  <svg viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" fill="none" stroke-width="1.9"><rect x="2" y="3" width="20" height="14" rx="2"></rect><line x1="8" y1="21" x2="16" y2="21"></line><line x1="12" y1="17" x2="12" y2="21"></line></svg>
                  <span>Frame</span>
                  <kbd>F</kbd>
                </button>

                <button type="button" class="studio-tool-card tool-btn" data-tool="connector" aria-pressed="false" title="Connector Arrow (L)">
                  <svg viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" fill="none" stroke-width="1.9"><line x1="5" y1="12" x2="19" y2="12"></line><polyline points="12 5 19 12 12 19"></polyline></svg>
                  <span>Connector</span>
                  <kbd>L</kbd>
                </button>
              </div>

              <div class="studio-section-label">Fill Palette</div>
              <div class="studio-swatches-row" data-hook="studio-elements-colors">
                ${swatchesHtml}
              </div>
            </div>

            <!-- Fonts Panel (Phase 4 Ready Container) -->
            <div class="studio-tab-panel" data-studio-panel="fonts" hidden>
              <div class="studio-section-label">Font Pairings</div>
              <div class="studio-fonts-list" data-hook="studio-fonts-list">
                ${fontsHtml}
              </div>
            </div>

            <!-- Media Panel (Phase 4 Ready Container) -->
            <div class="studio-tab-panel" data-studio-panel="media" hidden>
              <div class="studio-section-label">Upload Image (WebP)</div>
              <div class="studio-media-dropzone" data-hook="studio-media-dropzone">
                <svg viewBox="0 0 24 24" width="24" height="24" stroke="currentColor" fill="none" stroke-width="1.8"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="17 8 12 3 7 8"></polyline><line x1="12" y1="3" x2="12" y2="15"></line></svg>
                <div class="studio-media-hint">Drop PNG, JPEG, or WebP here</div>
                <button type="button" class="studio-media-btn" data-hook="studio-media-upload-btn">Choose Image</button>
                <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden data-hook="studio-media-input" />
              </div>
              <div class="studio-section-label">Uploaded Assets</div>
              <div class="studio-media-gallery" data-hook="studio-media-gallery">
                <div class="studio-empty-note">Uploaded board images will appear here.</div>
              </div>
            </div>
          </div>
        </aside>
      </div>
    `;

    this.drawerEl = this.container.querySelector('#studioRailDrawer');
    this.drawerTitleEl = this.container.querySelector('#studioDrawerTitle');
    this.drawerSubtitleEl = this.container.querySelector('#studioDrawerSubtitle');
    this.syncTabUi();
  }

  private bindEvents(): void {
    this.container.querySelectorAll('.studio-rail-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.getAttribute('data-studio-tab') as StudioTabId | null;
        if (tab) this.toggleTab(tab);
      });
    });

    this.container.querySelector('#btnCloseStudioDrawer')?.addEventListener('click', () => {
      this.closeDrawer();
    });

    // Elements tab tool clicks -> preserve exact tool/add behavior
    this.container.querySelectorAll('.studio-tool-card').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tool = btn.getAttribute('data-tool') as StudioToolId | null;
        if (!tool) return;
        this.setTool(tool);
        this.callbacks.onToolSelect(tool);
        if (['sticky', 'rectangle', 'circle', 'text', 'frame'].includes(tool)) {
          this.callbacks.onAddElement(tool, this.currentColor);
        }
      });
    });

    // Elements tab color swatches
    this.container.querySelectorAll('.studio-color-dot').forEach((dot) => {
      dot.addEventListener('click', () => {
        const color = dot.getAttribute('data-color');
        if (!color) return;
        this.setColor(color);
        this.callbacks.onColorChange(color);
      });
    });

    // Templates hook delegation
    this.container.querySelector('[data-hook="studio-templates-list"]')?.addEventListener('click', (e) => {
      const card = (e.target as HTMLElement).closest('.studio-template-card') as HTMLElement | null;
      const key = card?.getAttribute('data-template-key');
      if (key) {
        this.callbacks.onSelectTemplate?.(key);
      }
    });

    // Fonts hook delegation
    this.container.querySelector('[data-hook="studio-fonts-list"]')?.addEventListener('click', (e) => {
      const card = (e.target as HTMLElement).closest('.studio-font-card') as HTMLElement | null;
      const family = card?.getAttribute('data-font-family');
      if (family) {
        this.callbacks.onSelectFont?.(family);
      }
    });

    // Media upload trigger hook (ready for Phase 4 wiring)
    const fileInput = this.container.querySelector('[data-hook="studio-media-input"]') as HTMLInputElement | null;
    this.container.querySelector('[data-hook="studio-media-upload-btn"]')?.addEventListener('click', () => {
      fileInput?.click();
    });
    fileInput?.addEventListener('change', () => {
      const file = fileInput.files?.[0];
      if (file) {
        this.callbacks.onSelectMediaFile?.(file);
        fileInput.value = '';
      }
    });
  }

  private syncTabUi(): void {
    const isOpen = this.activeTab !== null;

    this.container.querySelectorAll('.studio-rail-tab').forEach((btn) => {
      const tab = btn.getAttribute('data-studio-tab') as StudioTabId | null;
      const active = tab === this.activeTab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-expanded', String(active));
    });

    if (this.drawerEl) {
      this.drawerEl.classList.toggle('open', isOpen);
      this.drawerEl.setAttribute('aria-hidden', String(!isOpen));
    }

    if (this.activeTab) {
      const meta = TAB_META[this.activeTab];
      if (this.drawerTitleEl) this.drawerTitleEl.textContent = meta.label;
      if (this.drawerSubtitleEl) this.drawerSubtitleEl.textContent = meta.subtitle;
    }

    this.container.querySelectorAll('.studio-tab-panel').forEach((panel) => {
      const panelTab = panel.getAttribute('data-studio-panel') as StudioTabId | null;
      const active = panelTab === this.activeTab;
      if (active) {
        panel.removeAttribute('hidden');
      } else {
        panel.setAttribute('hidden', '');
      }
    });
  }
}
