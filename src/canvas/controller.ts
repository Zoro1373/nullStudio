import { SpatialGrid } from './spatialIndex';
import { GpuStage } from './gpuStage';
import { getTheme, onThemeChange } from '../utils/theme';
import { sanitizeImageUrl } from '../utils/sanitize';
import type {
  CanvasController,
  CanvasElement,
  UserPresence
} from '../types/canvas';

export interface CanvasCallbacks {
  onElementMoved?: (id: string, x: number, y: number) => void;
  onElementsMoved?: (ids: string[], dx: number, dy: number) => void;
  onElementsMovedBatch?: (updates: Array<{ id: string; x: number; y: number }>) => void;
  onElementResized?: (id: string, x: number, y: number, width: number, height: number) => void;
  onElementRotated?: (id: string, rotation: number) => void;
  onElementSelected?: (id: string | null) => void;
  onSelectionChange?: (selectedIds: string[]) => void;
  onRequestEdit?: (id: string) => void;
  onDragStart?: () => void;
  onDragEnd?: () => void;
  onStatsUpdate?: (stats: { total: number; visible: number; culled: number; drawTimeMs?: number; peers?: number }) => void;
  onFrameTick?: (drawTimeMs: number) => void;
  onResolveConflict?: (id: string, keepOther: boolean) => void;
  onCursorMove?: (x: number, y: number, selectedIds: string[]) => void;
  onCreateConnector?: (fromId: string, toId: string) => void;
  onFileDrop?: (file: File, worldX: number, worldY: number) => void;
}

type ResizeHandleType = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'rot';

interface SmartGuide {
  type: 'x' | 'y';
  pos: number;
  start: number;
  end: number;
}

export class CanvasEngine implements CanvasController {
  private container: HTMLElement | null = null;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private gpuStage: GpuStage | null = null;
  private gpuCanvas: HTMLCanvasElement | null = null;
  private elements = new Map<string, CanvasElement>();
  private remotePeers = new Map<number, UserPresence>();
  private localUser: { name: string; color: string; cursor: { x: number; y: number } | null } = {
    name: 'Alice (Client A)',
    color: '#3b82f6',
    cursor: null
  };

  // Element sorting & category cache for rock-solid 60+ FPS stability
  private cachedShapes: CanvasElement[] = [];
  private cachedConnectors: CanvasElement[] = [];
  private cachedFrames: CanvasElement[] = [];
  private elementsDirty: boolean = true;
  private dirtyElementIds = new Set<string>();
  private visibleElementIds = new Set<string>();
  private connectorsByNode = new Map<string, Set<string>>();
  private lastStats = { total: -1, visible: -1, culled: -1, peers: -1 };
  private lastDrawTimeMs = 0;

  // Dirty-flag system: skip full redraw when nothing on canvas has changed
  private renderDirty = true;
  private lastCameraState = { x: NaN, y: NaN, zoom: NaN };
  private lastPeersVersion = 0;   // bumped on setPeers
  private lastSelectionHash = '';  // stringified selected ids
  private interactingNow = false;  // true while panning/dragging/resizing

  // Dual-mode frame stagger: 0 = draw every frame; 1 = draw odd frames only
  private frameOffset = 0;
  private frameCount = 0;

  // Offscreen caches for dot grid, minimap, text layout, and peer label widths
  private dotPatternCanvas: HTMLCanvasElement | null = null;
  private dotPattern: CanvasPattern | null = null;
  private dotPatternStep = 0;
  private minimapCacheCanvas: HTMLCanvasElement | null = null;
  private minimapDirty = true;
  private lastMinimapBuildAt = 0;
  private textLayoutCache = new Map<string, { lines: string[]; truncated: boolean }>();
  private peerNameWidthCache = new Map<string, number>();

  // Camera state
  private camera = { x: 0, y: 0, zoom: 1.0 };
  private cullingEnabled: boolean = true;
  private showMinimap: boolean = true;
  private snapToGridEnabled: boolean = false;
  private gridStep: number = 20;
  private spacePanPressed: boolean = false;

  // Selection & Multi-select State
  private selectedIds: Set<string> = new Set();
  private connectingFromId: string | null = null;

  // Interaction State
  private isPanning: boolean = false;
  private panStart = { x: 0, y: 0 };
  private cameraStart = { x: 0, y: 0 };

  private isDragging: boolean = false;
  private draggingId: string | null = null;
  private dragStartWorld = { x: 0, y: 0 };
  private dragElementStartPositions = new Map<string, { x: number; y: number }>();
  private lastDragCommitTime: number = 0;
  private isMinimapDragging: boolean = false;

  // Marquee Selection Box
  private isMarqueeActive: boolean = false;
  private marqueeStart = { x: 0, y: 0 };
  private marqueeEnd = { x: 0, y: 0 };

  // Resize & Rotation Gizmo State
  private activeHandle: ResizeHandleType | null = null;
  private resizeStartBox = { x: 0, y: 0, width: 0, height: 0, rotation: 0 };
  private resizeStartPointer = { x: 0, y: 0 };

  // Smart Alignment Guides
  private activeGuides: SmartGuide[] = [];

  // Spatial Indexing for 10,000+ elements
  private spatialGrid = new SpatialGrid<CanvasElement>(320);

  // Image cache
  private imageCache = new Map<string, HTMLImageElement>();

  private currentTool:
    | 'select'
    | 'sticky'
    | 'rectangle'
    | 'circle'
    | 'text'
    | 'connector'
    | 'pan'
    | 'frame'
    | 'image' = 'select';

  private callbacks: CanvasCallbacks = {};
  private animationFrameId: number | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private cameraListeners = new Set<() => void>();
  private pulsePhase = 0;

  // Bound window listeners so destroy() cleans them up cleanly
  private boundPointerMove = (e: PointerEvent) => this.handlePointerMove(e);
  private boundPointerUp = (e: PointerEvent) => this.handlePointerUp(e);
  private unsubscribeTheme: (() => void) | null = null;

  constructor(callbacks: CanvasCallbacks = {}) {
    this.callbacks = callbacks;
    this.unsubscribeTheme = onThemeChange(() => {
      this.dotPattern = null;
      this.dotPatternStep = 0;
      this.minimapDirty = true;
      this.renderDirty = true;
    });
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'canvas-viewport overlay-stage-canvas';
    this.canvas.style.display = 'block';
    this.canvas.style.width = '100%';
    this.canvas.style.height = '100%';
    this.ctx = this.canvas.getContext('2d', { alpha: true, desynchronized: true })!;
  }

  public async init(container: HTMLElement): Promise<void> {
    this.container = container;
    const isPrimary = container.id === 'primaryCanvasContainer';

    const existingGpu = container.querySelector('.gpu-stage-canvas') as HTMLCanvasElement | null;
    const existingOverlay = container.querySelector('.overlay-stage-canvas') as HTMLCanvasElement | null;

    this.canvas.id =
      existingOverlay?.id || (isPrimary ? 'overlay-stage' : 'overlay-stage-secondary');
    this.canvas.className = 'canvas-viewport overlay-stage-canvas';

    const gpuCanvas = existingGpu || document.createElement('canvas');
    gpuCanvas.id = existingGpu?.id || (isPrimary ? 'gpu-stage' : 'gpu-stage-secondary');
    gpuCanvas.className = 'gpu-stage-canvas';
    this.gpuCanvas = gpuCanvas;

    if (existingOverlay && existingOverlay !== this.canvas) {
      existingOverlay.remove();
    }
    if (!gpuCanvas.parentElement) {
      container.appendChild(gpuCanvas);
    }
    if (this.canvas.parentElement !== container) {
      container.appendChild(this.canvas);
    }

    this.resizeCanvas();
    this.setupEventListeners();

    this.resizeObserver = new ResizeObserver(() => this.resizeCanvas());
    this.resizeObserver.observe(container);

    this.startRenderLoop();

    this.gpuStage = new GpuStage({
      onTextureReady: (ids) => {
        for (const id of ids) {
          this.dirtyElementIds.add(id);
        }
        this.renderDirty = true;
      }
    });
    const rect = container.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    try {
      await this.gpuStage.init(
        gpuCanvas,
        Math.max(1, Math.round(rect.width)),
        Math.max(1, Math.round(rect.height)),
        dpr
      );
      for (const id of this.elements.keys()) {
        this.dirtyElementIds.add(id);
      }
      this.gpuStage.syncCamera(this.camera);
      this.renderDirty = true;
    } catch (err) {
      console.warn('[CanvasEngine] GpuStage initialization failed, continuing with overlay stage:', err);
    }
  }

  public getGpuStage(): GpuStage | null {
    return this.gpuStage;
  }

  public setSpacePan(active: boolean): void {
    this.spacePanPressed = active;
    if (!this.isPanning) {
      this.canvas.style.cursor = active || this.currentTool === 'pan' ? 'grab' : this.currentTool === 'select' ? 'default' : 'crosshair';
    }
  }

  public setTool(
    tool: 'select' | 'sticky' | 'rectangle' | 'circle' | 'text' | 'connector' | 'pan' | 'frame' | 'image'
  ): void {
    this.currentTool = tool;
    this.canvas.style.cursor = tool === 'pan' ? 'grab' : tool === 'select' ? 'default' : 'crosshair';
  }

  /** Call from main.ts on the secondary engine so its rAF fires on odd frames,
   *  keeping both engines on alternating frame slots and halving per-frame JS load. */
  public setFrameOffset(offset: 0 | 1): void {
    this.frameOffset = offset;
  }

  /** Mark the engine dirty so the next rAF actually redraws.
   *  Called externally whenever peers or other state change without going through
   *  setElements/setPeers (e.g. animation tick with no position change). */
  public markDirty(): void {
    this.renderDirty = true;
  }

  public markAllElementsDirty(): void {
    this.gpuStage?.invalidateAll();
    this.textLayoutCache.clear();
    for (const id of this.elements.keys()) {
      this.dirtyElementIds.add(id);
    }
    this.renderDirty = true;
  }

  public setElements(newElements: Map<string, CanvasElement>): void {
    // Preserve actively dragged/resized local coordinates so mid-drag CRDT updates don't snap back
    let activeOverride: Map<string, { x: number; y: number; width: number; height: number; rotation?: number }> | null = null;
    if (this.isDragging || this.activeHandle) {
      activeOverride = new Map();
      for (const id of this.selectedIds) {
        const cur = this.elements.get(id);
        if (cur) {
          activeOverride.set(id, { x: cur.x, y: cur.y, width: cur.width, height: cur.height, rotation: cur.rotation });
        }
      }
    }

    for (const oldId of this.elements.keys()) {
      this.dirtyElementIds.add(oldId);
    }

    this.elements = new Map(newElements);
    if (activeOverride) {
      for (const [id, pos] of activeOverride) {
        const el = this.elements.get(id);
        if (el) {
          el.x = pos.x;
          el.y = pos.y;
          el.width = pos.width;
          el.height = pos.height;
          if (pos.rotation !== undefined) el.rotation = pos.rotation;
        }
      }
    }

    this.rebuildConnectorIndex();
    for (const id of this.elements.keys()) {
      this.dirtyElementIds.add(id);
    }

    this.elementsDirty = true;
    this.minimapDirty = true;
    this.renderDirty = true;
    this.spatialGrid.clear();
    for (const el of this.elements.values()) {
      if (!el.deleted && el.type !== 'connector' && !el.hidden) {
        this.spatialGrid.insert(el);
      }
    }
    this.pruneSelection();
  }

  private linkConnector(conn: CanvasElement): void {
    if (conn.type !== 'connector' || conn.deleted || conn.hidden) return;
    if (conn.fromId) {
      let set = this.connectorsByNode.get(conn.fromId);
      if (!set) {
        set = new Set();
        this.connectorsByNode.set(conn.fromId, set);
      }
      set.add(conn.id);
    }
    if (conn.toId) {
      let set = this.connectorsByNode.get(conn.toId);
      if (!set) {
        set = new Set();
        this.connectorsByNode.set(conn.toId, set);
      }
      set.add(conn.id);
    }
  }

  private unlinkConnector(conn: CanvasElement): void {
    if (conn.type !== 'connector') return;
    if (conn.fromId) {
      const set = this.connectorsByNode.get(conn.fromId);
      if (set) {
        set.delete(conn.id);
        if (set.size === 0) this.connectorsByNode.delete(conn.fromId);
      }
    }
    if (conn.toId) {
      const set = this.connectorsByNode.get(conn.toId);
      if (set) {
        set.delete(conn.id);
        if (set.size === 0) this.connectorsByNode.delete(conn.toId);
      }
    }
  }

  private rebuildConnectorIndex(): void {
    this.connectorsByNode.clear();
    for (const el of this.elements.values()) {
      if (el.type === 'connector' && !el.deleted && !el.hidden) {
        this.linkConnector(el);
      }
    }
  }

  private markElementAndConnectorsDirty(id: string): void {
    this.dirtyElementIds.add(id);
    const attached = this.connectorsByNode.get(id);
    if (attached) {
      for (const connId of attached) {
        this.dirtyElementIds.add(connId);
      }
    }
  }

  public patchElements(
    allElements: Map<string, CanvasElement>,
    changedIds?: Set<string>,
    removedIds?: Set<string>
  ): void {
    if (!changedIds && !removedIds) {
      this.setElements(allElements);
      return;
    }

    let structureDirty = false;

    if (removedIds) {
      for (const id of removedIds) {
        const prev = this.elements.get(id);
        if (prev) {
          this.unlinkConnector(prev);
          this.elements.delete(id);
          this.spatialGrid.remove(id);
          this.markElementAndConnectorsDirty(id);
          structureDirty = true;
        }
      }
    }

    if (changedIds) {
      for (const id of changedIds) {
        const next = allElements.get(id);
        const prev = this.elements.get(id);
        if (!next || next.deleted) {
          if (prev) this.unlinkConnector(prev);
          if (this.elements.delete(id)) {
            this.spatialGrid.remove(id);
            this.markElementAndConnectorsDirty(id);
            structureDirty = true;
          }
          continue;
        }

        // Preserve actively dragged/resized local state
        if ((this.isDragging || this.activeHandle) && this.selectedIds.has(id)) {
          if (prev) {
            next.x = prev.x;
            next.y = prev.y;
            next.width = prev.width;
            next.height = prev.height;
            next.rotation = prev.rotation;
          }
        }

        if (prev) this.unlinkConnector(prev);
        if (!prev || prev.type !== next.type || prev.zIndex !== next.zIndex || prev.hidden !== next.hidden) {
          structureDirty = true;
        }
        this.elements.set(id, next);
        this.linkConnector(next);
        this.markElementAndConnectorsDirty(id);

        if (next.type !== 'connector' && !next.hidden) {
          if (
            !prev ||
            prev.x !== next.x ||
            prev.y !== next.y ||
            prev.width !== next.width ||
            prev.height !== next.height ||
            prev.hidden !== next.hidden ||
            Boolean(prev.conflict) !== Boolean(next.conflict) ||
            prev.conflict?.field !== next.conflict?.field ||
            prev.conflict?.winning !== next.conflict?.winning ||
            prev.flashUntil !== next.flashUntil
          ) {
            this.spatialGrid.update(next);
          } else if (!this.spatialGrid.has(id)) {
            this.spatialGrid.insert(next);
          }
        } else {
          this.spatialGrid.remove(id);
        }
      }
    }

    if (structureDirty) {
      this.elementsDirty = true;
    } else if (changedIds && changedIds.size > 0) {
      // Refresh cached category arrays in place when only properties changed
      for (const id of changedIds) {
        const next = this.elements.get(id);
        if (!next || next.deleted || next.hidden) continue;
        if (next.type === 'connector') {
          const idx = this.cachedConnectors.findIndex((c) => c.id === id);
          if (idx >= 0) this.cachedConnectors[idx] = next;
          else this.elementsDirty = true;
        } else if (next.type === 'frame') {
          const idx = this.cachedFrames.findIndex((f) => f.id === id);
          if (idx >= 0) this.cachedFrames[idx] = next;
          else this.elementsDirty = true;
        } else {
          const idx = this.cachedShapes.findIndex((s) => s.id === id);
          if (idx >= 0) this.cachedShapes[idx] = next;
          else this.elementsDirty = true;
        }
      }
    }

    this.minimapDirty = true;
    this.renderDirty = true;
    this.pruneSelection();
  }

  private pruneSelection(): void {
    let selectionChanged = false;
    for (const id of this.selectedIds) {
      const el = this.elements.get(id);
      if (!el || el.deleted) {
        this.selectedIds.delete(id);
        selectionChanged = true;
      }
    }
    if (selectionChanged) {
      this.callbacks.onSelectionChange?.(Array.from(this.selectedIds));
    }
  }

  public upsertElement(el: CanvasElement): void {
    const prev = this.elements.get(el.id);
    if (prev) this.unlinkConnector(prev);

    if (this.isDragging && this.selectedIds.has(el.id)) {
      if (prev) {
        el.x = prev.x;
        el.y = prev.y;
      }
    }
    this.elements.set(el.id, el);
    this.linkConnector(el);
    this.markElementAndConnectorsDirty(el.id);
    this.elementsDirty = true;
    this.minimapDirty = true;
    this.renderDirty = true;
    if (!el.deleted && el.type !== 'connector' && !el.hidden) {
      this.spatialGrid.update(el);
    } else {
      this.spatialGrid.remove(el.id);
    }
  }

  public removeElement(id: string): void {
    const prev = this.elements.get(id);
    if (prev) this.unlinkConnector(prev);
    this.elements.delete(id);
    this.markElementAndConnectorsDirty(id);
    this.elementsDirty = true;
    this.minimapDirty = true;
    this.renderDirty = true;
    this.spatialGrid.remove(id);
    if (this.selectedIds.has(id)) {
      this.selectedIds.delete(id);
      this.callbacks.onSelectionChange?.(Array.from(this.selectedIds));
      this.callbacks.onElementSelected?.(this.getSelectedId());
    }
  }

  public setPeers(peers: Map<number, UserPresence>): void {
    this.remotePeers = peers;
    this.lastPeersVersion++;
    this.renderDirty = true;
  }

  public setLocalUser(name: string, color: string): void {
    this.localUser.name = name;
    this.localUser.color = color;
  }

  public setCullingEnabled(enabled: boolean): void {
    this.cullingEnabled = enabled;
  }

  public isCullingEnabled(): boolean {
    return this.cullingEnabled;
  }

  public toggleSnapToGrid(): boolean {
    this.snapToGridEnabled = !this.snapToGridEnabled;
    return this.snapToGridEnabled;
  }

  public isSnapToGridEnabled(): boolean {
    return this.snapToGridEnabled;
  }

  public toggleMinimap(): boolean {
    this.showMinimap = !this.showMinimap;
    return this.showMinimap;
  }

  // Multi-Selection APIs
  public getSelectedId(): string | null {
    if (this.selectedIds.size === 0) return null;
    return Array.from(this.selectedIds)[0];
  }

  public getSelectedIds(): string[] {
    return Array.from(this.selectedIds);
  }

  public setSelectedId(id: string | null): void {
    if (!id) {
      this.selectedIds.clear();
    } else {
      this.selectedIds.clear();
      this.selectedIds.add(id);
    }
    this.callbacks.onElementSelected?.(id);
    this.callbacks.onSelectionChange?.(Array.from(this.selectedIds));
  }

  public setSelectedIds(ids: string[]): void {
    this.selectedIds = new Set(ids);
    this.callbacks.onElementSelected?.(ids.length > 0 ? ids[0] : null);
    this.callbacks.onSelectionChange?.(ids);
  }

  public selectAll(): void {
    const all = Array.from(this.elements.values())
      .filter((e) => !e.deleted && e.type !== 'connector')
      .map((e) => e.id);
    this.setSelectedIds(all);
  }

  public deselectAll(): void {
    this.setSelectedIds([]);
  }

  public setCamera(x: number, y: number, zoom: number): void {
    this.camera.x = x;
    this.camera.y = y;
    this.camera.zoom = Math.max(0.15, Math.min(4.0, zoom));
    this.gpuStage?.syncCamera(this.camera);
    this.cameraListeners.forEach((cb) => cb());
  }

  public getCamera(): { x: number; y: number; zoom: number } {
    return { ...this.camera };
  }

  public worldToScreen(wx: number, wy: number): { x: number; y: number } {
    const dpr = window.devicePixelRatio || 1;
    const w = this.canvas.width / dpr;
    const h = this.canvas.height / dpr;
    return {
      x: (wx - this.camera.x) * this.camera.zoom + w / 2,
      y: (wy - this.camera.y) * this.camera.zoom + h / 2
    };
  }

  public screenToWorld(sx: number, sy: number): { x: number; y: number } {
    const dpr = window.devicePixelRatio || 1;
    const w = this.canvas.width / dpr;
    const h = this.canvas.height / dpr;
    return {
      x: (sx - w / 2) / this.camera.zoom + this.camera.x,
      y: (sy - h / 2) / this.camera.zoom + this.camera.y
    };
  }

  public fitToContent(targetIds?: string[]): void {
    let active = Array.from(this.elements.values()).filter((e) => !e.deleted && e.type !== 'connector');
    if (targetIds && targetIds.length > 0) {
      const targetSet = new Set(targetIds);
      active = active.filter((e) => targetSet.has(e.id));
    }
    if (active.length === 0) {
      this.setCamera(0, 0, 1.0);
      return;
    }

    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const el of active) {
      minX = Math.min(minX, el.x);
      minY = Math.min(minY, el.y);
      maxX = Math.max(maxX, el.x + el.width);
      maxY = Math.max(maxY, el.y + el.height);
    }

    const padding = 120;
    const boundsW = maxX - minX + padding * 2;
    const boundsH = maxY - minY + padding * 2;
    const dpr = window.devicePixelRatio || 1;
    const viewW = this.canvas.width / dpr;
    const viewH = this.canvas.height / dpr;

    const fitZoom = Math.max(0.15, Math.min(1.8, Math.min(viewW / boundsW, viewH / boundsH)));
    const centerX = (minX + maxX) / 2;
    const centerY = (minY + maxY) / 2;

    this.setCamera(centerX, centerY, fitZoom);
  }

  public async exportToPNG(): Promise<string> {
    const out = document.createElement('canvas');
    out.width = this.canvas.width;
    out.height = this.canvas.height;
    const octx = out.getContext('2d');
    if (!octx) return this.canvas.toDataURL('image/png');
    octx.fillStyle = getTheme() === 'dark' ? '#111214' : '#FAFAFA';
    octx.fillRect(0, 0, out.width, out.height);
    if (this.gpuCanvas && this.gpuStage?.isReady()) {
      this.gpuStage.render();
      octx.drawImage(this.gpuCanvas, 0, 0, out.width, out.height);
    }
    octx.drawImage(this.canvas, 0, 0);
    return out.toDataURL('image/png');
  }

  public onCameraChange(cb: () => void): () => void {
    this.cameraListeners.add(cb);
    return () => this.cameraListeners.delete(cb);
  }

  public onRequestEdit(cb: (id: string) => void): () => void {
    this.callbacks.onRequestEdit = cb;
    return () => {
      this.callbacks.onRequestEdit = undefined;
    };
  }

  private startRenderLoop(): void {
    const render = () => {
      this.frameCount++;
      // Dual-mode frame stagger: secondary engine draws on odd frames only,
      // primary on every frame. This prevents two full draws per single rAF.
      if (this.frameOffset !== 0 && (this.frameCount & 1) !== this.frameOffset) {
        this.animationFrameId = requestAnimationFrame(render);
        return;
      }

      this.pulsePhase += 0.08;

      // Dirty-flag fast path: check if camera, peers, selection, or elements changed.
      const cam = this.camera;
      const selHash = this.selectedIds.size + '|' + (this.selectedIds.size < 20 ? Array.from(this.selectedIds).join(',') : this.selectedIds.size);
      const cameraMoved =
        cam.x !== this.lastCameraState.x ||
        cam.y !== this.lastCameraState.y ||
        cam.zoom !== this.lastCameraState.zoom;

      if (cameraMoved) {
        this.renderDirty = true;
        this.lastCameraState = { x: cam.x, y: cam.y, zoom: cam.zoom };
      }
      if (selHash !== this.lastSelectionHash) {
        this.renderDirty = true;
        this.lastSelectionHash = selHash;
      }
      if (this.isMarqueeActive || this.interactingNow) {
        this.renderDirty = true;
      }

      if (this.renderDirty) {
        this.renderDirty = false;
        this.draw();
      }
      this.animationFrameId = requestAnimationFrame(render);
    };
    this.animationFrameId = requestAnimationFrame(render);
  }

  private draw(): void {
    const drawStart = performance.now();
    const dpr = window.devicePixelRatio || 1;
    const w = this.canvas.width / dpr;
    const h = this.canvas.height / dpr;
    const gpuReady = Boolean(this.gpuStage?.isReady());

    this.ctx.save();
    this.ctx.scale(dpr, dpr);

    // Clear transparent Canvas 2D overlay so #gpu-stage shows through
    this.ctx.clearRect(0, 0, w, h);

    // Visible bounds for Frustum Culling
    const margin = 160;
    const viewLeft = this.camera.x - w / 2 / this.camera.zoom - margin;
    const viewRight = this.camera.x + w / 2 / this.camera.zoom + margin;
    const viewTop = this.camera.y - h / 2 / this.camera.zoom - margin;
    const viewBottom = this.camera.y + h / 2 / this.camera.zoom + margin;

    let visibleCount = 0;
    let culledCount;

    if (this.elementsDirty) {
      this.cachedConnectors = [];
      this.cachedFrames = [];
      this.cachedShapes = [];
      const sortedElements = Array.from(this.elements.values())
        .filter((e) => !e.deleted && !e.hidden)
        .sort((a, b) => a.zIndex - b.zIndex);

      for (const el of sortedElements) {
        if (el.type === 'connector') this.cachedConnectors.push(el);
        else if (el.type === 'frame') this.cachedFrames.push(el);
        else this.cachedShapes.push(el);
      }
      this.elementsDirty = false;
    }

    let visibleFrames = 0;
    let visibleConnectors = 0;
    const nowMs = Date.now();

    if (gpuReady && this.gpuStage) {
      // GPU Primary Path: #gpu-stage renders dot grid, frames, connectors, sticky notes, shapes, and images.
      // #overlay-stage renders ONLY transient overlays (conflict badges, flash highlights, gizmos, guides, cursors, minimap).
      this.gpuStage.syncCamera(this.camera);

      if (this.cullingEnabled) {
        this.visibleElementIds.clear();
        const visibleGridItems = this.spatialGrid.query({
          minX: viewLeft,
          minY: viewTop,
          maxX: viewRight,
          maxY: viewBottom
        });

        for (let i = 0; i < visibleGridItems.length; i++) {
          const el = visibleGridItems[i];
          if (el.deleted || el.hidden) continue;
          this.visibleElementIds.add(el.id);
          if (el.type === 'frame') {
            visibleFrames++;
          } else {
            visibleCount++;
            if (el.flashUntil && el.flashUntil > nowMs) {
              this.drawFlashHighlight(el);
            }
            if (el.conflict) {
              const s = this.worldToScreen(el.x, el.y);
              this.drawConflictBadge(el, s.x, s.y, el.width * this.camera.zoom);
            }
          }
        }

        for (let i = 0; i < this.cachedConnectors.length; i++) {
          const conn = this.cachedConnectors[i];
          if (this.isConnectorVisible(conn, viewLeft, viewTop, viewRight, viewBottom)) {
            visibleConnectors++;
            this.visibleElementIds.add(conn.id);
          }
        }

        culledCount = Math.max(0, this.cachedShapes.length - visibleCount);
        this.gpuStage.syncElements(this.elements, this.dirtyElementIds, this.visibleElementIds);
      } else {
        visibleFrames = this.cachedFrames.length;
        visibleConnectors = this.cachedConnectors.length;
        visibleCount = this.cachedShapes.length;
        culledCount = 0;

        for (let i = 0; i < this.cachedShapes.length; i++) {
          const el = this.cachedShapes[i];
          if (el.flashUntil && el.flashUntil > nowMs) {
            this.drawFlashHighlight(el);
          }
          if (el.conflict) {
            const s = this.worldToScreen(el.x, el.y);
            this.drawConflictBadge(el, s.x, s.y, el.width * this.camera.zoom);
          }
        }

        this.gpuStage.syncElements(this.elements, this.dirtyElementIds, null);
      }

      this.dirtyElementIds.clear();
      this.gpuStage.render();
    } else {
      // Canvas 2D Fallback Path (when WebGL context is unavailable or initializing)
      this.drawDotGrid(w, h);

      // 1. Draw Presentation Frames (viewport culled)
      for (const frame of this.cachedFrames) {
        if (
          this.cullingEnabled &&
          (frame.x + frame.width < viewLeft ||
            frame.x > viewRight ||
            frame.y + frame.height < viewTop ||
            frame.y > viewBottom)
        ) {
          continue;
        }
        visibleFrames++;
        this.drawFrame(frame);
      }

      // 2. Draw Connectors (viewport culled by endpoint bounding box)
      for (const conn of this.cachedConnectors) {
        if (this.drawConnector(conn, viewLeft, viewTop, viewRight, viewBottom)) {
          visibleConnectors++;
        }
      }

      // 3. Render Nodes with Viewport Frustum Culling (Spatial Grid Accelerated)
      const visibleShapes = this.cullingEnabled
        ? this.spatialGrid.query({ minX: viewLeft, minY: viewTop, maxX: viewRight, maxY: viewBottom })
        : this.cachedShapes;

      visibleCount = visibleShapes.length;
      culledCount = Math.max(0, this.cachedShapes.length - visibleCount);

      if (visibleShapes.length > 1) {
        visibleShapes.sort((a, b) => a.zIndex - b.zIndex);
      }
      // Deep zoom-out LOD: at zoom < 0.35 elements are tiny — skip text/badges/rotation/shadow
      // and just paint a colored rectangle. This cuts draw time by ~70% at 15% zoom.
      const isDeepLOD = this.camera.zoom < 0.35;
      for (const el of visibleShapes) {
        if (isDeepLOD) {
          const s = this.worldToScreen(el.x, el.y);
          const sw = Math.max(2, el.width * this.camera.zoom);
          const sh = Math.max(2, el.height * this.camera.zoom);
          this.ctx.fillStyle = el.color;
          this.ctx.fillRect(s.x, s.y, sw, sh);
        } else {
          this.drawElement(el, nowMs);
        }
      }
    }

    // 4. Draw Transform Bounding Box & Handles for Selected Elements
    this.drawSelectionGizmo();

    // 5. Draw Marquee Selection Rectangle
    if (this.isMarqueeActive) {
      this.drawMarqueeBox();
    }

    // 6. Draw Smart Alignment Guidelines
    this.drawSmartGuides();

    // 7. Live Multiplayer Cursors (Viewport culled + LOD batched for 1,000+ active workers)
    this.drawCursors(viewLeft, viewTop, viewRight, viewBottom, w);

    // 8. Minimap Radar (Offscreen cached)
    if (this.showMinimap) {
      this.drawMinimap(w, h, this.cachedShapes);
    }

    this.ctx.restore();
    this.lastDrawTimeMs = performance.now() - drawStart;
    this.callbacks.onFrameTick?.(this.lastDrawTimeMs);

    // 9. Telemetry Stats (emitted when counts or peer count change)
    const curTotal = this.cachedShapes.length + this.cachedConnectors.length + this.cachedFrames.length;
    const curVis = visibleCount + visibleConnectors + visibleFrames;
    const peerCount = this.remotePeers.size;
    if (
      this.lastStats.total !== curTotal ||
      this.lastStats.visible !== curVis ||
      this.lastStats.culled !== culledCount ||
      this.lastStats.peers !== peerCount
    ) {
      this.lastStats = { total: curTotal, visible: curVis, culled: culledCount, peers: peerCount };
      this.callbacks.onStatsUpdate?.({
        ...this.lastStats,
        drawTimeMs: this.lastDrawTimeMs
      });
    }
  }

  private isConnectorVisible(
    conn: CanvasElement,
    viewLeft: number,
    viewTop: number,
    viewRight: number,
    viewBottom: number
  ): boolean {
    if (!conn.fromId || !conn.toId) return false;
    const fromEl = this.elements.get(conn.fromId);
    const toEl = this.elements.get(conn.toId);
    if (!fromEl || !toEl || fromEl.deleted || toEl.deleted || fromEl.hidden || toEl.hidden) {
      return false;
    }
    const minX = Math.min(fromEl.x, toEl.x) - 80;
    const maxX = Math.max(fromEl.x + fromEl.width, toEl.x + toEl.width) + 80;
    const minY = Math.min(fromEl.y, toEl.y) - 80;
    const maxY = Math.max(fromEl.y + fromEl.height, toEl.y + toEl.height) + 80;
    return maxX >= viewLeft && minX <= viewRight && maxY >= viewTop && minY <= viewBottom;
  }

  private drawFlashHighlight(el: CanvasElement): void {
    const s = this.worldToScreen(el.x, el.y);
    const sw = el.width * this.camera.zoom;
    const sh = el.height * this.camera.zoom;
    this.ctx.save();
    if (el.rotation) {
      const cx = s.x + sw / 2;
      const cy = s.y + sh / 2;
      this.ctx.translate(cx, cy);
      this.ctx.rotate((el.rotation * Math.PI) / 180);
      this.ctx.translate(-cx, -cy);
    }
    this.ctx.strokeStyle = '#10b981';
    this.ctx.lineWidth = 2.5;
    this.ctx.shadowColor = '#10b981';
    this.ctx.shadowBlur = 16;
    if (el.type === 'circle') {
      const r = sw / 2;
      this.ctx.beginPath();
      this.ctx.arc(s.x + r, s.y + r, r, 0, Math.PI * 2);
      this.ctx.stroke();
    } else {
      const radius = sw < 30 ? 3 : 8;
      this.ctx.beginPath();
      this.ctx.roundRect(s.x, s.y, sw, sh, radius);
      this.ctx.stroke();
    }
    this.ctx.restore();
  }

  private drawDotGrid(width: number, height: number): void {
    const zoom = this.camera.zoom;
    const step = 32 * zoom;
    if (step < 8) return;

    const quantStep = Math.round(step * 4) / 4;
    if (!this.dotPatternCanvas || this.dotPatternStep !== quantStep) {
      this.dotPatternStep = quantStep;
      const tileSize = Math.max(8, Math.round(quantStep));
      if (!this.dotPatternCanvas) {
        this.dotPatternCanvas = document.createElement('canvas');
      }
      this.dotPatternCanvas.width = tileSize;
      this.dotPatternCanvas.height = tileSize;
      const pctx = this.dotPatternCanvas.getContext('2d');
      if (pctx) {
        pctx.clearRect(0, 0, tileSize, tileSize);
        pctx.fillStyle = getTheme() === 'dark' ? 'rgba(232, 231, 239, 0.11)' : 'rgba(20, 19, 26, 0.12)';
        const r = Math.max(1, 1.15 * zoom);
        pctx.beginPath();
        pctx.arc(r + 1, r + 1, r, 0, Math.PI * 2);
        pctx.fill();
        this.dotPattern = this.ctx.createPattern(this.dotPatternCanvas, 'repeat');
      }
    }

    if (this.dotPattern) {
      const start = this.worldToScreen(0, 0);
      const tileSize = this.dotPatternCanvas.width;
      const offsetX = ((start.x % tileSize) + tileSize) % tileSize;
      const offsetY = ((start.y % tileSize) + tileSize) % tileSize;

      this.ctx.save();
      this.ctx.translate(offsetX, offsetY);
      this.ctx.fillStyle = this.dotPattern;
      this.ctx.fillRect(-offsetX, -offsetY, width + tileSize, height + tileSize);
      this.ctx.restore();
    }
  }

  private drawFrame(el: CanvasElement): void {
    const s = this.worldToScreen(el.x, el.y);
    const sw = el.width * this.camera.zoom;
    const sh = el.height * this.camera.zoom;
    const isSelected = this.selectedIds.has(el.id);

    this.ctx.save();
    this.ctx.fillStyle = 'rgba(30, 41, 59, 0.25)';
    this.ctx.fillRect(s.x, s.y, sw, sh);

    this.ctx.strokeStyle = isSelected ? '#3b82f6' : 'rgba(148, 163, 184, 0.4)';
    this.ctx.lineWidth = isSelected ? 2 : 1.5;
    this.ctx.setLineDash([8, 6]);
    this.ctx.strokeRect(s.x, s.y, sw, sh);
    this.ctx.setLineDash([]);

    // Frame Header Tag
    const tagH = Math.max(18, 22 * this.camera.zoom);
    const tagTitle = el.text || 'Presentation Frame';
    this.ctx.font = `600 ${Math.max(10, 11 * this.camera.zoom)}px system-ui, sans-serif`;
    const tagW = this.ctx.measureText(tagTitle).width + 16;

    this.ctx.fillStyle = isSelected ? '#3b82f6' : '#334155';
    this.ctx.beginPath();
    this.ctx.roundRect(s.x, s.y - tagH, tagW, tagH, [4, 4, 0, 0]);
    this.ctx.fill();

    this.ctx.fillStyle = '#ffffff';
    this.ctx.textBaseline = 'middle';
    this.ctx.fillText(tagTitle, s.x + 8, s.y - tagH / 2);

    this.ctx.restore();
  }

  private drawElement(el: CanvasElement, nowMs: number = Date.now()): void {
    const s = this.worldToScreen(el.x, el.y);
    const sw = el.width * this.camera.zoom;
    const sh = el.height * this.camera.zoom;
    const isSelected = this.selectedIds.has(el.id);
    const isFlashed = Boolean(el.flashUntil && el.flashUntil > nowMs);
    const opacity = el.opacity !== undefined ? el.opacity : 1.0;

    this.ctx.save();
    if (opacity < 1.0) this.ctx.globalAlpha = opacity;

    // Apply rotation around element center if configured
    if (el.rotation) {
      const cx = s.x + sw / 2;
      const cy = s.y + sh / 2;
      this.ctx.translate(cx, cy);
      this.ctx.rotate((el.rotation * Math.PI) / 180);
      this.ctx.translate(-cx, -cy);
    }

    // Apply expensive shadowBlur only to selected/flashed items; normal items get fast crisp drop-shadow
    if (isFlashed || isSelected) {
      this.ctx.shadowColor = isFlashed ? '#10b981' : 'rgba(59, 130, 246, 0.45)';
      this.ctx.shadowBlur = isFlashed ? 18 : 12;
      this.ctx.shadowOffsetY = 4;
    }

    // Border configuration
    const strokeWidth = el.borderWidth ? el.borderWidth * this.camera.zoom : isSelected ? 2.5 : 1;
    const strokeColor = isFlashed ? '#10b981' : isSelected ? '#3b82f6' : el.borderColor || 'rgba(0,0,0,0.22)';
    if (el.borderStyle === 'dashed') {
      this.ctx.setLineDash([6, 4]);
    }

    if (el.type === 'circle') {
      const radius = sw / 2;
      this.ctx.beginPath();
      this.ctx.arc(s.x + radius, s.y + radius, radius, 0, Math.PI * 2);
      this.ctx.fillStyle = el.color;
      this.ctx.fill();
      this.ctx.lineWidth = strokeWidth;
      this.ctx.strokeStyle = strokeColor;
      this.ctx.stroke();

      if (sw >= 24) {
        this.drawElementText(el.text, s.x + 8, s.y + radius - 10, sw - 16, sh, el);
      }
    } else if (el.type === 'image' && el.imageUrl) {
      const safeUrl = sanitizeImageUrl(el.imageUrl, {
        allowBlob: true,
        baseOrigin: typeof window !== 'undefined' ? window.location.origin : 'http://localhost'
      });
      let img = safeUrl ? this.imageCache.get(safeUrl) : undefined;
      if (safeUrl && !img) {
        img = new Image();
        img.src = safeUrl;
        this.imageCache.set(safeUrl, img);
      }
      this.ctx.beginPath();
      this.ctx.roundRect(s.x, s.y, sw, sh, 6);
      this.ctx.clip();
      if (img && img.complete && img.naturalWidth > 0) {
        this.ctx.drawImage(img, s.x, s.y, sw, sh);
      } else {
        this.ctx.fillStyle = '#1e293b';
        this.ctx.fillRect(s.x, s.y, sw, sh);
        this.ctx.fillStyle = '#94a3b8';
        this.ctx.font = '12px system-ui, sans-serif';
        this.ctx.fillText(safeUrl ? 'Loading image...' : 'Image unavailable', s.x + 12, s.y + 24);
      }
      this.ctx.lineWidth = strokeWidth;
      this.ctx.strokeStyle = strokeColor;
      this.ctx.stroke();
    } else if (el.type === 'text') {
      this.ctx.fillStyle = 'rgba(255, 255, 255, 0.03)';
      this.ctx.fillRect(s.x, s.y, sw, sh);
      if (sw >= 18) {
        this.drawElementText(el.text, s.x + 4, s.y + 4, sw - 8, sh - 8, el);
      }
    } else {
      const radius = sw < 30 ? 3 : 8;
      if (!isSelected && !isFlashed && sw >= 24) {
        // Fast 2px shadow offset without software Gaussian blur
        this.ctx.fillStyle = 'rgba(0, 0, 0, 0.25)';
        this.ctx.fillRect(s.x + 2, s.y + 3, sw, sh);
      }
      if (sw < 35 && !isSelected && !isFlashed) {
        // Fast solid rect at medium-small zoom-out without roundRect path overhead
        this.ctx.fillStyle = el.color;
        this.ctx.fillRect(s.x, s.y, sw, sh);
      } else {
        this.ctx.beginPath();
        this.ctx.roundRect(s.x, s.y, sw, sh, radius);
        this.ctx.fillStyle = el.color;
        this.ctx.fill();

        this.ctx.lineWidth = strokeWidth;
        this.ctx.strokeStyle = strokeColor;
        this.ctx.stroke();
      }

      if (sw >= 28 && sh >= 18) {
        const textPadding = Math.max(6, 14 * this.camera.zoom);
        this.drawElementText(el.text, s.x + textPadding, s.y + textPadding, sw - textPadding * 2, sh - textPadding * 2, el);
      }
    }

    if (el.borderStyle === 'dashed') {
      this.ctx.setLineDash([]);
    }

    // Badges: only draw when zoom/size makes them legible
    if (sw >= 40) {
      this.drawElementBadges(el, s.x, s.y, sw, sh);
    }

    if (el.conflict) {
      this.drawConflictBadge(el, s.x, s.y, sw);
    }

    this.ctx.restore();
  }

  private drawElementBadges(el: CanvasElement, sx: number, sy: number, sw: number, sh: number): void {
    const zoom = this.camera.zoom;

    if (el.locked) {
      this.ctx.fillStyle = 'rgba(15, 23, 42, 0.7)';
      this.ctx.beginPath();
      this.ctx.roundRect(sx + sw - 24, sy + 6, 18, 18, 4);
      this.ctx.fill();
      this.ctx.fillStyle = '#f8fafc';
      this.ctx.font = '11px system-ui';
      this.ctx.fillText('🔒', sx + sw - 22, sy + 18);
    }

    if (el.task) {
      const taskH = Math.max(16, 18 * zoom);
      const statusColors: Record<string, string> = {
        backlog: '#64748b',
        todo: '#3b82f6',
        in_progress: '#f59e0b',
        review: '#8b5cf6',
        completed: '#10b981'
      };
      const bg = statusColors[el.task.status] || '#3b82f6';
      const label = `${el.task.status.toUpperCase()} • ${el.task.priority}`;

      this.ctx.font = `bold ${Math.max(8, 9 * zoom)}px system-ui`;
      const pillW = this.ctx.measureText(label).width + 12;

      this.ctx.fillStyle = bg;
      this.ctx.beginPath();
      this.ctx.roundRect(sx + 6, sy + 6, pillW, taskH, 4);
      this.ctx.fill();

      this.ctx.fillStyle = '#ffffff';
      this.ctx.textBaseline = 'middle';
      this.ctx.fillText(label, sx + 12, sy + 6 + taskH / 2);
    }

    if (el.comments && el.comments.length > 0) {
      const count = el.comments.length;
      this.ctx.fillStyle = '#2563eb';
      this.ctx.beginPath();
      this.ctx.roundRect(sx + sw - 26, sy - 10, 22, 16, 8);
      this.ctx.fill();
      this.ctx.fillStyle = '#ffffff';
      this.ctx.font = 'bold 9px system-ui';
      this.ctx.textBaseline = 'middle';
      this.ctx.fillText(`💬${count}`, sx + sw - 24, sy - 2);
    }

    if (el.reactions && Object.keys(el.reactions).length > 0) {
      let offsetRx = sx + 6;
      const rY = sy + sh - Math.max(18, 20 * zoom);
      Object.entries(el.reactions).forEach(([emoji, users]) => {
        if (users.length === 0) return;
        const text = `${emoji} ${users.length}`;
        this.ctx.font = '10px system-ui';
        const rw = this.ctx.measureText(text).width + 8;
        this.ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
        this.ctx.beginPath();
        this.ctx.roundRect(offsetRx, rY, rw, 16, 8);
        this.ctx.fill();
        this.ctx.fillStyle = '#0f172a';
        this.ctx.fillText(text, offsetRx + 4, rY + 12);
        offsetRx += rw + 4;
      });
    }
  }

  private drawConflictBadge(el: CanvasElement, sx: number, sy: number, sw: number): void {
    if (!el.conflict) return;

    const zoom = this.camera.zoom;
    const badgeH = Math.max(22, 26 * zoom);
    const badgeW = Math.max(210, sw);
    const badgeY = sy - badgeH - 6;

    this.ctx.save();
    this.ctx.fillStyle = '#dc2626';
    this.ctx.beginPath();
    this.ctx.roundRect(sx, badgeY, badgeW, badgeH, 6);
    this.ctx.fill();

    this.ctx.fillStyle = '#ffffff';
    this.ctx.font = `bold ${Math.max(9, 11 * zoom)}px system-ui, sans-serif`;
    this.ctx.textBaseline = 'middle';
    const msg = `Conflict: ${el.conflict.field} (${el.conflict.winning})`;
    this.ctx.fillText(msg, sx + 8, badgeY + badgeH / 2);

    const btnW = Math.max(76, 82 * zoom);
    const btnH = badgeH - 6;
    const btnX = sx + badgeW - btnW - 4;
    const btnY = badgeY + 3;

    this.ctx.fillStyle = 'rgba(255, 255, 255, 0.28)';
    this.ctx.beginPath();
    this.ctx.roundRect(btnX, btnY, btnW, btnH, 4);
    this.ctx.fill();

    this.ctx.fillStyle = '#ffffff';
    this.ctx.font = `600 ${Math.max(8, 10 * zoom)}px system-ui, sans-serif`;
    this.ctx.fillText(`Keep: ${el.conflict.losing}`, btnX + 6, btnY + btnH / 2);
    this.ctx.restore();
  }

  private drawElementText(
    text: string,
    x: number,
    y: number,
    maxWidth: number,
    maxHeight: number,
    el?: CanvasElement
  ): void {
    if (!text || maxWidth <= 10 || maxHeight <= 10) return;
    const baseSize = el?.fontSize || 14;
    const fontSize = Math.max(8, Math.min(28, Math.round(baseSize * this.camera.zoom * 2) / 2));
    if (fontSize < 8) return;

    const fontFamily = el?.fontFamily || 'system-ui, -apple-system, sans-serif';
    this.ctx.font = `600 ${fontSize}px ${fontFamily}`;
    this.ctx.fillStyle = '#0f172a';
    this.ctx.textBaseline = 'top';

    const lineHeight = fontSize * 1.35;
    const cacheKey = `${el?.id || ''}|${text}|${Math.round(maxWidth)}|${Math.round(maxHeight)}|${fontSize}`;
    let layout = this.textLayoutCache.get(cacheKey);

    if (!layout) {
      if (this.textLayoutCache.size > 4000) {
        this.textLayoutCache.clear();
      }
      const words = text.split(/\s+/);
      const lines: string[] = [];
      let line = '';
      let currentY = 0;
      let truncated = false;

      for (let n = 0; n < words.length; n++) {
        const testLine = line + words[n] + ' ';
        if (this.ctx.measureText(testLine).width > maxWidth && n > 0) {
          lines.push(line);
          line = words[n] + ' ';
          currentY += lineHeight;
          if (currentY + lineHeight > maxHeight) {
            truncated = true;
            break;
          }
        } else {
          line = testLine;
        }
      }
      if (!truncated) {
        lines.push(line);
      } else {
        lines.push('...');
      }
      layout = { lines, truncated };
      this.textLayoutCache.set(cacheKey, layout);
    }

    let drawY = y;
    for (let i = 0; i < layout.lines.length; i++) {
      this.ctx.fillText(layout.lines[i], x, drawY);
      drawY += lineHeight;
    }
  }

  // Advanced Connectors: Straight, Elbow (Orthogonal), Curved (Bézier) with Viewport Culling
  private drawConnector(
    conn: CanvasElement,
    viewLeft: number,
    viewTop: number,
    viewRight: number,
    viewBottom: number
  ): boolean {
    if (!conn.fromId || !conn.toId) return false;
    const fromEl = this.elements.get(conn.fromId);
    const toEl = this.elements.get(conn.toId);
    if (!fromEl || !toEl || fromEl.deleted || toEl.deleted) return false;

    // Smart anchor points based on relative positions
    const fromCx = fromEl.x + fromEl.width / 2;
    const fromCy = fromEl.y + fromEl.height / 2;
    const toCx = toEl.x + toEl.width / 2;
    const toCy = toEl.y + toEl.height / 2;

    let fromAnchor = { x: fromEl.x + fromEl.width, y: fromCy };
    let toAnchor = { x: toEl.x, y: toCy };

    if (Math.abs(toCx - fromCx) < Math.abs(toCy - fromCy) * 0.65) {
      // Vertically stacked
      if (toCy >= fromCy) {
        fromAnchor = { x: fromCx, y: fromEl.y + fromEl.height };
        toAnchor = { x: toCx, y: toEl.y };
      } else {
        fromAnchor = { x: fromCx, y: fromEl.y };
        toAnchor = { x: toCx, y: toEl.y + toEl.height };
      }
    } else if (toCx < fromCx) {
      fromAnchor = { x: fromEl.x, y: fromCy };
      toAnchor = { x: toEl.x + toEl.width, y: toCy };
    }

    // Frustum cull connector
    if (this.cullingEnabled) {
      const minX = Math.min(fromAnchor.x, toAnchor.x);
      const maxX = Math.max(fromAnchor.x, toAnchor.x);
      const minY = Math.min(fromAnchor.y, toAnchor.y);
      const maxY = Math.max(fromAnchor.y, toAnchor.y);
      if (maxX < viewLeft || minX > viewRight || maxY < viewTop || minY > viewBottom) {
        return false;
      }
    }

    const start = this.worldToScreen(fromAnchor.x, fromAnchor.y);
    const end = this.worldToScreen(toAnchor.x, toAnchor.y);

    this.ctx.save();
    this.ctx.strokeStyle = conn.color || '#60a5fa';
    this.ctx.lineWidth = Math.max(2, 2.5 * this.camera.zoom);

    if (conn.connectorStyle === 'dashed') {
      this.ctx.setLineDash([8, 6]);
    } else if (conn.connectorStyle === 'dotted') {
      this.ctx.setLineDash([3, 4]);
    }

    const type = conn.connectorType || 'straight';

    this.ctx.beginPath();
    this.ctx.moveTo(start.x, start.y);

    let midX = (start.x + end.x) / 2;
    let midY = (start.y + end.y) / 2;
    let angle = Math.atan2(end.y - start.y, end.x - start.x);

    if (type === 'elbow') {
      this.ctx.lineTo(midX, start.y);
      this.ctx.lineTo(midX, end.y);
      this.ctx.lineTo(end.x, end.y);
      angle = Math.atan2(0, end.x - midX || 1);
    } else if (type === 'curved') {
      const dx = Math.max(40 * this.camera.zoom, Math.abs(end.x - start.x) * 0.5);
      const dir = end.x >= start.x ? 1 : -1;
      const cp1 = { x: start.x + dx * dir, y: start.y };
      const cp2 = { x: end.x - dx * dir, y: end.y };
      this.ctx.bezierCurveTo(cp1.x, cp1.y, cp2.x, cp2.y, end.x, end.y);
      midX = (start.x + cp1.x + cp2.x + end.x) / 4;
      midY = (start.y + cp1.y + cp2.y + end.y) / 4;
      angle = Math.atan2(end.y - cp2.y, end.x - cp2.x);
    } else {
      this.ctx.lineTo(end.x, end.y);
    }
    this.ctx.stroke();
    this.ctx.setLineDash([]);

    // Draw End Arrowhead
    const arrowLen = Math.max(8, 12 * this.camera.zoom);
    this.ctx.fillStyle = conn.color || '#60a5fa';
    this.ctx.beginPath();
    this.ctx.moveTo(end.x, end.y);
    this.ctx.lineTo(
      end.x - arrowLen * Math.cos(angle - Math.PI / 6),
      end.y - arrowLen * Math.sin(angle - Math.PI / 6)
    );
    this.ctx.lineTo(
      end.x - arrowLen * Math.cos(angle + Math.PI / 6),
      end.y - arrowLen * Math.sin(angle + Math.PI / 6)
    );
    this.ctx.closePath();
    this.ctx.fill();

    // Connector Text Label along midpoint
    if (conn.connectorLabel) {
      this.ctx.font = '600 11px system-ui, sans-serif';
      const labelW = this.ctx.measureText(conn.connectorLabel).width + 12;
      this.ctx.fillStyle = '#1e293b';
      this.ctx.beginPath();
      this.ctx.roundRect(midX - labelW / 2, midY - 10, labelW, 20, 4);
      this.ctx.fill();
      this.ctx.strokeStyle = '#475569';
      this.ctx.stroke();

      this.ctx.fillStyle = '#f8fafc';
      this.ctx.textBaseline = 'middle';
      this.ctx.textAlign = 'center';
      this.ctx.fillText(conn.connectorLabel, midX, midY);
      this.ctx.textAlign = 'start';
    }

    this.ctx.restore();
    return true;
  }

  // Draw Selection Bounding Box & 8 Resize Handles + Rotation Gizmo
  private drawSelectionGizmo(): void {
    if (this.selectedIds.size === 0) return;

    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const id of this.selectedIds) {
      const el = this.elements.get(id);
      if (!el || el.deleted) continue;
      if (el.type === 'connector') {
        const anchors = this.getConnectorAnchors(el);
        if (anchors) {
          const s = this.worldToScreen(anchors.fromX, anchors.fromY);
          const e = this.worldToScreen(anchors.toX, anchors.toY);
          const midX = (s.x + e.x) * 0.5;
          const type = el.connectorType || 'straight';

          this.ctx.save();
          this.ctx.strokeStyle = '#FF4D00';
          this.ctx.lineWidth = Math.max(4, 3.5 * this.camera.zoom);
          this.ctx.globalAlpha = 0.72;
          this.ctx.beginPath();
          this.ctx.moveTo(s.x, s.y);
          if (type === 'elbow') {
            this.ctx.lineTo(midX, s.y);
            this.ctx.lineTo(midX, e.y);
            this.ctx.lineTo(e.x, e.y);
          } else if (type === 'curved') {
            const dx = Math.max(40 * this.camera.zoom, Math.abs(e.x - s.x) * 0.5);
            const dir = e.x >= s.x ? 1 : -1;
            this.ctx.bezierCurveTo(s.x + dx * dir, s.y, e.x - dx * dir, e.y, e.x, e.y);
          } else {
            this.ctx.lineTo(e.x, e.y);
          }
          this.ctx.stroke();

          this.ctx.globalAlpha = 1;
          this.ctx.fillStyle = '#FFFFFF';
          this.ctx.strokeStyle = '#FF4D00';
          this.ctx.lineWidth = 2;
          for (const pt of [s, e]) {
            this.ctx.beginPath();
            this.ctx.arc(pt.x, pt.y, 4.5, 0, Math.PI * 2);
            this.ctx.fill();
            this.ctx.stroke();
          }
          this.ctx.restore();
        }
      } else {
        minX = Math.min(minX, el.x);
        minY = Math.min(minY, el.y);
        maxX = Math.max(maxX, el.x + el.width);
        maxY = Math.max(maxY, el.y + el.height);
      }
    }
    if (!isFinite(minX)) return;

    const s = this.worldToScreen(minX, minY);
    const sw = (maxX - minX) * this.camera.zoom;
    const sh = (maxY - minY) * this.camera.zoom;

    this.ctx.save();
    this.ctx.strokeStyle = '#FF4D00';
    this.ctx.lineWidth = 1.75;
    this.ctx.strokeRect(s.x - 3, s.y - 3, sw + 6, sh + 6);

    const hSize = 8;
    const handles = [
      { type: 'nw', x: s.x - 3, y: s.y - 3 },
      { type: 'n', x: s.x + sw / 2, y: s.y - 3 },
      { type: 'ne', x: s.x + sw + 3, y: s.y - 3 },
      { type: 'e', x: s.x + sw + 3, y: s.y + sh / 2 },
      { type: 'se', x: s.x + sw + 3, y: s.y + sh + 3 },
      { type: 's', x: s.x + sw / 2, y: s.y + sh + 3 },
      { type: 'sw', x: s.x - 3, y: s.y + sh + 3 },
      { type: 'w', x: s.x - 3, y: s.y + sh / 2 }
    ];

    this.ctx.fillStyle = '#FFFFFF';
    this.ctx.strokeStyle = '#FF4D00';
    this.ctx.lineWidth = 1.75;
    handles.forEach((h) => {
      this.ctx.fillRect(h.x - hSize / 2, h.y - hSize / 2, hSize, hSize);
      this.ctx.strokeRect(h.x - hSize / 2, h.y - hSize / 2, hSize, hSize);
    });

    const rotDist = 24;
    const rotX = s.x + sw / 2;
    const rotY = s.y - 3 - rotDist;

    this.ctx.beginPath();
    this.ctx.moveTo(rotX, s.y - 3);
    this.ctx.lineTo(rotX, rotY);
    this.ctx.stroke();

    this.ctx.beginPath();
    this.ctx.arc(rotX, rotY, 5, 0, Math.PI * 2);
    this.ctx.fill();
    this.ctx.stroke();

    this.ctx.restore();
  }

  private drawMarqueeBox(): void {
    const s1 = this.worldToScreen(this.marqueeStart.x, this.marqueeStart.y);
    const s2 = this.worldToScreen(this.marqueeEnd.x, this.marqueeEnd.y);
    const x = Math.min(s1.x, s2.x);
    const y = Math.min(s1.y, s2.y);
    const w = Math.abs(s2.x - s1.x);
    const h = Math.abs(s2.y - s1.y);

    this.ctx.save();
    this.ctx.fillStyle = 'rgba(59, 130, 246, 0.12)';
    this.ctx.fillRect(x, y, w, h);
    this.ctx.strokeStyle = '#3b82f6';
    this.ctx.lineWidth = 1;
    this.ctx.setLineDash([4, 4]);
    this.ctx.strokeRect(x, y, w, h);
    this.ctx.restore();
  }

  private drawSmartGuides(): void {
    if (this.activeGuides.length === 0) return;
    this.ctx.save();
    this.ctx.strokeStyle = '#06b6d4';
    this.ctx.lineWidth = 1;
    this.ctx.setLineDash([4, 4]);

    for (const g of this.activeGuides) {
      if (g.type === 'x') {
        const s = this.worldToScreen(g.pos, g.start);
        const sEnd = this.worldToScreen(g.pos, g.end);
        this.ctx.beginPath();
        this.ctx.moveTo(s.x, s.y);
        this.ctx.lineTo(s.x, sEnd.y);
        this.ctx.stroke();
      } else {
        const s = this.worldToScreen(g.start, g.pos);
        const sEnd = this.worldToScreen(g.end, g.pos);
        this.ctx.beginPath();
        this.ctx.moveTo(s.x, s.y);
        this.ctx.lineTo(sEnd.x, s.y);
        this.ctx.stroke();
      }
    }
    this.ctx.restore();
  }

  private drawCursor(worldX: number, worldY: number, name: string, color: string): void {
    const s = this.worldToScreen(worldX, worldY);

    this.ctx.save();
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    this.ctx.moveTo(s.x, s.y);
    this.ctx.lineTo(s.x + 14, s.y + 14);
    this.ctx.lineTo(s.x + 4, s.y + 14);
    this.ctx.lineTo(s.x, s.y + 20);
    this.ctx.closePath();
    this.ctx.fill();
    this.ctx.strokeStyle = '#ffffff';
    this.ctx.lineWidth = 1.5;
    this.ctx.stroke();

    let textW = this.peerNameWidthCache.get(name);
    this.ctx.font = '600 11px system-ui, sans-serif';
    if (textW === undefined) {
      textW = this.ctx.measureText(name).width;
      if (this.peerNameWidthCache.size > 2000) this.peerNameWidthCache.clear();
      this.peerNameWidthCache.set(name, textW);
    }

    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    this.ctx.roundRect(s.x + 12, s.y + 16, textW + 12, 18, 4);
    this.ctx.fill();

    this.ctx.fillStyle = '#ffffff';
    this.ctx.fillText(name, s.x + 18, s.y + 29);
    this.ctx.restore();
  }

  // Live Awareness cursors (Viewport-culled & Color-Batched LOD for 1,000+ concurrent workers at 60 FPS)
  private drawCursors(
    viewLeft: number,
    viewTop: number,
    viewRight: number,
    viewBottom: number,
    viewW: number
  ): void {
    const totalPeers = this.remotePeers.size;
    if (totalPeers > 0) {
      const maxFullBadges = totalPeers > 100 ? 6 : 16;
      let badgesDrawn = 0;
      const batchedByColor = new Map<string, number[]>();

      this.ctx.save();
      for (const peer of this.remotePeers.values()) {
        if (!peer.cursor) continue;
        const cx = peer.cursor.x;
        const cy = peer.cursor.y;
        // Viewport cull offscreen cursors
        if (cx < viewLeft || cx > viewRight || cy < viewTop || cy > viewBottom) {
          continue;
        }

        const color = peer.color || '#ec4899';
        if (badgesDrawn < maxFullBadges) {
          this.drawCursor(cx, cy, peer.name, color);
          badgesDrawn++;
        } else {
          const s = this.worldToScreen(cx, cy);
          let coords = batchedByColor.get(color);
          if (!coords) {
            coords = [];
            batchedByColor.set(color, coords);
          }
          coords.push(s.x, s.y);
        }
      }

      // Render up to 1,000+ remaining visible workers in ~7 batched vector arrow draw calls
      if (batchedByColor.size > 0) {
        batchedByColor.forEach((coords, color) => {
          this.ctx.fillStyle = color;
          this.ctx.beginPath();
          for (let i = 0; i < coords.length; i += 2) {
            const x = coords[i];
            const y = coords[i + 1];
            this.ctx.moveTo(x, y);
            this.ctx.lineTo(x + 8, y + 7);
            this.ctx.lineTo(x + 2, y + 9);
            this.ctx.closePath();
          }
          this.ctx.fill();
        });
      }
      this.ctx.restore();

      if (totalPeers > 2) {
        const badgeText = `${totalPeers.toLocaleString()} Active Workers`;
        this.ctx.save();
        this.ctx.font = '600 11px Inter, system-ui, sans-serif';
        const tw = this.ctx.measureText(badgeText).width + 24;
        const bx = Math.max(14, viewW / 2 - tw / 2);
        const by = 14;
        this.ctx.fillStyle = '#111111';
        this.ctx.strokeStyle = '#FF4D00';
        this.ctx.lineWidth = 1.25;
        this.ctx.beginPath();
        this.ctx.roundRect(bx, by, tw, 24, 999);
        this.ctx.fill();
        this.ctx.stroke();
        this.ctx.fillStyle = '#FFFFFF';
        this.ctx.textBaseline = 'middle';
        this.ctx.fillText(badgeText, bx + 12, by + 12);
        this.ctx.restore();
      }
    }

    if (this.localUser.cursor) {
      this.drawCursor(this.localUser.cursor.x, this.localUser.cursor.y, this.localUser.name, this.localUser.color);
    }
  }

  // Minimap Radar (Offscreen layer cached so 10,000 objects render in <0.05ms per frame)
  private drawMinimap(viewW: number, viewH: number, elements: CanvasElement[]): void {
    const mapW = 160;
    const mapH = 110;
    const mapX = viewW - mapW - 16;
    const mapY = viewH - mapH - 42;
    const radarRange = 3000;
    const scale = mapW / radarRange;

    const now = performance.now();
    if (!this.minimapCacheCanvas) {
      this.minimapCacheCanvas = document.createElement('canvas');
      this.minimapCacheCanvas.width = mapW;
      this.minimapCacheCanvas.height = mapH;
      this.minimapDirty = true;
    }

    if (this.minimapDirty && now - this.lastMinimapBuildAt >= 200) {
      this.minimapDirty = false;
      this.lastMinimapBuildAt = now;
      const mctx = this.minimapCacheCanvas.getContext('2d');
      if (mctx) {
        mctx.clearRect(0, 0, mapW, mapH);
        const mcx = mapW / 2;
        const mcy = mapH / 2;

        mctx.strokeStyle = 'rgba(251, 191, 36, 0.08)';
        mctx.lineWidth = 1;
        mctx.beginPath();
        mctx.moveTo(0, mcy);
        mctx.lineTo(mapW, mcy);
        mctx.moveTo(mcx, 0);
        mctx.lineTo(mcx, mapH);
        mctx.stroke();

        // Cap minimap fillRect stride if massive board
        const step = elements.length > 3000 ? Math.ceil(elements.length / 3000) : 1;
        for (let i = 0; i < elements.length; i += step) {
          const el = elements[i];
          const rx = mcx + el.x * scale;
          const ry = mcy + el.y * scale;
          if (rx < -10 || rx > mapW + 10 || ry < -10 || ry > mapH + 10) continue;
          const rw = Math.max(2, el.width * scale);
          const rh = Math.max(2, el.height * scale);
          mctx.fillStyle = el.color || '#60a5fa';
          mctx.fillRect(rx, ry, rw, rh);
        }
      }
    }

    const isDark = getTheme() === 'dark';
    this.ctx.save();
    this.ctx.fillStyle = isDark ? 'rgba(24, 25, 28, 0.92)' : 'rgba(255, 255, 255, 0.95)';
    this.ctx.strokeStyle = isDark ? 'rgba(237, 237, 239, 0.14)' : '#CFCBC0';
    this.ctx.lineWidth = 1.2;
    this.ctx.beginPath();
    this.ctx.roundRect(mapX, mapY, mapW, mapH, 8);
    this.ctx.fill();
    this.ctx.stroke();

    this.ctx.beginPath();
    this.ctx.roundRect(mapX, mapY, mapW, mapH, 8);
    this.ctx.clip();

    this.ctx.drawImage(this.minimapCacheCanvas, mapX, mapY);

    const cx = mapX + mapW / 2;
    const cy = mapY + mapH / 2;
    const camW = (viewW / this.camera.zoom) * scale;
    const camH = (viewH / this.camera.zoom) * scale;
    const camX = cx + (this.camera.x - viewW / (2 * this.camera.zoom)) * scale;
    const camY = cy + (this.camera.y - viewH / (2 * this.camera.zoom)) * scale;

    this.ctx.fillStyle = 'rgba(255, 77, 0, 0.12)';
    this.ctx.strokeStyle = '#FF4D00';
    this.ctx.lineWidth = 1.5;
    this.ctx.fillRect(camX, camY, camW, camH);
    this.ctx.strokeRect(camX, camY, camW, camH);

    // Crisp Swiss ink pill backdrop for RADAR label
    this.ctx.fillStyle = '#111111';
    this.ctx.beginPath();
    this.ctx.roundRect(mapX + 6, mapY + 6, 44, 15, 4);
    this.ctx.fill();
    this.ctx.fillStyle = '#FFFFFF';
    this.ctx.font = '700 8px JetBrains Mono, monospace';
    this.ctx.textBaseline = 'middle';
    this.ctx.fillText('RADAR', mapX + 12, mapY + 13.5);

    this.ctx.restore();
  }

  // --- Interaction Event Listeners ---
  private setupEventListeners(): void {
    this.canvas.addEventListener('pointerenter', () => this.handlePointerEnter());
    this.canvas.addEventListener('pointerleave', () => this.handlePointerLeave());
    this.canvas.addEventListener('pointerdown', (e) => this.handlePointerDown(e));
    window.addEventListener('pointermove', this.boundPointerMove);
    window.addEventListener('pointerup', this.boundPointerUp);
    this.canvas.addEventListener('wheel', (e) => this.handleWheel(e), { passive: false });
    this.canvas.addEventListener('dblclick', (e) => this.handleDoubleClick(e));

    // Drag-and-drop Image files onto canvas
    this.canvas.addEventListener('dragover', (e) => e.preventDefault());
    this.canvas.addEventListener('drop', (e) => this.handleFileDrop(e));
  }

  private handlePointerEnter(): void {
    if (!this.isPanning && !this.activeHandle) {
      this.canvas.style.cursor = this.spacePanPressed || this.currentTool === 'pan' ? 'grab' : this.currentTool === 'select' ? 'default' : 'crosshair';
    }
  }

  private handlePointerLeave(): void {
    if (!this.isDragging && !this.isPanning && !this.isMarqueeActive && !this.activeHandle) {
      this.localUser.cursor = null;
      this.canvas.style.cursor = 'default';
    }
  }

  private handlePointerDown(e: PointerEvent): void {
    const rect = this.canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const world = this.screenToWorld(sx, sy);

    if (e.button === 1 || this.spacePanPressed || this.currentTool === 'pan') {
      this.isPanning = true;
      this.panStart = { x: e.clientX, y: e.clientY };
      this.cameraStart = { ...this.camera };
      this.canvas.style.cursor = 'grabbing';
      try {
        this.canvas.setPointerCapture(e.pointerId);
      } catch {
        // Pointer capture can throw for synthetic or already-ended pointers.
      }
      return;
    }

    if (e.button === 0) {
      // 0. Minimap click & drag navigation
      if (this.showMinimap) {
        const dpr = window.devicePixelRatio || 1;
        const w = this.canvas.width / dpr;
        const h = this.canvas.height / dpr;
        const mapW = 160;
        const mapH = 110;
        const mapX = w - mapW - 16;
        const mapY = h - mapH - 42;

        if (sx >= mapX && sx <= mapX + mapW && sy >= mapY && sy <= mapY + mapH) {
          this.isMinimapDragging = true;
          const radarRange = 3000;
          const scale = mapW / radarRange;
          const cx = mapX + mapW / 2;
          const cy = mapY + mapH / 2;
          const targetWorldX = Math.round((sx - cx) / scale);
          const targetWorldY = Math.round((sy - cy) / scale);
          this.setCamera(targetWorldX, targetWorldY, this.camera.zoom);
          return;
        }
      }

      // 1. Conflict Badge click check
      for (const el of this.elements.values()) {
        if (!el.deleted && el.conflict) {
          const s = this.worldToScreen(el.x, el.y);
          const sw = el.width * this.camera.zoom;
          const badgeH = Math.max(22, 26 * this.camera.zoom);
          const badgeW = Math.max(210, sw);
          const badgeY = s.y - badgeH - 6;

          if (sx >= s.x && sx <= s.x + badgeW && sy >= badgeY && sy <= badgeY + badgeH) {
            this.callbacks.onResolveConflict?.(el.id, true);
            window.dispatchEvent(
              new CustomEvent('resolve-conflict', { detail: { id: el.id, keepOther: true } })
            );
            return;
          }
        }
      }

      // 2. Check Resize Handles if single element selected
      if (this.selectedIds.size === 1) {
        const selId = Array.from(this.selectedIds)[0];
        const el = this.elements.get(selId);
        if (el && !el.deleted && !el.locked) {
          const handleHit = this.hitTestHandles(sx, sy, el);
          if (handleHit) {
            this.activeHandle = handleHit;
            this.resizeStartBox = {
              x: el.x,
              y: el.y,
              width: el.width,
              height: el.height,
              rotation: el.rotation || 0
            };
            this.resizeStartPointer = { x: world.x, y: world.y };
            this.callbacks.onDragStart?.();
            return;
          }
        }
      }

      // 3. Hit test element
      const hitElement = this.hitTest(world.x, world.y);

      if (this.currentTool === 'connector' && hitElement) {
        if (!this.connectingFromId) {
          this.connectingFromId = hitElement.id;
          this.setSelectedId(hitElement.id);
        } else if (this.connectingFromId !== hitElement.id) {
          const fromId = this.connectingFromId;
          const toId = hitElement.id;
          this.connectingFromId = null;
          if (this.callbacks.onCreateConnector) {
            this.callbacks.onCreateConnector(fromId, toId);
          } else {
            window.dispatchEvent(new CustomEvent('create-connector', { detail: { fromId, toId } }));
          }
        }
        return;
      }

      if (hitElement) {
        if (e.shiftKey) {
          if (this.selectedIds.has(hitElement.id)) {
            this.selectedIds.delete(hitElement.id);
          } else {
            this.selectedIds.add(hitElement.id);
          }
          this.callbacks.onSelectionChange?.(Array.from(this.selectedIds));
          this.callbacks.onElementSelected?.(this.getSelectedId());
        } else {
          if (!this.selectedIds.has(hitElement.id)) {
            this.setSelectedId(hitElement.id);
          }
        }

        // Start Dragging for all selected items
        this.isDragging = true;
        this.draggingId = hitElement.id;
        this.dragStartWorld = { x: world.x, y: world.y };
        this.dragElementStartPositions.clear();
        this.selectedIds.forEach((id) => {
          const sel = this.elements.get(id);
          if (sel && !sel.locked && sel.type !== 'connector') {
            this.dragElementStartPositions.set(id, { x: sel.x, y: sel.y });
          }
        });
        this.callbacks.onDragStart?.();
      } else {
        if (!e.shiftKey) {
          this.setSelectedIds([]);
        }

        if (this.currentTool === 'select') {
          this.isMarqueeActive = true;
          this.marqueeStart = { x: world.x, y: world.y };
          this.marqueeEnd = { x: world.x, y: world.y };
        }
      }
    }
  }

  private handlePointerMove(e: PointerEvent): void {
    const rect = this.canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const world = this.screenToWorld(sx, sy);

    const isInside = sx >= 0 && sx <= rect.width && sy >= 0 && sy <= rect.height;
    if (isInside) {
      this.localUser.cursor = { x: world.x, y: world.y };
      this.renderDirty = true;
      if (!this.isPanning && !this.activeHandle && !this.isDragging) {
        let nextCursor =
          this.spacePanPressed || this.currentTool === 'pan'
            ? 'grab'
            : this.currentTool === 'select'
            ? 'default'
            : 'crosshair';
        if (this.currentTool === 'select' && !this.spacePanPressed && this.selectedIds.size === 1) {
          const selId = Array.from(this.selectedIds)[0];
          const selEl = this.elements.get(selId);
          if (selEl && !selEl.deleted && !selEl.locked) {
            const h = this.hitTestHandles(sx, sy, selEl);
            if (h === 'nw' || h === 'se') nextCursor = 'nwse-resize';
            else if (h === 'ne' || h === 'sw') nextCursor = 'nesw-resize';
            else if (h === 'n' || h === 's') nextCursor = 'ns-resize';
            else if (h === 'e' || h === 'w') nextCursor = 'ew-resize';
            else if (h === 'rot') nextCursor = 'grab';
          }
        }
        this.canvas.style.cursor = nextCursor;
      }
      this.callbacks.onCursorMove?.(world.x, world.y, Array.from(this.selectedIds));
    } else if (!this.isDragging && !this.isPanning && !this.isMarqueeActive && !this.activeHandle && !this.isMinimapDragging) {
      this.localUser.cursor = null;
      this.canvas.style.cursor = 'default';
      return;
    }

    if (this.isMinimapDragging) {
      const dpr = window.devicePixelRatio || 1;
      const w = this.canvas.width / dpr;
      const h = this.canvas.height / dpr;
      const mapW = 160;
      const mapH = 110;
      const mapX = w - mapW - 16;
      const mapY = h - mapH - 42;
      const radarRange = 3000;
      const scale = mapW / radarRange;
      const cx = mapX + mapW / 2;
      const cy = mapY + mapH / 2;
      const targetWorldX = Math.round((sx - cx) / scale);
      const targetWorldY = Math.round((sy - cy) / scale);
      this.setCamera(targetWorldX, targetWorldY, this.camera.zoom);
      return;
    }

    if (this.isPanning) {
      const dx = (e.clientX - this.panStart.x) / this.camera.zoom;
      const dy = (e.clientY - this.panStart.y) / this.camera.zoom;
      this.setCamera(this.cameraStart.x - dx, this.cameraStart.y - dy, this.camera.zoom);
      return;
    }

    // Handle Active Resizing / Rotating
    if (this.activeHandle && this.selectedIds.size === 1) {
      const selId = Array.from(this.selectedIds)[0];
      const el = this.elements.get(selId);
      if (el) {
        if (this.activeHandle === 'rot') {
          const cx = this.resizeStartBox.x + this.resizeStartBox.width / 2;
          const cy = this.resizeStartBox.y + this.resizeStartBox.height / 2;
          const rad = Math.atan2(world.y - cy, world.x - cx);
          let deg = Math.round((rad * 180) / Math.PI) + 90;
          if (deg < 0) deg += 360;
          if (e.shiftKey) deg = Math.round(deg / 15) * 15;
          el.rotation = deg;
          this.dirtyElementIds.add(selId);
          this.renderDirty = true;
          const now = performance.now();
          if (now - this.lastDragCommitTime > 40) {
            this.lastDragCommitTime = now;
            this.callbacks.onElementRotated?.(selId, deg);
          }
        } else {
          const dx = world.x - this.resizeStartPointer.x;
          const dy = world.y - this.resizeStartPointer.y;
          let newX = this.resizeStartBox.x;
          let newY = this.resizeStartBox.y;
          let newW = this.resizeStartBox.width;
          let newH = this.resizeStartBox.height;

          if (this.activeHandle.includes('e')) newW = Math.max(40, this.resizeStartBox.width + dx);
          if (this.activeHandle.includes('s')) newH = Math.max(30, this.resizeStartBox.height + dy);
          if (this.activeHandle.includes('w')) {
            const proposedW = Math.max(40, this.resizeStartBox.width - dx);
            newX = this.resizeStartBox.x + (this.resizeStartBox.width - proposedW);
            newW = proposedW;
          }
          if (this.activeHandle.includes('n')) {
            const proposedH = Math.max(30, this.resizeStartBox.height - dy);
            newY = this.resizeStartBox.y + (this.resizeStartBox.height - proposedH);
            newH = proposedH;
          }

          if (e.shiftKey) {
            const ratio = this.resizeStartBox.width / this.resizeStartBox.height;
            newH = Math.round(newW / ratio);
          }

          el.x = Math.round(newX);
          el.y = Math.round(newY);
          el.width = Math.round(newW);
          el.height = Math.round(newH);
          this.spatialGrid.update(el);
          this.markElementAndConnectorsDirty(selId);
          this.minimapDirty = true;
          this.renderDirty = true;

          const now = performance.now();
          if (now - this.lastDragCommitTime > 40) {
            this.lastDragCommitTime = now;
            this.callbacks.onElementResized?.(selId, el.x, el.y, el.width, el.height);
          }
        }
      }
      return;
    }

    // Handle Marquee Selection (SpatialGrid accelerated O(visible) instead of O(N))
    if (this.isMarqueeActive) {
      this.marqueeEnd = { x: world.x, y: world.y };
      const mLeft = Math.min(this.marqueeStart.x, this.marqueeEnd.x);
      const mRight = Math.max(this.marqueeStart.x, this.marqueeEnd.x);
      const mTop = Math.min(this.marqueeStart.y, this.marqueeEnd.y);
      const mBottom = Math.max(this.marqueeStart.y, this.marqueeEnd.y);

      const candidates = this.spatialGrid.query({ minX: mLeft, minY: mTop, maxX: mRight, maxY: mBottom });
      const matched: string[] = [];
      for (const el of candidates) {
        if (!el.deleted && el.type !== 'connector' && !el.hidden) {
          matched.push(el.id);
        }
      }
      this.setSelectedIds(matched);
      return;
    }

    // Handle Multi-Item Dragging & Smart Guides (SpatialGrid accelerated)
    if (this.isDragging && this.dragElementStartPositions.size > 0) {
      let deltaX = world.x - this.dragStartWorld.x;
      let deltaY = world.y - this.dragStartWorld.y;

      if (this.snapToGridEnabled) {
        deltaX = Math.round(deltaX / this.gridStep) * this.gridStep;
        deltaY = Math.round(deltaY / this.gridStep) * this.gridStep;
      }

      // Compute Smart Guides only against nearby objects in SpatialGrid
      this.activeGuides = [];
      if (this.selectedIds.size === 1 && this.draggingId) {
        const dragEl = this.elements.get(this.draggingId);
        const startPos = this.dragElementStartPositions.get(this.draggingId);
        if (dragEl && startPos) {
          const curX = startPos.x + deltaX;
          const curY = startPos.y + deltaY;
          const snapThreshold = 6;
          const searchPad = 600;
          const nearby = this.spatialGrid.query({
            minX: curX - searchPad,
            minY: curY - searchPad,
            maxX: curX + dragEl.width + searchPad,
            maxY: curY + dragEl.height + searchPad
          });

          for (const other of nearby) {
            if (other.deleted || this.selectedIds.has(other.id)) continue;
            if (Math.abs(curX - other.x) < snapThreshold) {
              deltaX = other.x - startPos.x;
              this.activeGuides.push({
                type: 'x',
                pos: other.x,
                start: Math.min(curY, other.y) - 20,
                end: Math.max(curY + dragEl.height, other.y + other.height) + 20
              });
            }
            if (Math.abs(curY - other.y) < snapThreshold) {
              deltaY = other.y - startPos.y;
              this.activeGuides.push({
                type: 'y',
                pos: other.y,
                start: Math.min(curX, other.x) - 20,
                end: Math.max(curX + dragEl.width, other.x + other.width) + 20
              });
            }
          }
        }
      }

      const batchUpdates: Array<{ id: string; x: number; y: number }> = [];
      this.dragElementStartPositions.forEach((startPos, id) => {
        const el = this.elements.get(id);
        if (el) {
          el.x = Math.round(startPos.x + deltaX);
          el.y = Math.round(startPos.y + deltaY);
          this.spatialGrid.update(el);
          this.markElementAndConnectorsDirty(id);
          batchUpdates.push({ id, x: el.x, y: el.y });
        }
      });
      this.minimapDirty = true;
      this.renderDirty = true;

      const now = performance.now();
      if (now - this.lastDragCommitTime > 40) {
        this.lastDragCommitTime = now;
        if (this.callbacks.onElementsMovedBatch) {
          this.callbacks.onElementsMovedBatch(batchUpdates);
        } else {
          for (const u of batchUpdates) {
            this.callbacks.onElementMoved?.(u.id, u.x, u.y);
          }
        }
      }
    }
  }

  private handlePointerUp(e: PointerEvent): void {
    this.isMinimapDragging = false;
    this.isMarqueeActive = false;
    this.activeGuides = [];

    if (this.isPanning) {
      this.isPanning = false;
      this.canvas.style.cursor = this.spacePanPressed || this.currentTool === 'pan' ? 'grab' : 'default';
      try {
        if (this.canvas.hasPointerCapture(e.pointerId)) {
          this.canvas.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Pointer capture may already be released by the browser.
      }
    }

    if (this.activeHandle) {
      if (this.selectedIds.size === 1) {
        const selId = Array.from(this.selectedIds)[0];
        const el = this.elements.get(selId);
        if (el) {
          if (this.activeHandle === 'rot') {
            this.callbacks.onElementRotated?.(selId, el.rotation || 0);
          } else {
            this.callbacks.onElementResized?.(selId, el.x, el.y, el.width, el.height);
          }
        }
      }
      this.activeHandle = null;
      this.callbacks.onDragEnd?.();
    }

    if (this.isDragging) {
      const batchUpdates: Array<{ id: string; x: number; y: number }> = [];
      this.dragElementStartPositions.forEach((_startPos, id) => {
        const el = this.elements.get(id);
        if (el) batchUpdates.push({ id, x: el.x, y: el.y });
      });
      if (this.callbacks.onElementsMovedBatch) {
        this.callbacks.onElementsMovedBatch(batchUpdates);
      } else {
        for (const u of batchUpdates) {
          this.callbacks.onElementMoved?.(u.id, u.x, u.y);
        }
      }
      this.isDragging = false;
      this.draggingId = null;
      this.dragElementStartPositions.clear();
      this.callbacks.onDragEnd?.();
    }
  }

  private hitTestHandles(sx: number, sy: number, el: CanvasElement): ResizeHandleType | null {
    const s = this.worldToScreen(el.x, el.y);
    const sw = el.width * this.camera.zoom;
    const sh = el.height * this.camera.zoom;
    const r = 10;

    // Check Rotation Handle first
    const rotDist = 24;
    const rotX = s.x + sw / 2;
    const rotY = s.y - 3 - rotDist;
    if (Math.hypot(sx - rotX, sy - rotY) <= r) return 'rot';

    const check = (hx: number, hy: number) => Math.hypot(sx - hx, sy - hy) <= r;
    if (check(s.x - 3, s.y - 3)) return 'nw';
    if (check(s.x + sw / 2, s.y - 3)) return 'n';
    if (check(s.x + sw + 3, s.y - 3)) return 'ne';
    if (check(s.x + sw + 3, s.y + sh / 2)) return 'e';
    if (check(s.x + sw + 3, s.y + sh + 3)) return 'se';
    if (check(s.x + sw / 2, s.y + sh + 3)) return 's';
    if (check(s.x - 3, s.y + sh + 3)) return 'sw';
    if (check(s.x - 3, s.y + sh / 2)) return 'w';

    return null;
  }

  private handleWheel(e: WheelEvent): void {
    e.preventDefault();
    const rect = this.canvas.getBoundingClientRect();
    const mouseX = e.clientX - rect.left;
    const mouseY = e.clientY - rect.top;

    const zoomFactor = e.deltaY < 0 ? 1.12 : 0.89;
    const newZoom = Math.max(0.15, Math.min(4.0, this.camera.zoom * zoomFactor));

    const worldBefore = this.screenToWorld(mouseX, mouseY);
    this.camera.zoom = newZoom;
    const worldAfter = this.screenToWorld(mouseX, mouseY);

    this.setCamera(
      this.camera.x + (worldBefore.x - worldAfter.x),
      this.camera.y + (worldBefore.y - worldAfter.y),
      newZoom
    );
  }

  private handleDoubleClick(e: MouseEvent): void {
    const rect = this.canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const world = this.screenToWorld(sx, sy);

    const hit = this.hitTest(world.x, world.y);
    if (hit && !hit.locked && hit.type !== 'connector' && hit.type !== 'image') {
      this.callbacks.onRequestEdit?.(hit.id);
    }
  }

  private handleFileDrop(e: DragEvent): void {
    e.preventDefault();
    if (!e.dataTransfer || !e.dataTransfer.files || e.dataTransfer.files.length === 0) return;
    const file = e.dataTransfer.files[0];
    const rect = this.canvas.getBoundingClientRect();
    const world = this.screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
    this.callbacks.onFileDrop?.(file, world.x, world.y);
  }

  private getConnectorAnchors(conn: CanvasElement): { fromX: number; fromY: number; toX: number; toY: number } | null {
    if (!conn.fromId || !conn.toId) return null;
    const fromEl = this.elements.get(conn.fromId);
    const toEl = this.elements.get(conn.toId);
    if (!fromEl || !toEl || fromEl.deleted || toEl.deleted || fromEl.hidden || toEl.hidden) return null;

    const fromCx = fromEl.x + fromEl.width / 2;
    const fromCy = fromEl.y + fromEl.height / 2;
    const toCx = toEl.x + toEl.width / 2;
    const toCy = toEl.y + toEl.height / 2;

    let fromX = fromEl.x + fromEl.width;
    let fromY = fromCy;
    let toX = toEl.x;
    let toY = toCy;

    if (Math.abs(toCx - fromCx) < Math.abs(toCy - fromCy) * 0.65) {
      if (toCy >= fromCy) {
        fromX = fromCx;
        fromY = fromEl.y + fromEl.height;
        toX = toCx;
        toY = toEl.y;
      } else {
        fromX = fromCx;
        fromY = fromEl.y;
        toX = toCx;
        toY = toEl.y + toEl.height;
      }
    } else if (toCx < fromCx) {
      fromX = fromEl.x;
      fromY = fromCy;
      toX = toEl.x + toEl.width;
      toY = toCy;
    }

    return { fromX, fromY, toX, toY };
  }

  private distToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    if (lenSq === 0) return Math.hypot(px - x1, py - y1);
    const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }

  private hitTest(wx: number, wy: number): CanvasElement | null {
    const candidates = this.spatialGrid.queryPoint(wx, wy);
    if (candidates.length > 0) {
      candidates.sort((a, b) => b.zIndex - a.zIndex);
      for (const el of candidates) {
        if (el.deleted || el.hidden) continue;
        if (el.type === 'circle') {
          const radius = el.width / 2;
          const cx = el.x + radius;
          const cy = el.y + radius;
          const dist = Math.hypot(wx - cx, wy - cy);
          if (dist <= radius) return el;
        } else {
          return el;
        }
      }
    }

    // Fallback hit-test against active connectors within world tolerance
    const hitTolerance = 10 / this.camera.zoom;
    for (let i = this.cachedConnectors.length - 1; i >= 0; i--) {
      const conn = this.cachedConnectors[i];
      if (conn.deleted || conn.hidden) continue;
      const anchors = this.getConnectorAnchors(conn);
      if (!anchors) continue;

      const { fromX, fromY, toX, toY } = anchors;
      const minX = Math.min(fromX, toX) - 60 - hitTolerance;
      const maxX = Math.max(fromX, toX) + 60 + hitTolerance;
      const minY = Math.min(fromY, toY) - 60 - hitTolerance;
      const maxY = Math.max(fromY, toY) + 60 + hitTolerance;
      if (wx < minX || wx > maxX || wy < minY || wy > maxY) continue;

      const type = conn.connectorType || 'straight';
      if (type === 'elbow') {
        const midX = (fromX + toX) * 0.5;
        if (
          this.distToSegment(wx, wy, fromX, fromY, midX, fromY) <= hitTolerance ||
          this.distToSegment(wx, wy, midX, fromY, midX, toY) <= hitTolerance ||
          this.distToSegment(wx, wy, midX, toY, toX, toY) <= hitTolerance
        ) {
          return conn;
        }
      } else if (type === 'curved') {
        const dx = Math.max(40, Math.abs(toX - fromX) * 0.5);
        const dir = toX >= fromX ? 1 : -1;
        const cp1x = fromX + dx * dir;
        const cp2x = toX - dx * dir;
        let prevX = fromX;
        let prevY = fromY;
        const segs = 12;
        for (let s = 1; s <= segs; s++) {
          const t = s / segs;
          const mt = 1 - t;
          const bx = mt * mt * mt * fromX + 3 * mt * mt * t * cp1x + 3 * mt * t * t * cp2x + t * t * t * toX;
          const by = mt * mt * mt * fromY + 3 * mt * mt * t * fromY + 3 * mt * t * t * toY + t * t * t * toY;
          if (this.distToSegment(wx, wy, prevX, prevY, bx, by) <= hitTolerance) {
            return conn;
          }
          prevX = bx;
          prevY = by;
        }
      } else if (this.distToSegment(wx, wy, fromX, fromY, toX, toY) <= hitTolerance) {
        return conn;
      }
    }

    return null;
  }

  public resizeCanvas(): void {
    if (!this.container) return;
    const dpr = window.devicePixelRatio || 1;
    const rect = this.container.getBoundingClientRect();
    const cssW = Math.max(1, Math.round(rect.width));
    const cssH = Math.max(1, Math.round(rect.height));
    this.canvas.width = Math.round(cssW * dpr);
    this.canvas.height = Math.round(cssH * dpr);
    this.gpuStage?.resize(cssW, cssH, dpr);
    this.renderDirty = true;
    this.cameraListeners.forEach((cb) => cb());
  }

  public destroy(): void {
    this.unsubscribeTheme?.();
    this.unsubscribeTheme = null;
    if (this.animationFrameId) cancelAnimationFrame(this.animationFrameId);
    window.removeEventListener('pointermove', this.boundPointerMove);
    window.removeEventListener('pointerup', this.boundPointerUp);
    this.resizeObserver?.disconnect();
    this.gpuStage?.destroy();
    this.gpuStage = null;
    this.gpuCanvas = null;
    this.dirtyElementIds.clear();
    this.visibleElementIds.clear();
    this.connectorsByNode.clear();
    this.textLayoutCache.clear();
    this.peerNameWidthCache.clear();
    this.canvas.remove();
  }
}
