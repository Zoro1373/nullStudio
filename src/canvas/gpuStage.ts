import 'pixi.js/unsafe-eval';
import { Application, Container, Graphics, Sprite, Text, Texture, TilingSprite } from 'pixi.js';
import type { CanvasElement } from '../types/canvas';
import { getTheme, onThemeChange, type StudioTheme } from '../utils/theme';
import { sanitizeImageUrl } from '../utils/sanitize';

export interface GpuCameraState {
  x: number;
  y: number;
  zoom: number;
}

interface GpuEntryMeta {
  visualSignature: string;
}

const FRAME_Z_BASE = 0;
const CONNECTOR_Z_BASE = 1_000_000;
const SHAPE_Z_BASE = 2_000_000;

const TASK_STATUS_COLORS: Record<string, string> = {
  backlog: '#64748b',
  todo: '#3b82f6',
  in_progress: '#f59e0b',
  review: '#8b5cf6',
  completed: '#10b981'
};

/**
 * PixiJS v8 WebGL stage mounted underneath the transparent Canvas 2D overlay.
 * Maintains a retained `Map<string, Container>` display-object tree inside a
 * camera-synced `worldContainer`, updating only `dirtyIds` and toggling `.visible`
 * from `SpatialGrid(320)` viewport culling results.
 */
export class GpuStage {
  public app: Application | null = null;
  public readonly worldContainer: Container;
  public readonly displayObjects = new Map<string, Container>();
  public canvas: HTMLCanvasElement | null = null;

  private entryMeta = new Map<string, GpuEntryMeta>();
  private textureCache = new Map<string, Texture>();
  private loadingUrls = new Set<string>();
  private failedUrls = new Set<string>();
  private pendingElementsByUrl = new Map<string, Set<string>>();

  private dotGridSprite: TilingSprite | null = null;
  private dotGridTexture: Texture | null = null;

  private viewportWidth = 1;
  private viewportHeight = 1;
  private resolution = 1;
  private textResolution = 2;
  private isInitialized = false;
  private isDestroyed = false;
  private isContextLost = false;
  private lastCamera: GpuCameraState = { x: 0, y: 0, zoom: 1 };
  private onTextureReadyCallback?: (elementIds: string[]) => void;
  private currentTheme: StudioTheme = getTheme();
  private unsubscribeTheme: (() => void) | null = null;
  private textElementIds = new Set<string>();

  private boundContextLost = (e: Event) => {
    e.preventDefault();
    this.isContextLost = true;
    console.warn('[GpuStage] WebGL context lost; pausing GPU renders until restored.');
  };

  private boundContextRestored = () => {
    this.isContextLost = false;
    console.info('[GpuStage] WebGL context restored.');
    this.syncCamera(this.lastCamera);
    this.render();
  };

  constructor(options?: { onTextureReady?: (elementIds: string[]) => void }) {
    this.onTextureReadyCallback = options?.onTextureReady;
    this.worldContainer = new Container();
    this.worldContainer.label = 'world-stage';
    this.worldContainer.sortableChildren = true;
    this.unsubscribeTheme = onThemeChange((theme) => this.applyTheme(theme));
  }

  private getThemeBgHex(theme: StudioTheme): number {
    return theme === 'dark' ? 0x111214 : 0xfafafa;
  }

  private createDotGridTextureForTheme(theme: StudioTheme): Texture {
    const tileCanvas = document.createElement('canvas');
    tileCanvas.width = 64;
    tileCanvas.height = 64;
    const tctx = tileCanvas.getContext('2d');
    if (tctx) {
      tctx.clearRect(0, 0, 64, 64);
      tctx.fillStyle = theme === 'dark' ? 'rgba(232, 231, 239, 0.11)' : 'rgba(20, 19, 26, 0.12)';
      tctx.beginPath();
      tctx.arc(4, 4, 2.3, 0, Math.PI * 2);
      tctx.fill();
    }
    return Texture.from(tileCanvas);
  }

  public applyTheme(theme: StudioTheme): void {
    this.currentTheme = theme;
    if (!this.isInitialized || this.isDestroyed || !this.app) return;

    this.app.renderer.background.color = this.getThemeBgHex(theme);

    if (this.dotGridSprite) {
      const oldTex = this.dotGridTexture;
      const nextTex = this.createDotGridTextureForTheme(theme);
      this.dotGridTexture = nextTex;
      this.dotGridSprite.texture = nextTex;
      if (oldTex) oldTex.destroy(true);
    }

    const textFill = theme === 'dark' ? '#ededef' : '#141518';
    for (const id of this.textElementIds) {
      const container = this.displayObjects.get(id);
      if (!container) continue;
      for (const child of container.children) {
        if (child instanceof Text) {
          child.style.fill = textFill;
        }
      }
    }

    this.render();
  }

  public setOnTextureReady(cb: (elementIds: string[]) => void): void {
    this.onTextureReadyCallback = cb;
  }

  public async init(
    canvas: HTMLCanvasElement,
    width: number,
    height: number,
    resolution: number = window.devicePixelRatio || 1
  ): Promise<void> {
    if (this.isInitialized || this.isDestroyed) return;

    this.canvas = canvas;
    this.viewportWidth = Math.max(1, width);
    this.viewportHeight = Math.max(1, height);
    this.resolution = Math.max(1, resolution);
    this.textResolution = Math.min(4, Math.max(2, this.resolution * 2));

    canvas.addEventListener('webglcontextlost', this.boundContextLost);
    canvas.addEventListener('webglcontextrestored', this.boundContextRestored);

    const app = new Application();
    try {
      await app.init({
        canvas,
        width: this.viewportWidth,
        height: this.viewportHeight,
        resolution: this.resolution,
        autoDensity: true,
        antialias: true,
        preference: 'webgl',
        backgroundColor: this.getThemeBgHex(this.currentTheme),
        backgroundAlpha: 1,
        autoStart: false
      });
    } catch (err) {
      console.warn('[GpuStage] WebGL init failed, retrying with fallback renderer:', err);
      await app.init({
        canvas,
        width: this.viewportWidth,
        height: this.viewportHeight,
        resolution: this.resolution,
        autoDensity: true,
        antialias: true,
        preference: ['webgl', 'canvas'],
        backgroundColor: this.getThemeBgHex(this.currentTheme),
        backgroundAlpha: 1,
        autoStart: false
      });
    }

    if (this.isDestroyed) {
      app.destroy(false, { children: true });
      return;
    }

    this.app = app;
    this.initDotGrid();
    this.app.stage.addChild(this.worldContainer);
    this.isInitialized = true;

    this.resize(this.viewportWidth, this.viewportHeight, this.resolution);
    this.syncCamera(this.lastCamera);
    this.render();
  }

  private initDotGrid(): void {
    if (!this.app) return;
    this.dotGridTexture = this.createDotGridTextureForTheme(this.currentTheme);
    this.dotGridSprite = new TilingSprite({
      texture: this.dotGridTexture,
      width: this.viewportWidth,
      height: this.viewportHeight
    });
    this.dotGridSprite.label = 'dot-grid';
    this.app.stage.addChildAt(this.dotGridSprite, 0);
  }

  public resize(width: number, height: number, resolution: number = window.devicePixelRatio || 1): void {
    this.viewportWidth = Math.max(1, width);
    this.viewportHeight = Math.max(1, height);
    this.resolution = Math.max(1, resolution);

    if (this.app?.renderer) {
      this.app.renderer.resize(this.viewportWidth, this.viewportHeight, this.resolution);
    }
    if (this.dotGridSprite) {
      this.dotGridSprite.width = this.viewportWidth;
      this.dotGridSprite.height = this.viewportHeight;
    }
    this.syncCamera(this.lastCamera);
  }

  /**
   * Mirrors CanvasEngine.worldToScreen():
   *   sx = (wx - cam.x) * cam.zoom + viewportWidth / 2
   *   sy = (wy - cam.y) * cam.zoom + viewportHeight / 2
   * Zero per-frame allocations.
   */
  public syncCamera(camera: GpuCameraState): void {
    this.lastCamera.x = camera.x;
    this.lastCamera.y = camera.y;
    this.lastCamera.zoom = camera.zoom;

    const worldOriginScreenX = this.viewportWidth * 0.5 - camera.x * camera.zoom;
    const worldOriginScreenY = this.viewportHeight * 0.5 - camera.y * camera.zoom;

    this.worldContainer.scale.set(camera.zoom);
    this.worldContainer.position.set(worldOriginScreenX, worldOriginScreenY);

    if (this.dotGridSprite) {
      const step = 32 * camera.zoom;
      if (step < 8) {
        this.dotGridSprite.visible = false;
      } else {
        this.dotGridSprite.visible = true;
        this.dotGridSprite.tileScale.set(0.5 * camera.zoom);
        this.dotGridSprite.tilePosition.set(worldOriginScreenX, worldOriginScreenY);
      }
    }
  }

  /**
   * Incrementally synchronizes persistent board elements onto the GPU scene graph.
   * Never clears/rebuilds the full scene:
   * - Removes & destroys display objects for deleted/hidden/missing IDs.
   * - Updates only IDs present in `dirtyIds` (reusing transforms if geometry unchanged).
   * - Toggles `.visible` from `visibleIds` (or sets all visible if `visibleIds === null`).
   */
  public syncElements(
    elements: Map<string, CanvasElement>,
    dirtyIds: Set<string>,
    visibleIds: Set<string> | null
  ): void {
    if (!this.isInitialized || this.isDestroyed) return;

    // 1. Clean up removed / deleted / hidden objects
    if (dirtyIds.size > 0) {
      for (const id of dirtyIds) {
        const el = elements.get(id);
        if (!el || el.deleted || el.hidden) {
          this.removeDisplayObject(id);
          continue;
        }
        this.upsertDisplayObject(el, elements);
      }
    }

    // Defensive prune in case an element vanished via full replacement without dirtyIds
    if (this.displayObjects.size > elements.size) {
      for (const existingId of this.displayObjects.keys()) {
        const el = elements.get(existingId);
        if (!el || el.deleted || el.hidden) {
          this.removeDisplayObject(existingId);
        }
      }
    }

    // 2. Viewport culling visibility toggle (zero object allocations)
    for (const [id, container] of this.displayObjects) {
      container.visible = visibleIds === null ? true : visibleIds.has(id);
    }
  }

  private removeDisplayObject(id: string): void {
    const existing = this.displayObjects.get(id);
    if (existing) {
      if (existing.parent === this.worldContainer) {
        this.worldContainer.removeChild(existing);
      }
      existing.destroy({ children: true });
      this.displayObjects.delete(id);
    }
    this.entryMeta.delete(id);
  }

  private upsertDisplayObject(el: CanvasElement, allElements: Map<string, CanvasElement>): void {
    if (el.type === 'connector') {
      const fromEl = el.fromId ? allElements.get(el.fromId) : undefined;
      const toEl = el.toId ? allElements.get(el.toId) : undefined;
      if (!fromEl || !toEl || fromEl.deleted || toEl.deleted || fromEl.hidden || toEl.hidden) {
        this.removeDisplayObject(el.id);
        return;
      }

      const sig = this.computeConnectorSignature(el, fromEl, toEl);
      let container = this.displayObjects.get(el.id);
      const prevMeta = this.entryMeta.get(el.id);

      if (!container) {
        container = new Container();
        container.label = el.id;
        this.worldContainer.addChild(container);
        this.displayObjects.set(el.id, container);
      }

      container.zIndex = CONNECTOR_Z_BASE + (el.zIndex || 0);
      container.alpha = el.opacity !== undefined ? el.opacity : 1;
      this.textElementIds.delete(el.id);

      if (!prevMeta || prevMeta.visualSignature !== sig) {
        this.clearContainerChildren(container);
        this.buildConnectorChildren(container, el, fromEl, toEl);
        this.entryMeta.set(el.id, { visualSignature: sig });
      }
      return;
    }

    const sig = this.computeElementVisualSignature(el);
    let container = this.displayObjects.get(el.id);
    const prevMeta = this.entryMeta.get(el.id);

    if (!container) {
      container = new Container();
      container.label = el.id;
      this.worldContainer.addChild(container);
      this.displayObjects.set(el.id, container);
    }

    // Apply transform directly (cheap fast path when only x/y/rotation/zIndex change)
    if (el.type === 'frame') {
      container.pivot.set(0, 0);
      container.position.set(el.x, el.y);
      container.angle = 0;
      container.zIndex = FRAME_Z_BASE + (el.zIndex || 0);
      container.alpha = el.opacity !== undefined ? el.opacity : 1;
    } else {
      const hw = el.width * 0.5;
      const hh = el.height * 0.5;
      container.pivot.set(hw, hh);
      container.position.set(el.x + hw, el.y + hh);
      container.angle = el.rotation || 0;
      container.zIndex = SHAPE_Z_BASE + (el.zIndex || 0);
      container.alpha = el.opacity !== undefined ? el.opacity : 1;
    }

    if (el.type === 'text') this.textElementIds.add(el.id);
    else this.textElementIds.delete(el.id);

    if (!prevMeta || prevMeta.visualSignature !== sig) {
      this.clearContainerChildren(container);
      if (el.type === 'frame') {
        this.buildFrameChildren(container, el);
      } else {
        this.buildElementChildren(container, el);
      }
      this.entryMeta.set(el.id, { visualSignature: sig });
    }
  }

  private clearContainerChildren(container: Container): void {
    const removed = container.removeChildren();
    for (let i = 0; i < removed.length; i++) {
      removed[i].destroy({ children: true });
    }
  }

  private computeElementVisualSignature(el: CanvasElement): string {
    const texLoaded = el.type === 'image' && el.imageUrl ? (this.textureCache.has(el.imageUrl) ? 1 : 0) : 0;
    const taskSig = el.task ? `${el.task.status}|${el.task.priority}` : '';
    const commentsSig = el.comments ? el.comments.length : 0;
    let reactionsSig = '';
    if (el.reactions) {
      for (const [emoji, users] of Object.entries(el.reactions)) {
        if (users.length > 0) reactionsSig += `${emoji}:${users.length};`;
      }
    }
    return [
      el.type,
      el.width,
      el.height,
      el.color,
      el.text,
      el.borderStyle || '',
      el.borderWidth || 0,
      el.borderColor || '',
      el.fontSize || 14,
      el.fontFamily || '',
      el.textAlign || 'left',
      el.imageUrl || '',
      texLoaded,
      el.type === 'text' ? this.currentTheme : '',
      el.locked ? 1 : 0,
      taskSig,
      commentsSig,
      reactionsSig
    ].join('\x1f');
  }

  private computeConnectorSignature(conn: CanvasElement, fromEl: CanvasElement, toEl: CanvasElement): string {
    return [
      fromEl.x,
      fromEl.y,
      fromEl.width,
      fromEl.height,
      toEl.x,
      toEl.y,
      toEl.width,
      toEl.height,
      conn.color || '',
      conn.connectorType || 'straight',
      conn.connectorStyle || 'solid',
      conn.connectorLabel || '',
      conn.arrowStart ? 1 : 0,
      conn.arrowEnd === false ? 0 : 1
    ].join('\x1f');
  }

  private buildFrameChildren(container: Container, el: CanvasElement): void {
    const g = new Graphics();
    g.rect(0, 0, el.width, el.height).fill({ color: '#1e293b', alpha: 0.25 });

    // Dashed perimeter matching Canvas 2D [8, 6]
    this.strokeDashedRect(g, 0, 0, el.width, el.height, 8, 6);
    g.stroke({ width: 1.5, color: '#94a3b8', alpha: 0.4 });

    const tagTitle = el.text || 'Presentation Frame';
    const tagText = new Text({
      text: tagTitle,
      resolution: this.textResolution,
      style: {
        fontFamily: 'system-ui, sans-serif',
        fontSize: 11,
        fontWeight: '600',
        fill: '#ffffff'
      }
    });
    const tagH = 22;
    const tagW = Math.ceil(tagText.width) + 16;

    // Header tag rounded top corners above frame top edge
    g.moveTo(4, -tagH)
      .lineTo(tagW - 4, -tagH)
      .quadraticCurveTo(tagW, -tagH, tagW, -tagH + 4)
      .lineTo(tagW, 0)
      .lineTo(0, 0)
      .lineTo(0, -tagH + 4)
      .quadraticCurveTo(0, -tagH, 4, -tagH)
      .fill({ color: '#334155', alpha: 1 });

    tagText.position.set(8, -tagH * 0.5);
    tagText.anchor.set(0, 0.5);

    container.addChild(g, tagText);
  }

  private buildElementChildren(container: Container, el: CanvasElement): void {
    const g = new Graphics();
    const w = el.width;
    const h = el.height;
    const strokeWidth = el.borderWidth || (el.borderColor || el.borderStyle === 'dashed' ? 2 : 1);
    const strokeColor = el.borderColor || 'rgba(0,0,0,0.22)';
    const isDashed = el.borderStyle === 'dashed';
    const hasBorder = el.borderStyle !== 'none';

    if (el.type === 'circle') {
      const radius = w * 0.5;
      g.circle(radius, radius, radius).fill(el.color || '#fef08a');
      if (hasBorder) {
        if (isDashed) {
          this.strokeDashedCircle(g, radius, radius, radius, 6, 4);
        }
        g.stroke({ width: strokeWidth, color: strokeColor });
      }
      container.addChild(g);

      if (el.text && w >= 24) {
        const textObj = this.createWrappedText(el.text, 8, radius - 10, Math.max(10, w - 16), Math.max(16, h), el);
        if (textObj) container.addChild(textObj);
      }
    } else if (el.type === 'image' && el.imageUrl) {
      const tex = this.getOrLoadTexture(el.imageUrl, el.id);
      if (tex && tex.width > 0 && tex.height > 0) {
        g.roundRect(0, 0, w, h, 6).fill('#1e293b');
        container.addChild(g);

        const scale = Math.min(w / tex.width, h / tex.height);
        const drawW = tex.width * scale;
        const drawH = tex.height * scale;
        const sprite = new Sprite(tex);
        sprite.width = drawW;
        sprite.height = drawH;
        sprite.position.set((w - drawW) * 0.5, (h - drawH) * 0.5);

        const maskG = new Graphics();
        maskG.roundRect(0, 0, w, h, 6).fill(0xffffff);
        sprite.mask = maskG;

        container.addChild(maskG, sprite);

        if (hasBorder) {
          const borderG = new Graphics();
          borderG.roundRect(0, 0, w, h, 6).stroke({ width: strokeWidth, color: strokeColor });
          container.addChild(borderG);
        }
      } else {
        g.roundRect(0, 0, w, h, 6).fill('#1e293b');
        if (hasBorder) {
          g.stroke({ width: strokeWidth, color: strokeColor });
        }
        container.addChild(g);

        const loadingLabel = new Text({
          text: this.failedUrls.has(el.imageUrl) ? 'Image unavailable' : 'Loading image...',
          resolution: this.textResolution,
          style: {
            fontFamily: 'system-ui, sans-serif',
            fontSize: 12,
            fill: '#94a3b8'
          }
        });
        loadingLabel.position.set(12, 12);
        container.addChild(loadingLabel);
      }
    } else if (el.type === 'text') {
      g.rect(0, 0, w, h).fill({ color: '#ffffff', alpha: 0.03 });
      container.addChild(g);

      if (el.text && w >= 18) {
        const textObj = this.createWrappedText(el.text, 4, 4, Math.max(10, w - 8), Math.max(12, h - 8), el);
        if (textObj) container.addChild(textObj);
      }
    } else {
      const radius = w < 30 ? 3 : 8;
      // Fast 2px drop shadow matching Canvas 2D offset
      g.rect(2, 3, w, h).fill({ color: '#000000', alpha: 0.25 });
      g.roundRect(0, 0, w, h, radius).fill(el.color || '#fef08a');
      if (hasBorder) {
        if (isDashed) {
          this.strokeDashedRect(g, 0, 0, w, h, 6, 4);
        } else {
          g.roundRect(0, 0, w, h, radius);
        }
        g.stroke({ width: strokeWidth, color: strokeColor });
      }
      container.addChild(g);

      if (el.text && w >= 28 && h >= 18) {
        const textPadding = 14;
        const textObj = this.createWrappedText(
          el.text,
          textPadding,
          textPadding,
          Math.max(10, w - textPadding * 2),
          Math.max(12, h - textPadding * 2),
          el
        );
        if (textObj) container.addChild(textObj);
      }
    }

    if (w >= 40) {
      this.appendElementBadges(container, el);
    }
  }

  private createWrappedText(
    rawText: string,
    x: number,
    y: number,
    maxWidth: number,
    maxHeight: number,
    el: CanvasElement
  ): Text | null {
    if (!rawText || maxWidth <= 10 || maxHeight <= 10) return null;
    const fontSize = Math.max(8, Math.min(96, el.fontSize || 14));
    const fontFamily = el.fontFamily || 'system-ui, -apple-system, sans-serif';
    const align = el.textAlign || 'left';
    const lineHeight = fontSize * 1.35;

    const textObj = new Text({
      text: rawText,
      resolution: this.textResolution,
      style: {
        fontFamily,
        fontSize,
        fontWeight: '600',
        fill: el.type === 'text' ? (this.currentTheme === 'dark' ? '#ededef' : '#141518') : '#0f172a',
        align,
        lineHeight,
        wordWrap: true,
        wordWrapWidth: maxWidth,
        breakWords: true
      }
    });

    // Enforce vertical overflow ellipsis matching Canvas 2D height budget
    if (textObj.height > maxHeight + lineHeight * 0.25) {
      const words = rawText.split(/\s+/);
      let lo = 1;
      let hi = words.length;
      let best = '';
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        textObj.text = words.slice(0, mid).join(' ') + '...';
        if (textObj.height <= maxHeight + 2) {
          best = textObj.text;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      textObj.text = best || '...';
    }

    if (align === 'center') {
      textObj.anchor.set(0.5, 0);
      textObj.position.set(x + maxWidth * 0.5, y);
    } else if (align === 'right') {
      textObj.anchor.set(1, 0);
      textObj.position.set(x + maxWidth, y);
    } else {
      textObj.anchor.set(0, 0);
      textObj.position.set(x, y);
    }

    return textObj;
  }

  private appendElementBadges(container: Container, el: CanvasElement): void {
    const w = el.width;
    const h = el.height;
    const bg = new Graphics();
    let hasBg = false;

    if (el.locked) {
      hasBg = true;
      bg.roundRect(w - 24, 6, 18, 18, 4).fill({ color: '#0f172a', alpha: 0.7 });
      const lockText = new Text({
        text: '🔒',
        resolution: this.textResolution,
        style: { fontFamily: 'system-ui', fontSize: 11, fill: '#f8fafc' }
      });
      lockText.position.set(w - 22, 8);
      container.addChild(bg, lockText);
    }

    if (el.task) {
      if (!hasBg) {
        hasBg = true;
        container.addChild(bg);
      }
      const statusColor = TASK_STATUS_COLORS[el.task.status] || '#3b82f6';
      const label = `${el.task.status.toUpperCase()} • ${el.task.priority}`;
      const taskText = new Text({
        text: label,
        resolution: this.textResolution,
        style: { fontFamily: 'system-ui', fontSize: 9, fontWeight: 'bold', fill: '#ffffff' }
      });
      const pillW = Math.ceil(taskText.width) + 12;
      const taskH = 18;
      bg.roundRect(6, 6, pillW, taskH, 4).fill(statusColor);
      taskText.anchor.set(0, 0.5);
      taskText.position.set(12, 6 + taskH * 0.5);
      container.addChild(taskText);
    }

    if (el.comments && el.comments.length > 0) {
      if (!hasBg) {
        hasBg = true;
        container.addChild(bg);
      }
      bg.roundRect(w - 26, -10, 22, 16, 8).fill('#2563eb');
      const countText = new Text({
        text: `💬${el.comments.length}`,
        resolution: this.textResolution,
        style: { fontFamily: 'system-ui', fontSize: 9, fontWeight: 'bold', fill: '#ffffff' }
      });
      countText.anchor.set(0, 0.5);
      countText.position.set(w - 24, -2);
      container.addChild(countText);
    }

    if (el.reactions && Object.keys(el.reactions).length > 0) {
      let offsetRx = 6;
      const rY = h - 20;
      for (const [emoji, users] of Object.entries(el.reactions)) {
        if (users.length === 0) continue;
        if (!hasBg) {
          hasBg = true;
          container.addChild(bg);
        }
        const label = `${emoji} ${users.length}`;
        const rText = new Text({
          text: label,
          resolution: this.textResolution,
          style: { fontFamily: 'system-ui', fontSize: 10, fill: '#0f172a' }
        });
        const rw = Math.ceil(rText.width) + 8;
        bg.roundRect(offsetRx, rY, rw, 16, 8).fill({ color: '#ffffff', alpha: 0.85 });
        rText.position.set(offsetRx + 4, rY + 2);
        container.addChild(rText);
        offsetRx += rw + 4;
      }
    }
  }

  private buildConnectorChildren(
    container: Container,
    conn: CanvasElement,
    fromEl: CanvasElement,
    toEl: CanvasElement
  ): void {
    const fromCx = fromEl.x + fromEl.width * 0.5;
    const fromCy = fromEl.y + fromEl.height * 0.5;
    const toCx = toEl.x + toEl.width * 0.5;
    const toCy = toEl.y + toEl.height * 0.5;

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

    const g = new Graphics();
    const color = conn.color || '#60a5fa';
    const lineWidth = 2.5;
    const type = conn.connectorType || 'straight';
    const style = conn.connectorStyle || 'solid';

    let midX = (fromX + toX) * 0.5;
    let midY = (fromY + toY) * 0.5;
    let endAngle = Math.atan2(toY - fromY, toX - fromX);
    let startAngle = endAngle + Math.PI;

    if (style === 'dashed' || style === 'dotted') {
      const dashLen = style === 'dashed' ? 8 : 3;
      const gapLen = style === 'dashed' ? 6 : 4;
      let pts: number[];
      if (type === 'elbow') {
        pts = [fromX, fromY, midX, fromY, midX, toY, toX, toY];
        endAngle = Math.atan2(0, toX - midX || 1);
        startAngle = Math.atan2(0, fromX - midX || -1);
      } else if (type === 'curved') {
        const dx = Math.max(40, Math.abs(toX - fromX) * 0.5);
        const dir = toX >= fromX ? 1 : -1;
        const cp1x = fromX + dx * dir;
        const cp1y = fromY;
        const cp2x = toX - dx * dir;
        const cp2y = toY;
        pts = this.sampleCubicBezier(fromX, fromY, cp1x, cp1y, cp2x, cp2y, toX, toY, 24);
        midX = (fromX + cp1x + cp2x + toX) * 0.25;
        midY = (fromY + cp1y + cp2y + toY) * 0.25;
        endAngle = Math.atan2(toY - cp2y, toX - cp2x);
        startAngle = Math.atan2(fromY - cp1y, fromX - cp1x);
      } else {
        pts = [fromX, fromY, toX, toY];
      }
      this.strokeDashedPolyline(g, pts, dashLen, gapLen);
      g.stroke({ width: lineWidth, color });
    } else {
      g.moveTo(fromX, fromY);
      if (type === 'elbow') {
        g.lineTo(midX, fromY);
        g.lineTo(midX, toY);
        g.lineTo(toX, toY);
        endAngle = Math.atan2(0, toX - midX || 1);
        startAngle = Math.atan2(0, fromX - midX || -1);
      } else if (type === 'curved') {
        const dx = Math.max(40, Math.abs(toX - fromX) * 0.5);
        const dir = toX >= fromX ? 1 : -1;
        const cp1x = fromX + dx * dir;
        const cp1y = fromY;
        const cp2x = toX - dx * dir;
        const cp2y = toY;
        g.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, toX, toY);
        midX = (fromX + cp1x + cp2x + toX) * 0.25;
        midY = (fromY + cp1y + cp2y + toY) * 0.25;
        endAngle = Math.atan2(toY - cp2y, toX - cp2x);
        startAngle = Math.atan2(fromY - cp1y, fromX - cp1x);
      } else {
        g.lineTo(toX, toY);
      }
      g.stroke({ width: lineWidth, color });
    }

    const arrowLen = 12;
    if (conn.arrowEnd !== false) {
      g.moveTo(toX, toY)
        .lineTo(toX - arrowLen * Math.cos(endAngle - Math.PI / 6), toY - arrowLen * Math.sin(endAngle - Math.PI / 6))
        .lineTo(toX - arrowLen * Math.cos(endAngle + Math.PI / 6), toY - arrowLen * Math.sin(endAngle + Math.PI / 6))
        .closePath()
        .fill(color);
    }

    if (conn.arrowStart) {
      g.moveTo(fromX, fromY)
        .lineTo(
          fromX - arrowLen * Math.cos(startAngle - Math.PI / 6),
          fromY - arrowLen * Math.sin(startAngle - Math.PI / 6)
        )
        .lineTo(
          fromX - arrowLen * Math.cos(startAngle + Math.PI / 6),
          fromY - arrowLen * Math.sin(startAngle + Math.PI / 6)
        )
        .closePath()
        .fill(color);
    }

    container.addChild(g);

    if (conn.connectorLabel) {
      const labelText = new Text({
        text: conn.connectorLabel,
        resolution: this.textResolution,
        style: {
          fontFamily: 'system-ui, sans-serif',
          fontSize: 11,
          fontWeight: '600',
          fill: '#f8fafc'
        }
      });
      const labelW = Math.ceil(labelText.width) + 12;
      g.roundRect(midX - labelW * 0.5, midY - 10, labelW, 20, 4)
        .fill('#1e293b')
        .stroke({ width: 1.5, color: '#475569' });
      labelText.anchor.set(0.5, 0.5);
      labelText.position.set(midX, midY);
      container.addChild(labelText);
    }
  }

  private sampleCubicBezier(
    x0: number,
    y0: number,
    cx1: number,
    cy1: number,
    cx2: number,
    cy2: number,
    x1: number,
    y1: number,
    segments: number
  ): number[] {
    const pts: number[] = [x0, y0];
    for (let i = 1; i <= segments; i++) {
      const t = i / segments;
      const mt = 1 - t;
      const mt2 = mt * mt;
      const t2 = t * t;
      const x = mt2 * mt * x0 + 3 * mt2 * t * cx1 + 3 * mt * t2 * cx2 + t2 * t * x1;
      const y = mt2 * mt * y0 + 3 * mt2 * t * cy1 + 3 * mt * t2 * cy2 + t2 * t * y1;
      pts.push(x, y);
    }
    return pts;
  }

  private strokeDashedRect(
    g: Graphics,
    x: number,
    y: number,
    w: number,
    h: number,
    dash: number,
    gap: number
  ): void {
    this.strokeDashedPolyline(g, [x, y, x + w, y, x + w, y + h, x, y + h, x, y], dash, gap);
  }

  private strokeDashedCircle(
    g: Graphics,
    cx: number,
    cy: number,
    r: number,
    dash: number,
    gap: number
  ): void {
    const steps = Math.max(24, Math.min(72, Math.round((2 * Math.PI * r) / 8)));
    const pts: number[] = [];
    for (let i = 0; i <= steps; i++) {
      const theta = (i / steps) * Math.PI * 2;
      pts.push(cx + Math.cos(theta) * r, cy + Math.sin(theta) * r);
    }
    this.strokeDashedPolyline(g, pts, dash, gap);
  }

  private strokeDashedPolyline(g: Graphics, pts: number[], dash: number, gap: number): void {
    let drawing = true;
    let remaining = dash;
    for (let i = 2; i < pts.length; i += 2) {
      let x0 = pts[i - 2];
      let y0 = pts[i - 1];
      const x1 = pts[i];
      const y1 = pts[i + 1];
      let segLen = Math.hypot(x1 - x0, y1 - y0);
      if (segLen <= 0.0001) continue;
      const ux = (x1 - x0) / segLen;
      const uy = (y1 - y0) / segLen;

      while (segLen > 0.0001) {
        const step = Math.min(segLen, remaining);
        const nx = x0 + ux * step;
        const ny = y0 + uy * step;
        if (drawing) {
          g.moveTo(x0, y0).lineTo(nx, ny);
        }
        x0 = nx;
        y0 = ny;
        segLen -= step;
        remaining -= step;
        if (remaining <= 0.0001) {
          drawing = !drawing;
          remaining = drawing ? dash : gap;
        }
      }
    }
  }

  private getOrLoadTexture(url: string, elementId: string): Texture | null {
    const safeUrl = sanitizeImageUrl(url, {
      allowBlob: true,
      baseOrigin: typeof window !== 'undefined' ? window.location.origin : 'http://localhost'
    });
    if (!safeUrl) {
      this.failedUrls.add(url);
      return null;
    }

    const cached = this.textureCache.get(url);
    if (cached) return cached;

    let waiters = this.pendingElementsByUrl.get(url);
    if (!waiters) {
      waiters = new Set<string>();
      this.pendingElementsByUrl.set(url, waiters);
    }
    waiters.add(elementId);

    if (this.loadingUrls.has(url) || this.failedUrls.has(url)) {
      return null;
    }

    this.loadingUrls.add(url);
    const img = new Image();
    if (!safeUrl.startsWith('/') && !safeUrl.startsWith('blob:')) {
      img.crossOrigin = 'anonymous';
    }
    img.onload = () => {
      this.loadingUrls.delete(url);
      if (this.isDestroyed) return;
      if (img.naturalWidth > 0) {
        const texture = Texture.from(img);
        this.textureCache.set(url, texture);
      } else {
        this.failedUrls.add(url);
      }
      const waitingIds = this.pendingElementsByUrl.get(url);
      this.pendingElementsByUrl.delete(url);
      if (waitingIds && waitingIds.size > 0) {
        this.onTextureReadyCallback?.(Array.from(waitingIds));
      }
    };
    img.onerror = () => {
      this.loadingUrls.delete(url);
      this.failedUrls.add(url);
      const waitingIds = this.pendingElementsByUrl.get(url);
      this.pendingElementsByUrl.delete(url);
      if (waitingIds && waitingIds.size > 0) {
        this.onTextureReadyCallback?.(Array.from(waitingIds));
      }
    };
    img.src = safeUrl;
    return null;
  }

  public render(): void {
    if (!this.isInitialized || this.isDestroyed || this.isContextLost || !this.app) return;
    this.app.render();
  }

  public isReady(): boolean {
    return this.isInitialized && !this.isDestroyed && !this.isContextLost;
  }

  public invalidateAll(): void {
    this.entryMeta.clear();
  }

  public destroy(): void {
    this.unsubscribeTheme?.();
    this.unsubscribeTheme = null;
    this.textElementIds.clear();
    this.isDestroyed = true;
    this.isInitialized = false;

    for (const container of this.displayObjects.values()) {
      container.destroy({ children: true });
    }
    this.displayObjects.clear();
    this.entryMeta.clear();

    for (const tex of this.textureCache.values()) {
      tex.destroy(true);
    }
    this.textureCache.clear();
    this.loadingUrls.clear();
    this.failedUrls.clear();
    this.pendingElementsByUrl.clear();

    if (this.dotGridSprite) {
      this.dotGridSprite.destroy();
      this.dotGridSprite = null;
    }
    if (this.dotGridTexture) {
      this.dotGridTexture.destroy(true);
      this.dotGridTexture = null;
    }

    if (this.canvas) {
      this.canvas.removeEventListener('webglcontextlost', this.boundContextLost);
      this.canvas.removeEventListener('webglcontextrestored', this.boundContextRestored);
    }
    if (this.app) {
      this.app.destroy(false, { children: true });
      this.app = null;
    }
    this.canvas = null;
  }
}
