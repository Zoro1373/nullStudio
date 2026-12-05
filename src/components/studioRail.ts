import type { CanvasElement, ElementType } from '../types/canvas';
import { escapeHtml, sanitizeCssColor } from '../utils/sanitize';
import { CURATED_FONTS, matchCuratedFont } from '../utils/fonts';
import { TEMPLATES_GALLERY } from '../templates/gallery';

export type StudioTabId = 'templates' | 'elements' | 'fonts' | 'media';
export type StudioToolId = 'select' | 'sticky' | 'rectangle' | 'circle' | 'text' | 'connector' | 'pan' | 'frame';

export interface UploadedMediaAsset {
  id: string;
  url: string;
  name: string;
  width: number;
  height: number;
}

export interface StudioRailCallbacks {
  onToolSelect: (tool: StudioToolId) => void;
  onAddElement: (type: ElementType, color: string) => void;
  onColorChange: (color: string) => void;
  onSelectTemplate?: (templateKey: string) => void;
  onSelectFont?: (fontFamily: string) => void;
  onSelectMediaFile?: (file: File) => void;
  onSelectMediaAsset?: (asset: UploadedMediaAsset) => void;
}

const STUDIO_COLOR_SWATCHES = [
  { hex: '#fef08a', label: 'Solar Yellow' },
  { hex: '#bbf7d0', label: 'Mint Green' },
  { hex: '#fbcfe8', label: 'Rose Pink' },
  { hex: '#bfdbfe', label: 'Sky Blue' },
  { hex: '#fed7aa', label: 'Warm Amber' },
  { hex: '#ddd6fe', label: 'Soft Violet' }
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
    subtitle: '7 curated webfonts for sticky & canvas text'
  },
  media: {
    label: 'Media',
    subtitle: 'WebP off-thread image upload pipeline'
  }
};

function isAddableElementTool(tool: StudioToolId): tool is 'sticky' | 'rectangle' | 'circle' | 'text' | 'frame' {
  return tool === 'sticky' || tool === 'rectangle' || tool === 'circle' || tool === 'text' || tool === 'frame';
}

export class StudioRail {
  private container: HTMLElement;
  private callbacks: StudioRailCallbacks;
  private activeTab: StudioTabId | null = null;
  private currentColor = '#fef08a';
  private currentFontId = CURATED_FONTS[0].id;
  private mediaAssets: UploadedMediaAsset[] = [];

  private drawerEl: HTMLElement | null = null;
  private drawerTitleEl: HTMLElement | null = null;
  private drawerSubtitleEl: HTMLElement | null = null;
  private mediaDropzoneEl: HTMLElement | null = null;
  private mediaUploadBtnEl: HTMLButtonElement | null = null;
  private mediaStatusEl: HTMLElement | null = null;
  private mediaGalleryEl: HTMLElement | null = null;

  private boundKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && this.activeTab !== null) {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      this.closeDrawer(true);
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

  public closeDrawer(restoreFocus = false): void {
    const prevTab = this.activeTab;
    if (prevTab === null) return;
    this.activeTab = null;
    this.syncTabUi();
    if (restoreFocus) {
      const trigger = this.container.querySelector<HTMLElement>(`.studio-rail-tab[data-studio-tab="${prevTab}"]`);
      trigger?.focus();
    }
  }

  public isOpen(): boolean {
    return this.activeTab !== null;
  }

  public getActiveTab(): StudioTabId | null {
    return this.activeTab;
  }

  public setTool(tool: StudioToolId): void {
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

  public setFont(fontFamily: string): void {
    const matched = matchCuratedFont(fontFamily);
    this.currentFontId = matched.id;
    this.container.querySelectorAll('.studio-font-card').forEach((card) => {
      const isMatch = card.getAttribute('data-font-id') === matched.id;
      card.classList.toggle('active', isMatch);
      card.setAttribute('aria-pressed', String(isMatch));
    });
  }

  public setMediaUploading(uploading: boolean, statusMessage: string = ''): void {
    if (this.mediaDropzoneEl) {
      this.mediaDropzoneEl.classList.toggle('uploading', uploading);
    }
    if (this.mediaUploadBtnEl) {
      this.mediaUploadBtnEl.disabled = uploading;
      this.mediaUploadBtnEl.textContent = uploading ? 'Compressing WebP...' : 'Choose Image';
    }
    if (this.mediaStatusEl) {
      this.mediaStatusEl.textContent = statusMessage;
      this.mediaStatusEl.hidden = !statusMessage;
    }
  }

  public addMediaAsset(asset: Omit<UploadedMediaAsset, 'id'>): void {
    const cleanUrl = asset.url.trim();
    if (!cleanUrl || /^data:/i.test(cleanUrl) || /;base64,/i.test(cleanUrl)) return;

    const existingIdx = this.mediaAssets.findIndex((item) => item.url === cleanUrl);
    const nextAsset: UploadedMediaAsset = {
      id: existingIdx >= 0 ? this.mediaAssets[existingIdx].id : `media_${Date.now()}_${this.mediaAssets.length + 1}`,
      url: cleanUrl,
      name: asset.name || 'Uploaded Image',
      width: Number.isFinite(asset.width) && asset.width > 0 ? Math.round(asset.width) : 320,
      height: Number.isFinite(asset.height) && asset.height > 0 ? Math.round(asset.height) : 220
    };

    if (existingIdx >= 0) {
      this.mediaAssets.splice(existingIdx, 1);
    }
    this.mediaAssets.unshift(nextAsset);
    this.renderMediaGallery();
  }

  public syncMediaAssetsFromElements(elements: Map<string, CanvasElement>): void {
    let changed = false;
    elements.forEach((el) => {
      if (el.deleted || el.type !== 'image' || typeof el.imageUrl !== 'string') return;
      const cleanUrl = el.imageUrl.trim();
      if (!cleanUrl || /^data:/i.test(cleanUrl) || /;base64,/i.test(cleanUrl)) return;
      if (this.mediaAssets.some((item) => item.url === cleanUrl)) return;
      this.mediaAssets.push({
        id: `media_board_${el.id}`,
        url: cleanUrl,
        name: el.imageCaption || el.text || 'Board Image',
        width: Math.round(el.width) || 320,
        height: Math.round(el.height) || 220
      });
      changed = true;
    });
    if (changed) {
      this.renderMediaGallery();
    }
  }

  private renderMediaGallery(): void {
    if (!this.mediaGalleryEl) return;
    if (this.mediaAssets.length === 0) {
      this.mediaGalleryEl.innerHTML = '<div class="studio-empty-note">Uploaded board images will appear here.</div>';
      return;
    }

    this.mediaGalleryEl.innerHTML = this.mediaAssets
      .map(
        (asset) => `
      <button
        type="button"
        class="studio-media-card"
        data-media-url="${escapeHtml(asset.url)}"
        title="Insert ${escapeHtml(asset.name)} at viewport center"
      >
        <div class="studio-media-thumb-wrap">
          <img
            src="${escapeHtml(asset.url)}"
            alt="${escapeHtml(asset.name)}"
            loading="lazy"
            class="studio-media-thumb"
          />
        </div>
        <div class="studio-media-meta">
          <div class="studio-media-name">${escapeHtml(asset.name)}</div>
          <div class="studio-media-dims">${asset.width}×${asset.height} WebP</div>
        </div>
      </button>
    `
      )
      .join('');
  }

  public destroy(): void {
    window.removeEventListener('keydown', this.boundKeyDown);
    this.container.innerHTML = '';
  }

  private render(): void {
    const templatesHtml = Object.entries(TEMPLATES_GALLERY)
      .map(([key, tpl]) => {
        const previewColors = Array.from(
          new Set(tpl.nodes.map((n) => n.color).filter((c) => c && c !== '#1e293b'))
        ).slice(0, 4);
        const swatchesPreview = previewColors
          .map((c) => `<span class="studio-template-swatch" style="background:${escapeHtml(sanitizeCssColor(c, '#fef08a'))};"></span>`)
          .join('');
        const linkSummary = tpl.connections.length > 0 ? ` · ${tpl.connections.length} links` : '';
        return `
        <button
          type="button"
          class="studio-template-card"
          data-template-key="${escapeHtml(key)}"
          title="${escapeHtml(tpl.description)}"
        >
          <div class="studio-template-meta">
            <span class="studio-template-cat">${escapeHtml(tpl.category || 'Studio')}</span>
            <span class="studio-template-count">${tpl.nodes.length} nodes${escapeHtml(linkSummary)}</span>
          </div>
          <div class="studio-template-name">${escapeHtml(tpl.title)}</div>
          <div class="studio-template-desc">${escapeHtml(tpl.description)}</div>
          <div class="studio-template-footer">
            <div class="studio-template-swatches">${swatchesPreview}</div>
            <span class="studio-template-cta">+ Place</span>
          </div>
        </button>
      `;
      })
      .join('');

    const swatchesHtml = STUDIO_COLOR_SWATCHES.map(
      (s) => `
      <button
        type="button"
        class="studio-color-dot color-dot${s.hex === this.currentColor ? ' active' : ''}"
        data-color="${escapeHtml(s.hex)}"
        style="background:${escapeHtml(sanitizeCssColor(s.hex, '#fef08a'))};"
        title="${escapeHtml(s.label)}"
        aria-label="${escapeHtml(s.label)}"
        aria-pressed="${s.hex === this.currentColor ? 'true' : 'false'}"
      ></button>
    `
    ).join('');

    const fontsHtml = CURATED_FONTS.map((f) => {
      const isActive = f.id === this.currentFontId;
      return `
      <button
        type="button"
        class="studio-font-card${isActive ? ' active' : ''}"
        data-font-id="${escapeHtml(f.id)}"
        data-font-family="${escapeHtml(f.family)}"
        aria-pressed="${isActive ? 'true' : 'false'}"
      >
        <div class="studio-font-top">
          <span class="studio-font-name" style="font-family:${escapeHtml(f.family)};">${escapeHtml(f.name)}</span>
          <span class="studio-font-badge">${escapeHtml(f.badge)}</span>
        </div>
        <div class="studio-font-sample" style="font-family:${escapeHtml(f.family)};">${escapeHtml(f.sample)}</div>
      </button>
    `;
    }).join('');

    this.container.innerHTML = `
      <div class="studio-rail-shell" role="region" aria-label="Studio Tool Rail">
        <nav class="studio-rail-bar" aria-label="Studio Sections">
          <button
            type="button"
            class="studio-rail-tab"
            data-studio-tab="templates"
            aria-expanded="false"
            aria-controls="studioRailDrawer"
            title="Templates"
          >
            <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" fill="none" stroke-width="1.9"><rect x="3" y="3" width="7" height="7" rx="1.5"></rect><rect x="14" y="3" width="7" height="7" rx="1.5"></rect><rect x="3" y="14" width="7" height="7" rx="1.5"></rect><rect x="14" y="14" width="7" height="7" rx="1.5"></rect></svg>
            <span>Templates</span>
          </button>

          <button
            type="button"
            class="studio-rail-tab"
            data-studio-tab="elements"
            aria-expanded="false"
            aria-controls="studioRailDrawer"
            title="Elements (Sticky, Box, Circle, Text, Frame, Connector)"
          >
            <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" fill="none" stroke-width="1.9"><rect x="3" y="3" width="9" height="9" rx="2"></rect><circle cx="16.5" cy="16.5" r="4.5"></circle><path d="M14 5l6 6"></path></svg>
            <span>Elements</span>
          </button>

          <button
            type="button"
            class="studio-rail-tab"
            data-studio-tab="fonts"
            aria-expanded="false"
            aria-controls="studioRailDrawer"
            title="Fonts"
          >
            <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" fill="none" stroke-width="1.9"><polyline points="4 7 4 4 20 4 20 7"></polyline><line x1="9" y1="20" x2="15" y2="20"></line><line x1="12" y1="4" x2="12" y2="20"></line></svg>
            <span>Fonts</span>
          </button>

          <button
            type="button"
            class="studio-rail-tab"
            data-studio-tab="media"
            aria-expanded="false"
            aria-controls="studioRailDrawer"
            title="Media"
          >
            <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" fill="none" stroke-width="1.9"><rect x="3" y="3" width="18" height="18" rx="2.5"></rect><circle cx="8.5" cy="8.5" r="1.5"></circle><polyline points="21 15 16 10 5 21"></polyline></svg>
            <span>Media</span>
          </button>
        </nav>

        <aside id="studioRailDrawer" class="studio-rail-drawer" aria-hidden="true" aria-labelledby="studioDrawerTitle" inert>
          <div class="studio-drawer-header">
            <div class="studio-drawer-heading">
              <h2 id="studioDrawerTitle">${escapeHtml(TAB_META.elements.label)}</h2>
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

            <!-- Media Panel -->
            <div class="studio-tab-panel" data-studio-panel="media" hidden>
              <div class="studio-section-label">Upload Image (WebP)</div>
              <div class="studio-media-dropzone" data-hook="studio-media-dropzone">
                <svg aria-hidden="true" viewBox="0 0 24 24" width="24" height="24" stroke="currentColor" fill="none" stroke-width="1.8"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="17 8 12 3 7 8"></polyline><line x1="12" y1="3" x2="12" y2="15"></line></svg>
                <div class="studio-media-hint">Drop PNG, JPEG, or WebP here</div>
                <button type="button" class="studio-media-btn" data-hook="studio-media-upload-btn">Choose Image</button>
                <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden data-hook="studio-media-input" aria-label="Upload image file" />
                <div class="studio-media-status" data-hook="studio-media-status" role="status" aria-live="polite" hidden></div>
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
    this.mediaDropzoneEl = this.container.querySelector('[data-hook="studio-media-dropzone"]');
    this.mediaUploadBtnEl = this.container.querySelector('[data-hook="studio-media-upload-btn"]');
    this.mediaStatusEl = this.container.querySelector('[data-hook="studio-media-status"]');
    this.mediaGalleryEl = this.container.querySelector('[data-hook="studio-media-gallery"]');
    this.syncTabUi();
    this.renderMediaGallery();
  }

  private bindEvents(): void {
    this.container.querySelectorAll('.studio-rail-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.getAttribute('data-studio-tab') as StudioTabId | null;
        if (tab) this.toggleTab(tab);
      });
    });

    this.container.querySelector('#btnCloseStudioDrawer')?.addEventListener('click', () => {
      this.closeDrawer(true);
    });

    // Elements tab tool clicks -> preserve exact tool/add behavior
    this.container.querySelectorAll('.studio-tool-card').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tool = btn.getAttribute('data-tool') as StudioToolId | null;
        if (!tool) return;
        this.setTool(tool);
        this.callbacks.onToolSelect(tool);
        if (isAddableElementTool(tool)) {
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

    // Media upload trigger, dropzone drag-and-drop & reusable gallery cards
    const fileInput = this.container.querySelector('[data-hook="studio-media-input"]') as HTMLInputElement | null;
    this.mediaUploadBtnEl?.addEventListener('click', () => {
      fileInput?.click();
    });
    fileInput?.addEventListener('change', () => {
      const file = fileInput.files?.[0];
      if (file) {
        this.callbacks.onSelectMediaFile?.(file);
        fileInput.value = '';
      }
    });

    const dropzone = this.mediaDropzoneEl;
    if (dropzone) {
      dropzone.addEventListener('dragenter', (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropzone.classList.add('drag-over');
      });
      dropzone.addEventListener('dragover', (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropzone.classList.add('drag-over');
      });
      dropzone.addEventListener('dragleave', (e) => {
        if (e.relatedTarget instanceof Node && dropzone.contains(e.relatedTarget)) return;
        dropzone.classList.remove('drag-over');
      });
      dropzone.addEventListener('drop', (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropzone.classList.remove('drag-over');
        const file = e.dataTransfer?.files?.[0];
        if (file) {
          this.callbacks.onSelectMediaFile?.(file);
        }
      });
    }

    this.mediaGalleryEl?.addEventListener('click', (e) => {
      const card = (e.target as HTMLElement).closest('.studio-media-card') as HTMLElement | null;
      const url = card?.getAttribute('data-media-url');
      if (!url) return;
      const asset = this.mediaAssets.find((item) => item.url === url);
      if (asset) {
        this.callbacks.onSelectMediaAsset?.(asset);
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
      this.drawerEl.toggleAttribute('inert', !isOpen);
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
