import { SpatialGrid } from './spatialIndex';
import { GpuStage } from './gpuStage';
import { getTheme, onThemeChange } from '../utils/theme';
import {
  hitTestElements,
  hitTestResizeHandles,
  isConnectorInViewport,
  type ResizeHandleType
} from './hitTesting';
import {
  drawCanvasElementOverlay,
  drawConflictBadgeOverlay,
  drawConnectorOverlay,
  drawCursorsOverlay,
  drawDotGridOverlay,
  drawFlashHighlightOverlay,
  drawFrameOverlay,
  drawMarqueeBoxOverlay,
  drawMinimapOverlay,
  drawSelectionGizmoOverlay,
  drawSmartGuidesOverlay,
  type Canvas2DRenderContext,
  type DotPatternState,
  type MinimapCacheState,
  type SmartGuide
} from './renderer2d';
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

/**
 * Hybrid WebGL (`GpuStage`) + Canvas 2D interactive canvas engine managing camera,
 * spatial culling, selection gizmos, pointer gestures, and frame scheduling.
 */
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
  private dotPatternState: DotPatternState = { canvas: null, pattern: null, step: 0 };
  private minimapState: MinimapCacheState = { canvas: null, dirty: true, lastBuildAt: 0 };
  private textLayoutCache = new Map<string, { lines: string[]; truncated: boolean }>();
  private peerNameWidthCache = new Map<string, number>();
  private worldToScreenBound = (wx: number, wy: number) => this.worldToScreen(wx, wy);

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
      this.dotPatternState.pattern = null;
      this.dotPatternState.step = 0;
      this.minimapState.dirty = true;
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
    this.minimapState.dirty = true;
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

    this.minimapState.dirty = true;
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
    this.minimapState.dirty = true;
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
    this.minimapState.dirty = true;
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
    const rc: Canvas2DRenderContext = {
      ctx: this.ctx,
      camera: this.camera,
      worldToScreen: this.worldToScreenBound,
      selectedIds: this.selectedIds,
      elements: this.elements,
      cullingEnabled: this.cullingEnabled,
      imageCache: this.imageCache,
      textLayoutCache: this.textLayoutCache,
      peerNameWidthCache: this.peerNameWidthCache
    };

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
              drawFlashHighlightOverlay(rc, el);
            }
            if (el.conflict) {
              const s = this.worldToScreen(el.x, el.y);
              drawConflictBadgeOverlay(rc, el, s.x, s.y, el.width * this.camera.zoom);
            }
          }
        }

        for (let i = 0; i < this.cachedConnectors.length; i++) {
          const conn = this.cachedConnectors[i];
          if (isConnectorInViewport(conn, this.elements, viewLeft, viewTop, viewRight, viewBottom)) {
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
            drawFlashHighlightOverlay(rc, el);
          }
          if (el.conflict) {
            const s = this.worldToScreen(el.x, el.y);
            drawConflictBadgeOverlay(rc, el, s.x, s.y, el.width * this.camera.zoom);
          }
        }

        this.gpuStage.syncElements(this.elements, this.dirtyElementIds, null);
      }

      this.dirtyElementIds.clear();
      this.gpuStage.render();
    } else {
      // Canvas 2D Fallback Path (when WebGL context is unavailable or initializing)
      drawDotGridOverlay(rc, w, h, this.dotPatternState);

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
        drawFrameOverlay(rc, frame);
      }

      for (const conn of this.cachedConnectors) {
        if (drawConnectorOverlay(rc, conn, viewLeft, viewTop, viewRight, viewBottom)) {
          visibleConnectors++;
        }
      }

      const visibleShapes = this.cullingEnabled
        ? this.spatialGrid.query({ minX: viewLeft, minY: viewTop, maxX: viewRight, maxY: viewBottom })
        : this.cachedShapes;

      visibleCount = visibleShapes.length;
      culledCount = Math.max(0, this.cachedShapes.length - visibleCount);

      if (visibleShapes.length > 1) {
        visibleShapes.sort((a, b) => a.zIndex - b.zIndex);
      }
      const isDeepLOD = this.camera.zoom < 0.35;
      for (const el of visibleShapes) {
        if (isDeepLOD) {
          const s = this.worldToScreen(el.x, el.y);
          const sw = Math.max(2, el.width * this.camera.zoom);
          const sh = Math.max(2, el.height * this.camera.zoom);
          this.ctx.fillStyle = el.color;
          this.ctx.fillRect(s.x, s.y, sw, sh);
        } else {
          drawCanvasElementOverlay(rc, el, nowMs);
        }
      }
    }

    drawSelectionGizmoOverlay(rc);

    if (this.isMarqueeActive) {
      drawMarqueeBoxOverlay(rc, this.marqueeStart, this.marqueeEnd);
    }

    drawSmartGuidesOverlay(rc, this.activeGuides);

    drawCursorsOverlay(rc, this.remotePeers, this.localUser, viewLeft, viewTop, viewRight, viewBottom, w);

    if (this.showMinimap) {
      drawMinimapOverlay(rc, w, h, this.cachedShapes, this.minimapState);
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
          this.minimapState.dirty = true;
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
      this.minimapState.dirty = true;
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
    return hitTestResizeHandles(sx, sy, el, this.camera.zoom, this.worldToScreenBound);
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

  private hitTest(wx: number, wy: number): CanvasElement | null {
    return hitTestElements(
      wx,
      wy,
      this.spatialGrid,
      this.elements,
      this.cachedConnectors,
      this.camera.zoom
    );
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
