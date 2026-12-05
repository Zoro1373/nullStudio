import { getTheme } from '../utils/theme';
import { sanitizeImageUrl } from '../utils/sanitize';
import { getConnectorAnchors, type WorldToScreenFn } from './hitTesting';
import type { CanvasElement, UserPresence } from '../types/canvas';

export interface SmartGuide {
  type: 'x' | 'y';
  pos: number;
  start: number;
  end: number;
}

export interface DotPatternState {
  canvas: HTMLCanvasElement | null;
  pattern: CanvasPattern | null;
  step: number;
}

export interface MinimapCacheState {
  canvas: HTMLCanvasElement | null;
  dirty: boolean;
  lastBuildAt: number;
}

export interface Canvas2DRenderContext {
  ctx: CanvasRenderingContext2D;
  camera: { x: number; y: number; zoom: number };
  worldToScreen: WorldToScreenFn;
  selectedIds: Set<string>;
  elements: Map<string, CanvasElement>;
  cullingEnabled: boolean;
  imageCache: Map<string, HTMLImageElement>;
  textLayoutCache: Map<string, { lines: string[]; truncated: boolean }>;
  peerNameWidthCache: Map<string, number>;
}

/**
 * Renders the emerald glow pulse highlight around a recently synced/flashed element.
 */
export function drawFlashHighlightOverlay(rc: Canvas2DRenderContext, el: CanvasElement): void {
  const { ctx, camera, worldToScreen } = rc;
  const s = worldToScreen(el.x, el.y);
  const sw = el.width * camera.zoom;
  const sh = el.height * camera.zoom;
  ctx.save();
  if (el.rotation) {
    const cx = s.x + sw / 2;
    const cy = s.y + sh / 2;
    ctx.translate(cx, cy);
    ctx.rotate((el.rotation * Math.PI) / 180);
    ctx.translate(-cx, -cy);
  }
  ctx.strokeStyle = '#10b981';
  ctx.lineWidth = 2.5;
  ctx.shadowColor = '#10b981';
  ctx.shadowBlur = 16;
  if (el.type === 'circle') {
    const r = sw / 2;
    ctx.beginPath();
    ctx.arc(s.x + r, s.y + r, r, 0, Math.PI * 2);
    ctx.stroke();
  } else {
    const radius = sw < 30 ? 3 : 8;
    ctx.beginPath();
    ctx.roundRect(s.x, s.y, sw, sh, radius);
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Draws the repeating background dot grid using an offscreen pattern tile cache.
 */
export function drawDotGridOverlay(
  rc: Canvas2DRenderContext,
  width: number,
  height: number,
  patternState: DotPatternState
): void {
  const { ctx, camera, worldToScreen } = rc;
  const zoom = camera.zoom;
  const step = 32 * zoom;
  if (step < 8) return;

  const quantStep = Math.round(step * 4) / 4;
  if (!patternState.canvas || patternState.step !== quantStep) {
    patternState.step = quantStep;
    const tileSize = Math.max(8, Math.round(quantStep));
    if (!patternState.canvas) {
      patternState.canvas = document.createElement('canvas');
    }
    patternState.canvas.width = tileSize;
    patternState.canvas.height = tileSize;
    const pctx = patternState.canvas.getContext('2d');
    if (pctx) {
      pctx.clearRect(0, 0, tileSize, tileSize);
      pctx.fillStyle = getTheme() === 'dark' ? 'rgba(232, 231, 239, 0.11)' : 'rgba(20, 19, 26, 0.12)';
      const r = Math.max(1, 1.15 * zoom);
      pctx.beginPath();
      pctx.arc(r + 1, r + 1, r, 0, Math.PI * 2);
      pctx.fill();
      patternState.pattern = ctx.createPattern(patternState.canvas, 'repeat');
    }
  }

  if (patternState.pattern && patternState.canvas) {
    const start = worldToScreen(0, 0);
    const tileSize = patternState.canvas.width;
    const offsetX = ((start.x % tileSize) + tileSize) % tileSize;
    const offsetY = ((start.y % tileSize) + tileSize) % tileSize;

    ctx.save();
    ctx.translate(offsetX, offsetY);
    ctx.fillStyle = patternState.pattern;
    ctx.fillRect(-offsetX, -offsetY, width + tileSize, height + tileSize);
    ctx.restore();
  }
}

/**
 * Draws a presentation frame backdrop and title pill in Canvas 2D fallback mode.
 */
export function drawFrameOverlay(rc: Canvas2DRenderContext, el: CanvasElement): void {
  const { ctx, camera, worldToScreen, selectedIds } = rc;
  const s = worldToScreen(el.x, el.y);
  const sw = el.width * camera.zoom;
  const sh = el.height * camera.zoom;
  const isSelected = selectedIds.has(el.id);

  ctx.save();
  ctx.fillStyle = 'rgba(30, 41, 59, 0.25)';
  ctx.fillRect(s.x, s.y, sw, sh);

  ctx.strokeStyle = isSelected ? '#3b82f6' : 'rgba(148, 163, 184, 0.4)';
  ctx.lineWidth = isSelected ? 2 : 1.5;
  ctx.setLineDash([8, 6]);
  ctx.strokeRect(s.x, s.y, sw, sh);
  ctx.setLineDash([]);

  const tagH = Math.max(18, 22 * camera.zoom);
  const tagTitle = el.text || 'Presentation Frame';
  ctx.font = `600 ${Math.max(10, 11 * camera.zoom)}px system-ui, sans-serif`;
  const tagW = ctx.measureText(tagTitle).width + 16;

  ctx.fillStyle = isSelected ? '#3b82f6' : '#334155';
  ctx.beginPath();
  ctx.roundRect(s.x, s.y - tagH, tagW, tagH, [4, 4, 0, 0]);
  ctx.fill();

  ctx.fillStyle = '#ffffff';
  ctx.textBaseline = 'middle';
  ctx.fillText(tagTitle, s.x + 8, s.y - tagH / 2);

  ctx.restore();
}

/**
 * Renders an element's wrapped text using cached line layout calculations.
 */
export function drawElementTextOverlay(
  rc: Canvas2DRenderContext,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  maxHeight: number,
  el?: CanvasElement
): void {
  const { ctx, camera, textLayoutCache } = rc;
  if (!text || maxWidth <= 10 || maxHeight <= 10) return;
  const baseSize = el?.fontSize || 14;
  const fontSize = Math.max(8, Math.min(28, Math.round(baseSize * camera.zoom * 2) / 2));
  if (fontSize < 8) return;

  const fontFamily = el?.fontFamily || 'system-ui, -apple-system, sans-serif';
  ctx.font = `600 ${fontSize}px ${fontFamily}`;
  ctx.fillStyle = '#0f172a';
  ctx.textBaseline = 'top';

  const lineHeight = fontSize * 1.35;
  const cacheKey = `${el?.id || ''}|${text}|${Math.round(maxWidth)}|${Math.round(maxHeight)}|${fontSize}`;
  let layout = textLayoutCache.get(cacheKey);

  if (!layout) {
    if (textLayoutCache.size > 4000) {
      textLayoutCache.clear();
    }
    const words = text.split(/\s+/);
    const lines: string[] = [];
    let line = '';
    let currentY = 0;
    let truncated = false;

    for (let n = 0; n < words.length; n++) {
      const testLine = line + words[n] + ' ';
      if (ctx.measureText(testLine).width > maxWidth && n > 0) {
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
    textLayoutCache.set(cacheKey, layout);
  }

  let drawY = y;
  for (let i = 0; i < layout.lines.length; i++) {
    ctx.fillText(layout.lines[i], x, drawY);
    drawY += lineHeight;
  }
}

/**
 * Draws lock, task status, comment count, and emoji reaction badges on an element.
 */
export function drawElementBadgesOverlay(
  rc: Canvas2DRenderContext,
  el: CanvasElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number
): void {
  const { ctx, camera } = rc;
  const zoom = camera.zoom;

  if (el.locked) {
    ctx.fillStyle = 'rgba(15, 23, 42, 0.7)';
    ctx.beginPath();
    ctx.roundRect(sx + sw - 24, sy + 6, 18, 18, 4);
    ctx.fill();
    ctx.fillStyle = '#f8fafc';
    ctx.font = '11px system-ui';
    ctx.fillText('🔒', sx + sw - 22, sy + 18);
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

    ctx.font = `bold ${Math.max(8, 9 * zoom)}px system-ui`;
    const pillW = ctx.measureText(label).width + 12;

    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.roundRect(sx + 6, sy + 6, pillW, taskH, 4);
    ctx.fill();

    ctx.fillStyle = '#ffffff';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, sx + 12, sy + 6 + taskH / 2);
  }

  if (el.comments && el.comments.length > 0) {
    const count = el.comments.length;
    ctx.fillStyle = '#2563eb';
    ctx.beginPath();
    ctx.roundRect(sx + sw - 26, sy - 10, 22, 16, 8);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 9px system-ui';
    ctx.textBaseline = 'middle';
    ctx.fillText(`💬${count}`, sx + sw - 24, sy - 2);
  }

  if (el.reactions && Object.keys(el.reactions).length > 0) {
    let offsetRx = sx + 6;
    const rY = sy + sh - Math.max(18, 20 * zoom);
    Object.entries(el.reactions).forEach(([emoji, users]) => {
      if (users.length === 0) return;
      const text = `${emoji} ${users.length}`;
      ctx.font = '10px system-ui';
      const rw = ctx.measureText(text).width + 8;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
      ctx.beginPath();
      ctx.roundRect(offsetRx, rY, rw, 16, 8);
      ctx.fill();
      ctx.fillStyle = '#0f172a';
      ctx.fillText(text, offsetRx + 4, rY + 12);
      offsetRx += rw + 4;
    });
  }
}

/**
 * Renders the interactive `#dc2626` conflict banner and one-click restore pill above an element.
 */
export function drawConflictBadgeOverlay(
  rc: Canvas2DRenderContext,
  el: CanvasElement,
  sx: number,
  sy: number,
  sw: number
): void {
  if (!el.conflict) return;
  const { ctx, camera } = rc;
  const zoom = camera.zoom;
  const badgeH = Math.max(22, 26 * zoom);
  const badgeW = Math.max(210, sw);
  const badgeY = sy - badgeH - 6;

  ctx.save();
  ctx.fillStyle = '#dc2626';
  ctx.beginPath();
  ctx.roundRect(sx, badgeY, badgeW, badgeH, 6);
  ctx.fill();

  ctx.fillStyle = '#ffffff';
  ctx.font = `bold ${Math.max(9, 11 * zoom)}px system-ui, sans-serif`;
  ctx.textBaseline = 'middle';
  const msg = `Conflict: ${el.conflict.field} (${el.conflict.winning})`;
  ctx.fillText(msg, sx + 8, badgeY + badgeH / 2);

  const btnW = Math.max(76, 82 * zoom);
  const btnH = badgeH - 6;
  const btnX = sx + badgeW - btnW - 4;
  const btnY = badgeY + 3;

  ctx.fillStyle = 'rgba(255, 255, 255, 0.28)';
  ctx.beginPath();
  ctx.roundRect(btnX, btnY, btnW, btnH, 4);
  ctx.fill();

  ctx.fillStyle = '#ffffff';
  ctx.font = `600 ${Math.max(8, 10 * zoom)}px system-ui, sans-serif`;
  ctx.fillText(`Keep: ${el.conflict.losing}`, btnX + 6, btnY + btnH / 2);
  ctx.restore();
}

/**
 * Draws a single shape, sticky note, text node, or image element in Canvas 2D fallback mode.
 */
export function drawCanvasElementOverlay(
  rc: Canvas2DRenderContext,
  el: CanvasElement,
  nowMs: number = Date.now()
): void {
  const { ctx, camera, worldToScreen, selectedIds, imageCache } = rc;
  const s = worldToScreen(el.x, el.y);
  const sw = el.width * camera.zoom;
  const sh = el.height * camera.zoom;
  const isSelected = selectedIds.has(el.id);
  const isFlashed = Boolean(el.flashUntil && el.flashUntil > nowMs);
  const opacity = el.opacity !== undefined ? el.opacity : 1.0;

  ctx.save();
  if (opacity < 1.0) ctx.globalAlpha = opacity;

  if (el.rotation) {
    const cx = s.x + sw / 2;
    const cy = s.y + sh / 2;
    ctx.translate(cx, cy);
    ctx.rotate((el.rotation * Math.PI) / 180);
    ctx.translate(-cx, -cy);
  }

  if (isFlashed || isSelected) {
    ctx.shadowColor = isFlashed ? '#10b981' : 'rgba(59, 130, 246, 0.45)';
    ctx.shadowBlur = isFlashed ? 18 : 12;
    ctx.shadowOffsetY = 4;
  }

  const strokeWidth = el.borderWidth ? el.borderWidth * camera.zoom : isSelected ? 2.5 : 1;
  const strokeColor = isFlashed ? '#10b981' : isSelected ? '#3b82f6' : el.borderColor || 'rgba(0,0,0,0.22)';
  if (el.borderStyle === 'dashed') {
    ctx.setLineDash([6, 4]);
  }

  if (el.type === 'circle') {
    const radius = sw / 2;
    ctx.beginPath();
    ctx.arc(s.x + radius, s.y + radius, radius, 0, Math.PI * 2);
    ctx.fillStyle = el.color;
    ctx.fill();
    ctx.lineWidth = strokeWidth;
    ctx.strokeStyle = strokeColor;
    ctx.stroke();

    if (sw >= 24) {
      drawElementTextOverlay(rc, el.text, s.x + 8, s.y + radius - 10, sw - 16, sh, el);
    }
  } else if (el.type === 'image' && el.imageUrl) {
    const safeUrl = sanitizeImageUrl(el.imageUrl, {
      allowBlob: true,
      baseOrigin: typeof window !== 'undefined' ? window.location.origin : 'http://localhost'
    });
    let img = safeUrl ? imageCache.get(safeUrl) : undefined;
    if (safeUrl && !img) {
      img = new Image();
      img.src = safeUrl;
      imageCache.set(safeUrl, img);
    }
    ctx.beginPath();
    ctx.roundRect(s.x, s.y, sw, sh, 6);
    ctx.clip();
    if (img && img.complete && img.naturalWidth > 0) {
      ctx.drawImage(img, s.x, s.y, sw, sh);
    } else {
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(s.x, s.y, sw, sh);
      ctx.fillStyle = '#94a3b8';
      ctx.font = '12px system-ui, sans-serif';
      ctx.fillText(safeUrl ? 'Loading image...' : 'Image unavailable', s.x + 12, s.y + 24);
    }
    ctx.lineWidth = strokeWidth;
    ctx.strokeStyle = strokeColor;
    ctx.stroke();
  } else if (el.type === 'text') {
    ctx.fillStyle = 'rgba(255, 255, 255, 0.03)';
    ctx.fillRect(s.x, s.y, sw, sh);
    if (sw >= 18) {
      drawElementTextOverlay(rc, el.text, s.x + 4, s.y + 4, sw - 8, sh - 8, el);
    }
  } else {
    const radius = sw < 30 ? 3 : 8;
    if (!isSelected && !isFlashed && sw >= 24) {
      ctx.fillStyle = 'rgba(0, 0, 0, 0.25)';
      ctx.fillRect(s.x + 2, s.y + 3, sw, sh);
    }
    if (sw < 35 && !isSelected && !isFlashed) {
      ctx.fillStyle = el.color;
      ctx.fillRect(s.x, s.y, sw, sh);
    } else {
      ctx.beginPath();
      ctx.roundRect(s.x, s.y, sw, sh, radius);
      ctx.fillStyle = el.color;
      ctx.fill();

      ctx.lineWidth = strokeWidth;
      ctx.strokeStyle = strokeColor;
      ctx.stroke();
    }

    if (sw >= 28 && sh >= 18) {
      const textPadding = Math.max(6, 14 * camera.zoom);
      drawElementTextOverlay(rc, el.text, s.x + textPadding, s.y + textPadding, sw - textPadding * 2, sh - textPadding * 2, el);
    }
  }

  if (el.borderStyle === 'dashed') {
    ctx.setLineDash([]);
  }

  if (sw >= 40) {
    drawElementBadgesOverlay(rc, el, s.x, s.y, sw, sh);
  }

  if (el.conflict) {
    drawConflictBadgeOverlay(rc, el, s.x, s.y, sw);
  }

  ctx.restore();
}

/**
 * Draws straight, elbow, or curved Bézier connectors with arrowheads and labels in Canvas 2D mode.
 */
export function drawConnectorOverlay(
  rc: Canvas2DRenderContext,
  conn: CanvasElement,
  viewLeft: number,
  viewTop: number,
  viewRight: number,
  viewBottom: number
): boolean {
  const { ctx, camera, worldToScreen, elements, cullingEnabled } = rc;
  const anchors = getConnectorAnchors(conn, elements);
  if (!anchors) return false;

  if (cullingEnabled) {
    const minX = Math.min(anchors.fromX, anchors.toX);
    const maxX = Math.max(anchors.fromX, anchors.toX);
    const minY = Math.min(anchors.fromY, anchors.toY);
    const maxY = Math.max(anchors.fromY, anchors.toY);
    if (maxX < viewLeft || minX > viewRight || maxY < viewTop || minY > viewBottom) {
      return false;
    }
  }

  const start = worldToScreen(anchors.fromX, anchors.fromY);
  const end = worldToScreen(anchors.toX, anchors.toY);

  ctx.save();
  ctx.strokeStyle = conn.color || '#60a5fa';
  ctx.lineWidth = Math.max(2, 2.5 * camera.zoom);

  if (conn.connectorStyle === 'dashed') {
    ctx.setLineDash([8, 6]);
  } else if (conn.connectorStyle === 'dotted') {
    ctx.setLineDash([3, 4]);
  }

  const type = conn.connectorType || 'straight';
  ctx.beginPath();
  ctx.moveTo(start.x, start.y);

  let midX = (start.x + end.x) / 2;
  let midY = (start.y + end.y) / 2;
  let angle = Math.atan2(end.y - start.y, end.x - start.x);

  if (type === 'elbow') {
    ctx.lineTo(midX, start.y);
    ctx.lineTo(midX, end.y);
    ctx.lineTo(end.x, end.y);
    angle = Math.atan2(0, end.x - midX || 1);
  } else if (type === 'curved') {
    const dx = Math.max(40 * camera.zoom, Math.abs(end.x - start.x) * 0.5);
    const dir = end.x >= start.x ? 1 : -1;
    const cp1 = { x: start.x + dx * dir, y: start.y };
    const cp2 = { x: end.x - dx * dir, y: end.y };
    ctx.bezierCurveTo(cp1.x, cp1.y, cp2.x, cp2.y, end.x, end.y);
    midX = (start.x + cp1.x + cp2.x + end.x) / 4;
    midY = (start.y + cp1.y + cp2.y + end.y) / 4;
    angle = Math.atan2(end.y - cp2.y, end.x - cp2.x);
  } else {
    ctx.lineTo(end.x, end.y);
  }
  ctx.stroke();
  ctx.setLineDash([]);

  const arrowLen = Math.max(8, 12 * camera.zoom);
  ctx.fillStyle = conn.color || '#60a5fa';
  ctx.beginPath();
  ctx.moveTo(end.x, end.y);
  ctx.lineTo(
    end.x - arrowLen * Math.cos(angle - Math.PI / 6),
    end.y - arrowLen * Math.sin(angle - Math.PI / 6)
  );
  ctx.lineTo(
    end.x - arrowLen * Math.cos(angle + Math.PI / 6),
    end.y - arrowLen * Math.sin(angle + Math.PI / 6)
  );
  ctx.closePath();
  ctx.fill();

  if (conn.connectorLabel) {
    ctx.font = '600 11px system-ui, sans-serif';
    const labelW = ctx.measureText(conn.connectorLabel).width + 12;
    ctx.fillStyle = '#1e293b';
    ctx.beginPath();
    ctx.roundRect(midX - labelW / 2, midY - 10, labelW, 20, 4);
    ctx.fill();
    ctx.strokeStyle = '#475569';
    ctx.stroke();

    ctx.fillStyle = '#f8fafc';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    ctx.fillText(conn.connectorLabel, midX, midY);
    ctx.textAlign = 'start';
  }

  ctx.restore();
  return true;
}

/**
 * Draws the `#FF4D00` selection bounding box, 8 resize handles, rotation stem, and selected connector highlights.
 */
export function drawSelectionGizmoOverlay(rc: Canvas2DRenderContext): void {
  const { ctx, camera, worldToScreen, selectedIds, elements } = rc;
  if (selectedIds.size === 0) return;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const id of selectedIds) {
    const el = elements.get(id);
    if (!el || el.deleted) continue;
    if (el.type === 'connector') {
      const anchors = getConnectorAnchors(el, elements);
      if (anchors) {
        const s = worldToScreen(anchors.fromX, anchors.fromY);
        const e = worldToScreen(anchors.toX, anchors.toY);
        const midX = (s.x + e.x) * 0.5;
        const type = el.connectorType || 'straight';

        ctx.save();
        ctx.strokeStyle = '#FF4D00';
        ctx.lineWidth = Math.max(4, 3.5 * camera.zoom);
        ctx.globalAlpha = 0.72;
        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        if (type === 'elbow') {
          ctx.lineTo(midX, s.y);
          ctx.lineTo(midX, e.y);
          ctx.lineTo(e.x, e.y);
        } else if (type === 'curved') {
          const dx = Math.max(40 * camera.zoom, Math.abs(e.x - s.x) * 0.5);
          const dir = e.x >= s.x ? 1 : -1;
          ctx.bezierCurveTo(s.x + dx * dir, s.y, e.x - dx * dir, e.y, e.x, e.y);
        } else {
          ctx.lineTo(e.x, e.y);
        }
        ctx.stroke();

        ctx.globalAlpha = 1;
        ctx.fillStyle = '#FFFFFF';
        ctx.strokeStyle = '#FF4D00';
        ctx.lineWidth = 2;
        for (const pt of [s, e]) {
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, 4.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
        ctx.restore();
      }
    } else {
      minX = Math.min(minX, el.x);
      minY = Math.min(minY, el.y);
      maxX = Math.max(maxX, el.x + el.width);
      maxY = Math.max(maxY, el.y + el.height);
    }
  }
  if (!isFinite(minX)) return;

  const s = worldToScreen(minX, minY);
  const sw = (maxX - minX) * camera.zoom;
  const sh = (maxY - minY) * camera.zoom;

  ctx.save();
  ctx.strokeStyle = '#FF4D00';
  ctx.lineWidth = 1.75;
  ctx.strokeRect(s.x - 3, s.y - 3, sw + 6, sh + 6);

  const hSize = 8;
  const handles = [
    { x: s.x - 3, y: s.y - 3 },
    { x: s.x + sw / 2, y: s.y - 3 },
    { x: s.x + sw + 3, y: s.y - 3 },
    { x: s.x + sw + 3, y: s.y + sh / 2 },
    { x: s.x + sw + 3, y: s.y + sh + 3 },
    { x: s.x + sw / 2, y: s.y + sh + 3 },
    { x: s.x - 3, y: s.y + sh + 3 },
    { x: s.x - 3, y: s.y + sh / 2 }
  ];

  ctx.fillStyle = '#FFFFFF';
  ctx.strokeStyle = '#FF4D00';
  ctx.lineWidth = 1.75;
  handles.forEach((h) => {
    ctx.fillRect(h.x - hSize / 2, h.y - hSize / 2, hSize, hSize);
    ctx.strokeRect(h.x - hSize / 2, h.y - hSize / 2, hSize, hSize);
  });

  const rotDist = 24;
  const rotX = s.x + sw / 2;
  const rotY = s.y - 3 - rotDist;

  ctx.beginPath();
  ctx.moveTo(rotX, s.y - 3);
  ctx.lineTo(rotX, rotY);
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(rotX, rotY, 5, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  ctx.restore();
}

/**
 * Draws the dashed drag-marquee selection rectangle.
 */
export function drawMarqueeBoxOverlay(
  rc: Canvas2DRenderContext,
  marqueeStart: { x: number; y: number },
  marqueeEnd: { x: number; y: number }
): void {
  const { ctx, worldToScreen } = rc;
  const s1 = worldToScreen(marqueeStart.x, marqueeStart.y);
  const s2 = worldToScreen(marqueeEnd.x, marqueeEnd.y);
  const x = Math.min(s1.x, s2.x);
  const y = Math.min(s1.y, s2.y);
  const w = Math.abs(s2.x - s1.x);
  const h = Math.abs(s2.y - s1.y);

  ctx.save();
  ctx.fillStyle = 'rgba(59, 130, 246, 0.12)';
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = '#3b82f6';
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);
  ctx.strokeRect(x, y, w, h);
  ctx.restore();
}

/**
 * Draws cyan alignment snap lines active during drag interactions.
 */
export function drawSmartGuidesOverlay(rc: Canvas2DRenderContext, guides: SmartGuide[]): void {
  if (guides.length === 0) return;
  const { ctx, worldToScreen } = rc;
  ctx.save();
  ctx.strokeStyle = '#06b6d4';
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);

  for (const g of guides) {
    if (g.type === 'x') {
      const s = worldToScreen(g.pos, g.start);
      const sEnd = worldToScreen(g.pos, g.end);
      ctx.beginPath();
      ctx.moveTo(s.x, s.y);
      ctx.lineTo(s.x, sEnd.y);
      ctx.stroke();
    } else {
      const s = worldToScreen(g.start, g.pos);
      const sEnd = worldToScreen(g.end, g.pos);
      ctx.beginPath();
      ctx.moveTo(s.x, s.y);
      ctx.lineTo(sEnd.x, s.y);
      ctx.stroke();
    }
  }
  ctx.restore();
}

/**
 * Draws an individual multiplayer awareness cursor with cached name-badge pill measurement.
 */
export function drawCursorBadgeOverlay(
  rc: Canvas2DRenderContext,
  worldX: number,
  worldY: number,
  name: string,
  color: string
): void {
  const { ctx, worldToScreen, peerNameWidthCache } = rc;
  const s = worldToScreen(worldX, worldY);

  ctx.save();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(s.x, s.y);
  ctx.lineTo(s.x + 14, s.y + 14);
  ctx.lineTo(s.x + 4, s.y + 14);
  ctx.lineTo(s.x, s.y + 20);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  let textW = peerNameWidthCache.get(name);
  ctx.font = '600 11px system-ui, sans-serif';
  if (textW === undefined) {
    textW = ctx.measureText(name).width;
    if (peerNameWidthCache.size > 2000) peerNameWidthCache.clear();
    peerNameWidthCache.set(name, textW);
  }

  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(s.x + 12, s.y + 16, textW + 12, 18, 4);
  ctx.fill();

  ctx.fillStyle = '#ffffff';
  ctx.fillText(name, s.x + 18, s.y + 29);
  ctx.restore();
}

/**
 * Renders viewport-culled awareness cursors using color-batched LOD arrows at 1,000+ peers.
 */
export function drawCursorsOverlay(
  rc: Canvas2DRenderContext,
  remotePeers: Map<number, UserPresence>,
  localUser: { name: string; color: string; cursor: { x: number; y: number } | null },
  viewLeft: number,
  viewTop: number,
  viewRight: number,
  viewBottom: number,
  viewW: number
): void {
  const { ctx, worldToScreen } = rc;
  const totalPeers = remotePeers.size;
  if (totalPeers > 0) {
    const maxFullBadges = totalPeers > 100 ? 6 : 16;
    let badgesDrawn = 0;
    const batchedByColor = new Map<string, number[]>();

    ctx.save();
    for (const peer of remotePeers.values()) {
      if (!peer.cursor) continue;
      const cx = peer.cursor.x;
      const cy = peer.cursor.y;
      if (cx < viewLeft || cx > viewRight || cy < viewTop || cy > viewBottom) {
        continue;
      }

      const color = peer.color || '#ec4899';
      if (badgesDrawn < maxFullBadges) {
        drawCursorBadgeOverlay(rc, cx, cy, peer.name, color);
        badgesDrawn++;
      } else {
        const s = worldToScreen(cx, cy);
        let coords = batchedByColor.get(color);
        if (!coords) {
          coords = [];
          batchedByColor.set(color, coords);
        }
        coords.push(s.x, s.y);
      }
    }

    if (batchedByColor.size > 0) {
      batchedByColor.forEach((coords, color) => {
        ctx.fillStyle = color;
        ctx.beginPath();
        for (let i = 0; i < coords.length; i += 2) {
          const x = coords[i];
          const y = coords[i + 1];
          ctx.moveTo(x, y);
          ctx.lineTo(x + 8, y + 7);
          ctx.lineTo(x + 2, y + 9);
          ctx.closePath();
        }
        ctx.fill();
      });
    }
    ctx.restore();

    if (totalPeers > 2) {
      const badgeText = `${totalPeers.toLocaleString()} Active Workers`;
      ctx.save();
      ctx.font = '600 11px Inter, system-ui, sans-serif';
      const tw = ctx.measureText(badgeText).width + 24;
      const bx = Math.max(14, viewW / 2 - tw / 2);
      const by = 14;
      ctx.fillStyle = '#111111';
      ctx.strokeStyle = '#FF4D00';
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.roundRect(bx, by, tw, 24, 999);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#FFFFFF';
      ctx.textBaseline = 'middle';
      ctx.fillText(badgeText, bx + 12, by + 12);
      ctx.restore();
    }
  }

  if (localUser.cursor) {
    drawCursorBadgeOverlay(rc, localUser.cursor.x, localUser.cursor.y, localUser.name, localUser.color);
  }
}

/**
 * Draws the throttled offscreen-cached radar minimap in the bottom-right corner.
 */
export function drawMinimapOverlay(
  rc: Canvas2DRenderContext,
  viewW: number,
  viewH: number,
  elements: CanvasElement[],
  minimapState: MinimapCacheState
): void {
  const { ctx, camera } = rc;
  const mapW = 160;
  const mapH = 110;
  const mapX = viewW - mapW - 16;
  const mapY = viewH - mapH - 42;
  const radarRange = 3000;
  const scale = mapW / radarRange;

  const now = performance.now();
  if (!minimapState.canvas) {
    minimapState.canvas = document.createElement('canvas');
    minimapState.canvas.width = mapW;
    minimapState.canvas.height = mapH;
    minimapState.dirty = true;
  }

  if (minimapState.dirty && now - minimapState.lastBuildAt >= 200) {
    minimapState.dirty = false;
    minimapState.lastBuildAt = now;
    const mctx = minimapState.canvas.getContext('2d');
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
  ctx.save();
  ctx.fillStyle = isDark ? 'rgba(24, 25, 28, 0.92)' : 'rgba(255, 255, 255, 0.95)';
  ctx.strokeStyle = isDark ? 'rgba(237, 237, 239, 0.14)' : '#CFCBC0';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.roundRect(mapX, mapY, mapW, mapH, 8);
  ctx.fill();
  ctx.stroke();

  ctx.beginPath();
  ctx.roundRect(mapX, mapY, mapW, mapH, 8);
  ctx.clip();

  ctx.drawImage(minimapState.canvas, mapX, mapY);

  const cx = mapX + mapW / 2;
  const cy = mapY + mapH / 2;
  const camW = (viewW / camera.zoom) * scale;
  const camH = (viewH / camera.zoom) * scale;
  const camX = cx + (camera.x - viewW / (2 * camera.zoom)) * scale;
  const camY = cy + (camera.y - viewH / (2 * camera.zoom)) * scale;

  ctx.fillStyle = 'rgba(255, 77, 0, 0.12)';
  ctx.strokeStyle = '#FF4D00';
  ctx.lineWidth = 1.5;
  ctx.fillRect(camX, camY, camW, camH);
  ctx.strokeRect(camX, camY, camW, camH);

  ctx.fillStyle = '#111111';
  ctx.beginPath();
  ctx.roundRect(mapX + 6, mapY + 6, 44, 15, 4);
  ctx.fill();
  ctx.fillStyle = '#FFFFFF';
  ctx.font = '700 8px JetBrains Mono, monospace';
  ctx.textBaseline = 'middle';
  ctx.fillText('RADAR', mapX + 12, mapY + 13.5);

  ctx.restore();
}
