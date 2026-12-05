import type { CRDTStore } from '../store/crdt';
import type { CanvasElement, ConnectorStyle, ConnectorType } from '../types/canvas';
import { CURATED_FONTS, matchCuratedFont } from '../utils/fonts';
import { escapeHtml, sanitizeCssColor } from '../utils/sanitize';

export interface PropertyInspectorCallbacks {
  onDuplicateSelected: () => void;
  onGroupSelected: () => void;
  onUngroupSelected: () => void;
  onAlign: (alignment: 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom') => void;
  onDistribute: (direction: 'horizontal' | 'vertical') => void;
  onBringToFront: () => void;
  onSendToBack: () => void;
  onLockToggle: () => void;
  onToggleComments: () => void;
  onToggleTasks: () => void;
  onDeleteSelected: () => void;
}

const FILL_SWATCHES = [
  '#fef08a',
  '#bbf7d0',
  '#fbcfe8',
  '#bfdbfe',
  '#fed7aa',
  '#ddd6fe',
  '#ffffff',
  '#60a5fa',
  '#f472b6',
  '#1e293b'
];

const BORDER_SWATCHES = [
  { value: 'rgba(0,0,0,0.22)', preview: '#64748b', label: 'Default Subtle' },
  { value: '#0f172a', preview: '#0f172a', label: 'Obsidian Ink' },
  { value: '#3b82f6', preview: '#3b82f6', label: 'Studio Blue' },
  { value: '#FF4D00', preview: '#FF4D00', label: 'Accent Orange' },
  { value: '#10b981', preview: '#10b981', label: 'Emerald' },
  { value: '#ef4444', preview: '#ef4444', label: 'Alert Red' }
];

const FONT_SIZES = [11, 12, 14, 16, 18, 22, 28, 36];

function normalizeHexForPicker(color: string | undefined): string {
  if (!color) return '#fef08a';
  return /^#[0-9a-fA-F]{6}$/.test(color) ? color : '#fef08a';
}

export class PropertyInspector {
  private store: CRDTStore;
  private callbacks: PropertyInspectorCallbacks;
  private rootEl: HTMLElement;
  private selectedIds: string[] = [];
  private elementsMap: Map<string, CanvasElement>;
  private lastRenderHash = '';

  constructor(store: CRDTStore, callbacks: PropertyInspectorCallbacks) {
    this.store = store;
    this.callbacks = callbacks;
    this.elementsMap = store.getAllElements();

    const existing = document.getElementById('contextualSelectionBar');
    if (existing) {
      this.rootEl = existing;
    } else {
      this.rootEl = document.createElement('div');
      this.rootEl.id = 'contextualSelectionBar';
      document.body.appendChild(this.rootEl);
    }
    this.rootEl.className = 'contextual-selection-bar property-inspector-bar';
    this.rootEl.setAttribute('role', 'toolbar');
    this.rootEl.setAttribute('aria-label', 'Contextual Property Inspector');
    this.rootEl.setAttribute('aria-hidden', 'true');

    this.renderShell();
    this.bindEvents();
  }

  public setElementsMap(elements: Map<string, CanvasElement>): void {
    this.elementsMap = elements;
    this.refreshFromStore();
  }

  public updateSelection(selectedIds: string[]): void {
    this.selectedIds = [...selectedIds];
    this.refreshFromStore();
  }

  public refreshFromStore(): void {
    const allElements = this.elementsMap;
    const selected: CanvasElement[] = [];
    for (const id of this.selectedIds) {
      const el = allElements.get(id);
      if (el && !el.deleted) {
        selected.push(el);
      }
    }

    if (selected.length === 0) {
      this.lastRenderHash = '';
      this.rootEl.classList.remove('open');
      this.rootEl.setAttribute('aria-hidden', 'true');
      return;
    }

    const hash = this.computeSelectionHash(selected);
    this.rootEl.classList.add('open');
    this.rootEl.setAttribute('aria-hidden', 'false');

    if (hash !== this.lastRenderHash) {
      this.lastRenderHash = hash;
      this.renderDynamicControls(selected);
    }
  }

  public destroy(): void {
    this.rootEl.remove();
  }

  private computeSelectionHash(selected: CanvasElement[]): string {
    return selected
      .map((el) =>
        [
          el.id,
          el.type,
          el.color,
          el.fontFamily || '',
          el.fontSize || 14,
          el.textAlign || 'left',
          el.borderStyle || 'solid',
          el.borderColor || '',
          el.connectorType || 'straight',
          el.connectorStyle || 'solid',
          el.arrowStart ? 1 : 0,
          el.arrowEnd === false ? 0 : 1,
          el.locked ? 1 : 0
        ].join('|')
      )
      .join(';');
  }

  private renderShell(): void {
    this.rootEl.innerHTML = `
      <div id="inspectorPropsRow" class="inspector-props-row"></div>
      <div class="inspector-actions-row">
        <span id="selectionCountTag" class="selection-count-pill">1 selected</span>
        <span id="inspectorTypeBadge" class="inspector-type-badge">Element</span>
        <div class="contextual-divider"></div>

        <button type="button" id="ctxBtnDuplicate" class="btn-ctx" title="Duplicate (Ctrl+D)">Duplicate</button>
        <button type="button" id="ctxBtnGroup" class="btn-ctx" title="Group (Ctrl+G)">Group</button>
        <button type="button" id="ctxBtnUngroup" class="btn-ctx" title="Ungroup (Ctrl+Shift+G)">Ungroup</button>

        <div class="contextual-divider"></div>
        <button type="button" id="ctxBtnAlignLeft" class="btn-ctx" title="Align Left">Left</button>
        <button type="button" id="ctxBtnAlignCenter" class="btn-ctx" title="Align Center">Center</button>
        <button type="button" id="ctxBtnAlignRight" class="btn-ctx" title="Align Right">Right</button>
        <button type="button" id="ctxBtnDistributeH" class="btn-ctx" title="Distribute Horizontally">Distribute H</button>

        <div class="contextual-divider"></div>
        <button type="button" id="ctxBtnBringFront" class="btn-ctx" title="Bring to Front">↑ Front</button>
        <button type="button" id="ctxBtnSendBack" class="btn-ctx" title="Send to Back">↓ Back</button>
        <button type="button" id="ctxBtnLock" class="btn-ctx" title="Lock Selection">🔒 Lock</button>
        <button type="button" id="ctxBtnComment" class="btn-ctx" title="Add Comment">💬 Comment</button>
        <button type="button" id="ctxBtnTask" class="btn-ctx" title="Assign Task">📌 Task</button>
        <button type="button" id="ctxBtnDelete" class="btn-ctx btn-ctx-danger" title="Delete Selected (Del)">Delete</button>
      </div>
    `;
  }

  private renderDynamicControls(selected: CanvasElement[]): void {
    const countTag = document.getElementById('selectionCountTag');
    if (countTag) countTag.textContent = `${selected.length} selected`;

    const typeSet = new Set(selected.map((e) => e.type));
    const typeBadge = document.getElementById('inspectorTypeBadge');
    if (typeBadge) {
      const label =
        typeSet.size === 1
          ? selected[0].type.charAt(0).toUpperCase() + selected[0].type.slice(1)
          : `${typeSet.size} Types`;
      typeBadge.textContent = label;
    }

    const lockBtn = document.getElementById('ctxBtnLock');
    if (lockBtn) {
      const anyLocked = selected.some((e) => Boolean(e.locked));
      lockBtn.textContent = anyLocked ? '🔓 Unlock' : '🔒 Lock';
    }

    const primary = selected[0];
    const hasStickyOrText = selected.some((e) => e.type === 'sticky' || e.type === 'text');
    const hasBorderShape = selected.some((e) => e.type === 'rectangle' || e.type === 'circle' || e.type === 'image');
    const hasConnector = selected.some((e) => e.type === 'connector');

    const firstTextEl = selected.find((e) => e.type === 'sticky' || e.type === 'text') || primary;
    const firstShapeEl =
      selected.find((e) => e.type === 'rectangle' || e.type === 'circle' || e.type === 'image') || primary;
    const firstConnEl = selected.find((e) => e.type === 'connector') || primary;

    const parts: string[] = [];

    // 1. Fill / Stroke Color Swatches (shared)
    const activeColor = (primary.color || '#fef08a').toLowerCase();
    const colorDotsHtml = FILL_SWATCHES.map((hex) => {
      const isActive = activeColor === hex.toLowerCase();
      const safeHex = sanitizeCssColor(hex, '#fef08a');
      return `<button type="button" class="insp-color-dot${isActive ? ' active' : ''}" data-prop-color="${escapeHtml(safeHex)}" style="background:${escapeHtml(safeHex)};" title="Set color ${escapeHtml(safeHex)}" aria-label="Color ${escapeHtml(safeHex)}"></button>`;
    }).join('');
    parts.push(`
      <div class="inspector-group" data-insp-group="color">
        <span class="inspector-group-label">${hasConnector && typeSet.size === 1 ? 'Line' : 'Fill'}</span>
        <div class="inspector-swatches">
          ${colorDotsHtml}
          <input type="color" id="inspCustomColor" class="insp-color-picker" value="${escapeHtml(normalizeHexForPicker(primary.color))}" title="Custom Color" aria-label="Custom Color" />
        </div>
      </div>
    `);

    // 2. Sticky / Text Typography Controls
    if (hasStickyOrText) {
      const curFont = matchCuratedFont(firstTextEl.fontFamily).family;
      const curSize = firstTextEl.fontSize || 14;
      const curAlign = firstTextEl.textAlign || 'left';

      const fontOptionsHtml = CURATED_FONTS.map((f) => {
        const selectedAttr = curFont === f.family ? ' selected' : '';
        return `<option value="${escapeHtml(f.family)}"${selectedAttr}>${escapeHtml(f.name)}</option>`;
      }).join('');

      const sizeOptionsHtml = FONT_SIZES.map((sz) => {
        const selectedAttr = curSize === sz ? ' selected' : '';
        return `<option value="${sz}"${selectedAttr}>${sz}px</option>`;
      }).join('');
      const extraSizeOpt =
        FONT_SIZES.includes(curSize) ? '' : `<option value="${curSize}" selected>${curSize}px</option>`;

      parts.push(`
        <div class="inspector-divider"></div>
        <div class="inspector-group" data-insp-group="typography">
          <span class="inspector-group-label">Font</span>
          <select id="inspFontFamily" class="insp-select" aria-label="Font Family">
            ${fontOptionsHtml}
          </select>
          <select id="inspFontSize" class="insp-select insp-select-sm" aria-label="Font Size">
            ${extraSizeOpt}${sizeOptionsHtml}
          </select>
          <div class="insp-segmented" role="group" aria-label="Text Alignment">
            <button type="button" class="insp-seg-btn${curAlign === 'left' ? ' active' : ''}" data-prop-align="left" title="Align Left">L</button>
            <button type="button" class="insp-seg-btn${curAlign === 'center' ? ' active' : ''}" data-prop-align="center" title="Align Center">C</button>
            <button type="button" class="insp-seg-btn${curAlign === 'right' ? ' active' : ''}" data-prop-align="right" title="Align Right">R</button>
          </div>
        </div>
      `);
    }

    // 3. Shape Border Controls (Rectangle / Circle / Image)
    if (hasBorderShape) {
      const curBorderStyle = firstShapeEl.borderStyle || 'solid';
      const curBorderColor = (firstShapeEl.borderColor || 'rgba(0,0,0,0.22)').toLowerCase();

      const borderDotsHtml = BORDER_SWATCHES.map((b) => {
        const isActive = curBorderColor === b.value.toLowerCase();
        const safePreview = sanitizeCssColor(b.preview, '#000000');
        return `<button type="button" class="insp-color-dot insp-border-dot${isActive ? ' active' : ''}" data-prop-border-color="${escapeHtml(b.value)}" style="background:${escapeHtml(safePreview)};" title="${escapeHtml(b.label)}" aria-label="Border ${escapeHtml(b.label)}"></button>`;
      }).join('');

      parts.push(`
        <div class="inspector-divider"></div>
        <div class="inspector-group" data-insp-group="border">
          <span class="inspector-group-label">Border</span>
          <div class="insp-segmented" role="group" aria-label="Border Style">
            <button type="button" class="insp-seg-btn${curBorderStyle === 'solid' ? ' active' : ''}" data-prop-border-style="solid" title="Solid Border">Solid</button>
            <button type="button" class="insp-seg-btn${curBorderStyle === 'dashed' ? ' active' : ''}" data-prop-border-style="dashed" title="Dashed Border">Dashed</button>
            <button type="button" class="insp-seg-btn${curBorderStyle === 'none' ? ' active' : ''}" data-prop-border-style="none" title="No Border">None</button>
          </div>
          <div class="inspector-swatches">
            ${borderDotsHtml}
          </div>
        </div>
      `);
    }

    // 4. Connector Controls (Routing, Stroke Style, Start/End Arrows)
    if (hasConnector) {
      const curRoute = firstConnEl.connectorType || 'straight';
      const curStroke = firstConnEl.connectorStyle || 'solid';
      const hasStart = Boolean(firstConnEl.arrowStart);
      const hasEnd = firstConnEl.arrowEnd !== false;

      parts.push(`
        <div class="inspector-divider"></div>
        <div class="inspector-group" data-insp-group="connector">
          <span class="inspector-group-label">Route</span>
          <div class="insp-segmented" role="group" aria-label="Connector Routing">
            <button type="button" class="insp-seg-btn${curRoute === 'straight' ? ' active' : ''}" data-prop-conn-type="straight">Straight</button>
            <button type="button" class="insp-seg-btn${curRoute === 'curved' ? ' active' : ''}" data-prop-conn-type="curved">Curved</button>
            <button type="button" class="insp-seg-btn${curRoute === 'elbow' ? ' active' : ''}" data-prop-conn-type="elbow">Elbow</button>
          </div>
          <span class="inspector-group-label">Stroke</span>
          <div class="insp-segmented" role="group" aria-label="Connector Stroke">
            <button type="button" class="insp-seg-btn${curStroke === 'solid' ? ' active' : ''}" data-prop-conn-style="solid">Solid</button>
            <button type="button" class="insp-seg-btn${curStroke === 'dashed' ? ' active' : ''}" data-prop-conn-style="dashed">Dashed</button>
            <button type="button" class="insp-seg-btn${curStroke === 'dotted' ? ' active' : ''}" data-prop-conn-style="dotted">Dotted</button>
          </div>
          <span class="inspector-group-label">Arrows</span>
          <div class="insp-segmented" role="group" aria-label="Connector Arrows">
            <button type="button" class="insp-seg-btn${hasStart ? ' active' : ''}" data-prop-arrow="start" title="Toggle Start Arrowhead">&#9664; Start</button>
            <button type="button" class="insp-seg-btn${hasEnd ? ' active' : ''}" data-prop-arrow="end" title="Toggle End Arrowhead">End &#9654;</button>
          </div>
        </div>
      `);
    }

    const propsRow = document.getElementById('inspectorPropsRow');
    if (propsRow) {
      propsRow.innerHTML = parts.join('');
    }
  }

  private applyPatch(
    updates: Partial<CanvasElement>,
    predicate?: (el: CanvasElement) => boolean
  ): void {
    const allElements = this.elementsMap;
    const targetIds: string[] = [];
    for (const id of this.selectedIds) {
      const el = allElements.get(id);
      if (el && !el.deleted && (!predicate || predicate(el))) {
        targetIds.push(id);
      }
    }
    if (targetIds.length === 0) return;

    // Separate discrete inspector edits from prior drags so one Ctrl+Z reverts cleanly
    this.store.stopCapturing();
    this.store.transact(() => {
      for (const id of targetIds) {
        this.store.updateElement(id, updates);
      }
    });
  }

  private bindEvents(): void {
    this.rootEl.addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      const btn = target.closest('button') as HTMLButtonElement | null;
      if (!btn) return;

      const color = btn.getAttribute('data-prop-color');
      if (color) {
        this.applyPatch({ color });
        return;
      }

      const align = btn.getAttribute('data-prop-align') as CanvasElement['textAlign'] | null;
      if (align) {
        this.applyPatch({ textAlign: align }, (el) => el.type !== 'connector' && el.type !== 'image');
        return;
      }

      const borderStyle = btn.getAttribute('data-prop-border-style') as CanvasElement['borderStyle'] | null;
      if (borderStyle) {
        this.applyPatch({ borderStyle }, (el) => el.type !== 'connector' && el.type !== 'text');
        return;
      }

      const borderColor = btn.getAttribute('data-prop-border-color');
      if (borderColor) {
        this.applyPatch({ borderColor }, (el) => el.type !== 'connector' && el.type !== 'text');
        return;
      }

      const connType = btn.getAttribute('data-prop-conn-type') as ConnectorType | null;
      if (connType) {
        this.applyPatch({ connectorType: connType }, (el) => el.type === 'connector');
        return;
      }

      const connStyle = btn.getAttribute('data-prop-conn-style') as ConnectorStyle | null;
      if (connStyle) {
        this.applyPatch({ connectorStyle: connStyle }, (el) => el.type === 'connector');
        return;
      }

      const arrowSide = btn.getAttribute('data-prop-arrow');
      if (arrowSide === 'start' || arrowSide === 'end') {
        const all = this.elementsMap;
        const firstConn = this.selectedIds.map((id) => all.get(id)).find((el) => el?.type === 'connector');
        if (!firstConn) return;
        if (arrowSide === 'start') {
          this.applyPatch({ arrowStart: !firstConn.arrowStart }, (el) => el.type === 'connector');
        } else {
          const nextEnd = firstConn.arrowEnd === false ? true : false;
          this.applyPatch({ arrowEnd: nextEnd }, (el) => el.type === 'connector');
        }
        return;
      }

      switch (btn.id) {
        case 'ctxBtnDuplicate':
          this.callbacks.onDuplicateSelected();
          break;
        case 'ctxBtnGroup':
          this.callbacks.onGroupSelected();
          break;
        case 'ctxBtnUngroup':
          this.callbacks.onUngroupSelected();
          break;
        case 'ctxBtnAlignLeft':
          this.callbacks.onAlign('left');
          break;
        case 'ctxBtnAlignCenter':
          this.callbacks.onAlign('center');
          break;
        case 'ctxBtnAlignRight':
          this.callbacks.onAlign('right');
          break;
        case 'ctxBtnDistributeH':
          this.callbacks.onDistribute('horizontal');
          break;
        case 'ctxBtnBringFront':
          this.callbacks.onBringToFront();
          break;
        case 'ctxBtnSendBack':
          this.callbacks.onSendToBack();
          break;
        case 'ctxBtnLock':
          this.callbacks.onLockToggle();
          break;
        case 'ctxBtnComment':
          this.callbacks.onToggleComments();
          break;
        case 'ctxBtnTask':
          this.callbacks.onToggleTasks();
          break;
        case 'ctxBtnDelete':
          this.callbacks.onDeleteSelected();
          break;
      }
    });

    this.rootEl.addEventListener('change', (e) => {
      const target = e.target as HTMLElement;
      if (target.id === 'inspFontFamily') {
        const fontFamily = (target as HTMLSelectElement).value;
        this.applyPatch({ fontFamily }, (el) => el.type !== 'connector' && el.type !== 'image');
      } else if (target.id === 'inspFontSize') {
        const fontSize = Number((target as HTMLSelectElement).value);
        if (Number.isFinite(fontSize) && fontSize >= 8 && fontSize <= 96) {
          this.applyPatch({ fontSize }, (el) => el.type !== 'connector' && el.type !== 'image');
        }
      } else if (target.id === 'inspCustomColor') {
        const color = (target as HTMLInputElement).value;
        if (color) {
          this.applyPatch({ color });
        }
      }
    });
  }
}
