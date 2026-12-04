import type { CanvasElement } from '../types/canvas';
import { escapeHtml } from '../utils/sanitize';

export interface ExportJsonPayload {
  version: string;
  exportedAt: string;
  roomName: string;
  elementsCount: number;
  elements: CanvasElement[];
  votingSession: unknown;
  activityLog: unknown[];
}

export type ExportWorkerRequest =
  | {
      id: number;
      kind: 'export-png';
      elements: CanvasElement[];
      origin: string;
      scale?: number;
    }
  | {
      id: number;
      kind: 'export-svg';
      elements: CanvasElement[];
      origin: string;
    }
  | {
      id: number;
      kind: 'export-json';
      payload: ExportJsonPayload;
    };

export type ExportWorkerPayload = ExportWorkerRequest extends infer T
  ? T extends ExportWorkerRequest
    ? Omit<T, 'id'>
    : never
  : never;

export interface ExportWorkerSuccessResponse {
  id: number;
  ok: true;
  buffer: ArrayBuffer;
  mimeType: string;
}

export interface ExportWorkerErrorResponse {
  id: number;
  ok: false;
  error: string;
}

export type ExportWorkerResponse = ExportWorkerSuccessResponse | ExportWorkerErrorResponse;

interface WorkerGlobalLike {
  onmessage: ((event: MessageEvent<ExportWorkerRequest>) => void) | null;
  postMessage(message: ExportWorkerResponse, transfer?: Transferable[]): void;
}

interface Bounds {
  minX: number;
  minY: number;
  width: number;
  height: number;
}

interface ConnectorGeometry {
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  midX: number;
  midY: number;
  endAngle: number;
  startAngle: number;
  cp1x?: number;
  cp1y?: number;
  cp2x?: number;
  cp2y?: number;
  points: Array<{ x: number; y: number }>;
  type: 'straight' | 'curved' | 'elbow';
  style: 'solid' | 'dashed' | 'dotted';
}

const PAPER_BG = '#F5F3EE';
const GRID_DOT_COLOR = '#d8d3c8';
const TEXT_COLOR = '#0f172a';
const MAX_PNG_CANVAS_EDGE = 4096;
const PADDING = 60;

const workerScope = self as unknown as WorkerGlobalLike;
const textEncoder = new TextEncoder();

function computeBounds(nonConnectors: CanvasElement[]): Bounds {
  if (nonConnectors.length === 0) {
    return { minX: -400, minY: -300, width: 800, height: 600 };
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const el of nonConnectors) {
    const w = Math.max(1, el.width || 0);
    const h = Math.max(1, el.height || 0);
    // Pad extra top room if frame header pill extends 24px above frame y
    const topOffset = el.type === 'frame' ? 28 : 0;
    minX = Math.min(minX, el.x);
    minY = Math.min(minY, el.y - topOffset);
    maxX = Math.max(maxX, el.x + w);
    maxY = Math.max(maxY, el.y + h);
  }

  return {
    minX: minX - PADDING,
    minY: minY - PADDING,
    width: Math.max(320, maxX - minX + PADDING * 2),
    height: Math.max(240, maxY - minY + PADDING * 2)
  };
}

function splitElements(elements: CanvasElement[]): {
  frames: CanvasElement[];
  nonConnectors: CanvasElement[];
  connectors: CanvasElement[];
  byId: Map<string, CanvasElement>;
} {
  const byId = new Map<string, CanvasElement>();
  const frames: CanvasElement[] = [];
  const shapes: CanvasElement[] = [];
  const connectors: CanvasElement[] = [];

  for (const el of elements) {
    if (!el || el.deleted || el.hidden) continue;
    byId.set(el.id, el);
    if (el.type === 'connector') {
      connectors.push(el);
    } else if (el.type === 'frame') {
      frames.push(el);
    } else {
      shapes.push(el);
    }
  }

  frames.sort((a, b) => (a.zIndex || 0) - (b.zIndex || 0));
  shapes.sort((a, b) => (a.zIndex || 0) - (b.zIndex || 0));
  connectors.sort((a, b) => (a.zIndex || 0) - (b.zIndex || 0));

  return {
    frames,
    nonConnectors: [...frames, ...shapes],
    connectors,
    byId
  };
}

function computeConnectorGeometry(conn: CanvasElement, byId: Map<string, CanvasElement>): ConnectorGeometry | null {
  if (!conn.fromId || !conn.toId) return null;
  const fromEl = byId.get(conn.fromId);
  const toEl = byId.get(conn.toId);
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

  const type = conn.connectorType || 'straight';
  const style = conn.connectorStyle || 'solid';
  let midX = (fromX + toX) * 0.5;
  let midY = (fromY + toY) * 0.5;
  let endAngle = Math.atan2(toY - fromY, toX - fromX);
  let startAngle = endAngle + Math.PI;

  if (type === 'elbow') {
    endAngle = Math.atan2(0, toX - midX || 1);
    startAngle = Math.atan2(0, fromX - midX || -1);
    return {
      fromX,
      fromY,
      toX,
      toY,
      midX,
      midY,
      endAngle,
      startAngle,
      points: [
        { x: fromX, y: fromY },
        { x: midX, y: fromY },
        { x: midX, y: toY },
        { x: toX, y: toY }
      ],
      type,
      style
    };
  }

  if (type === 'curved') {
    const dx = Math.max(40, Math.abs(toX - fromX) * 0.5);
    const dir = toX >= fromX ? 1 : -1;
    const cp1x = fromX + dx * dir;
    const cp1y = fromY;
    const cp2x = toX - dx * dir;
    const cp2y = toY;
    midX = (fromX + cp1x + cp2x + toX) * 0.25;
    midY = (fromY + cp1y + cp2y + toY) * 0.25;
    endAngle = Math.atan2(toY - cp2y, toX - cp2x);
    startAngle = Math.atan2(fromY - cp1y, fromX - cp1x);
    return {
      fromX,
      fromY,
      toX,
      toY,
      midX,
      midY,
      endAngle,
      startAngle,
      cp1x,
      cp1y,
      cp2x,
      cp2y,
      points: [
        { x: fromX, y: fromY },
        { x: toX, y: toY }
      ],
      type,
      style
    };
  }

  return {
    fromX,
    fromY,
    toX,
    toY,
    midX,
    midY,
    endAngle,
    startAngle,
    points: [
      { x: fromX, y: fromY },
      { x: toX, y: toY }
    ],
    type,
    style
  };
}

function wrapTextLinesApprox(rawText: string, maxWidth: number, fontSize: number, maxLines: number): string[] {
  if (!rawText) return [];
  const approxCharWidth = Math.max(4.5, fontSize * 0.56);
  const charsPerLine = Math.max(4, Math.floor(maxWidth / approxCharWidth));
  const paragraphs = String(rawText).split(/\r?\n/);
  const lines: string[] = [];

  for (const para of paragraphs) {
    if (!para.trim()) {
      lines.push('');
      continue;
    }
    const words = para.split(/\s+/);
    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (candidate.length <= charsPerLine) {
        current = candidate;
      } else {
        if (current) {
          lines.push(current);
          current = '';
        }
        if (word.length > charsPerLine) {
          let offset = 0;
          while (offset < word.length) {
            lines.push(word.slice(offset, offset + charsPerLine));
            offset += charsPerLine;
          }
        } else {
          current = word;
        }
      }
    }
    if (current) lines.push(current);
  }

  if (lines.length > maxLines && maxLines > 0) {
    const truncated = lines.slice(0, maxLines);
    const last = truncated[maxLines - 1];
    truncated[maxLines - 1] = last.length > 3 ? `${last.slice(0, last.length - 3)}...` : '...';
    return truncated;
  }

  return lines;
}

function wrapTextLinesCtx(
  ctx: OffscreenCanvasRenderingContext2D,
  rawText: string,
  maxWidth: number,
  maxHeight: number,
  lineHeight: number
): string[] {
  if (!rawText || maxWidth <= 10 || maxHeight <= 10) return [];
  const paragraphs = String(rawText).split(/\r?\n/);
  const lines: string[] = [];

  for (const para of paragraphs) {
    if (!para.trim()) {
      lines.push('');
      continue;
    }
    const words = para.split(/\s+/);
    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (ctx.measureText(candidate).width <= maxWidth) {
        current = candidate;
      } else {
        if (current) {
          lines.push(current);
          current = '';
        }
        if (ctx.measureText(word).width > maxWidth) {
          let chunk = '';
          for (const ch of word) {
            if (ctx.measureText(chunk + ch).width <= maxWidth) {
              chunk += ch;
            } else {
              if (chunk) lines.push(chunk);
              chunk = ch;
            }
          }
          current = chunk;
        } else {
          current = word;
        }
      }
    }
    if (current) lines.push(current);
  }

  const maxLines = Math.max(1, Math.floor((maxHeight + lineHeight * 0.25) / lineHeight));
  if (lines.length > maxLines) {
    const clipped = lines.slice(0, maxLines);
    let last = clipped[maxLines - 1];
    while (last.length > 0 && ctx.measureText(`${last}...`).width > maxWidth) {
      last = last.slice(0, -1);
    }
    clipped[maxLines - 1] = `${last}...`;
    return clipped;
  }

  return lines;
}

function resolveFetchUrl(url: string, origin: string): string | null {
  const trimmed = url.trim();
  if (!trimmed || /^data:/i.test(trimmed) || /;base64,/i.test(trimmed)) return null;
  try {
    return new URL(trimmed, origin).href;
  } catch {
    return null;
  }
}

async function fetchImageBitmaps(
  elements: CanvasElement[],
  origin: string
): Promise<Map<string, ImageBitmap>> {
  const uniqueUrls = new Set<string>();
  for (const el of elements) {
    if (el.type === 'image' && typeof el.imageUrl === 'string' && el.imageUrl.trim()) {
      uniqueUrls.add(el.imageUrl);
    }
  }

  const bitmaps = new Map<string, ImageBitmap>();
  await Promise.all(
    Array.from(uniqueUrls).map(async (rawUrl) => {
      const resolved = resolveFetchUrl(rawUrl, origin);
      if (!resolved) return;
      try {
        const res = await fetch(resolved);
        if (!res.ok) return;
        const blob = await res.blob();
        const bitmap = await createImageBitmap(blob);
        bitmaps.set(rawUrl, bitmap);
      } catch {
        // Graceful fallback placeholder drawn on canvas when fetch/decode fails
      }
    })
  );

  return bitmaps;
}

function roundedRectPath(
  ctx: OffscreenCanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const rad = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, w, h, rad);
  } else {
    ctx.moveTo(x + rad, y);
    ctx.lineTo(x + w - rad, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
    ctx.lineTo(x + w, y + h - rad);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
    ctx.lineTo(x + rad, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
    ctx.lineTo(x, y + rad);
    ctx.quadraticCurveTo(x, y, x + rad, y);
    ctx.closePath();
  }
}

function drawArrowhead(
  ctx: OffscreenCanvasRenderingContext2D,
  tipX: number,
  tipY: number,
  angle: number,
  color: string
): void {
  const arrowLen = 12;
  ctx.save();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(tipX, tipY);
  ctx.lineTo(tipX - arrowLen * Math.cos(angle - Math.PI / 6), tipY - arrowLen * Math.sin(angle - Math.PI / 6));
  ctx.lineTo(tipX - arrowLen * Math.cos(angle + Math.PI / 6), tipY - arrowLen * Math.sin(angle + Math.PI / 6));
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

async function renderBoardPNG(
  elements: CanvasElement[],
  origin: string,
  desiredScale: number = 2
): Promise<ArrayBuffer> {
  if (typeof OffscreenCanvas === 'undefined') {
    throw new Error('OffscreenCanvas is unavailable in exportWorker.');
  }

  const { frames, nonConnectors, connectors, byId } = splitElements(elements);
  const bounds = computeBounds(nonConnectors);
  const scale = Math.max(
    0.25,
    Math.min(desiredScale, MAX_PNG_CANVAS_EDGE / Math.max(bounds.width, bounds.height))
  );
  const canvasW = Math.max(1, Math.round(bounds.width * scale));
  const canvasH = Math.max(1, Math.round(bounds.height * scale));

  const canvas = new OffscreenCanvas(canvasW, canvasH);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Failed to acquire 2D rendering context for PNG export.');
  }

  const bitmaps = await fetchImageBitmaps(nonConnectors, origin);

  try {
    ctx.save();
    ctx.fillStyle = PAPER_BG;
    ctx.fillRect(0, 0, canvasW, canvasH);

    ctx.scale(scale, scale);
    ctx.translate(-bounds.minX, -bounds.minY);

    // Subtle paper dot grid
    const gridSpacing = 32;
    const startGx = Math.floor(bounds.minX / gridSpacing) * gridSpacing;
    const startGy = Math.floor(bounds.minY / gridSpacing) * gridSpacing;
    const endGx = bounds.minX + bounds.width;
    const endGy = bounds.minY + bounds.height;
    ctx.fillStyle = GRID_DOT_COLOR;
    for (let gx = startGx; gx <= endGx; gx += gridSpacing) {
      for (let gy = startGy; gy <= endGy; gy += gridSpacing) {
        ctx.fillRect(gx - 0.75, gy - 0.75, 1.5, 1.5);
      }
    }

    // 1. Frames background + label pill
    for (const frame of frames) {
      const w = frame.width;
      const h = frame.height;
      ctx.save();
      ctx.globalAlpha = frame.opacity !== undefined ? frame.opacity : 1;

      roundedRectPath(ctx, frame.x, frame.y, w, h, 8);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.36)';
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = frame.borderColor || '#64748b';
      ctx.setLineDash([8, 5]);
      ctx.stroke();
      ctx.setLineDash([]);

      const labelText = (frame.text || 'Frame').slice(0, 48);
      ctx.font = '600 11px system-ui, -apple-system, sans-serif';
      const tagW = Math.ceil(ctx.measureText(labelText).width) + 16;
      const tagH = 22;
      roundedRectPath(ctx, frame.x, frame.y - tagH, tagW, tagH, 4);
      ctx.fillStyle = '#334155';
      ctx.fill();

      ctx.fillStyle = '#ffffff';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      ctx.fillText(labelText, frame.x + 8, frame.y - tagH / 2);
      ctx.restore();
    }

    // 2. Non-frame elements (shapes, stickies, circles, text, images)
    for (const el of nonConnectors) {
      if (el.type === 'frame') continue;
      const w = el.width;
      const h = el.height;
      const strokeWidth = el.borderWidth || (el.borderColor || el.borderStyle === 'dashed' ? 2 : 1.2);
      const strokeColor = el.borderColor || 'rgba(15, 23, 42, 0.18)';
      const isDashed = el.borderStyle === 'dashed';
      const hasBorder = el.borderStyle !== 'none';

      ctx.save();
      ctx.globalAlpha = el.opacity !== undefined ? el.opacity : 1;

      const cx = el.x + w / 2;
      const cy = el.y + h / 2;
      if (el.rotation) {
        ctx.translate(cx, cy);
        ctx.rotate((el.rotation * Math.PI) / 180);
        ctx.translate(-cx, -cy);
      }

      if (el.type === 'circle') {
        const radius = w / 2;
        ctx.beginPath();
        ctx.arc(el.x + radius, el.y + radius, radius, 0, Math.PI * 2);
        ctx.fillStyle = el.color || '#fef08a';
        ctx.fill();
        if (hasBorder) {
          ctx.lineWidth = strokeWidth;
          ctx.strokeStyle = strokeColor;
          ctx.setLineDash(isDashed ? [6, 4] : []);
          ctx.stroke();
          ctx.setLineDash([]);
        }
      } else if (el.type === 'image') {
        roundedRectPath(ctx, el.x, el.y, w, h, 6);
        ctx.fillStyle = '#1e293b';
        ctx.fill();

        const bitmap = el.imageUrl ? bitmaps.get(el.imageUrl) : undefined;
        if (bitmap && bitmap.width > 0 && bitmap.height > 0) {
          ctx.save();
          roundedRectPath(ctx, el.x, el.y, w, h, 6);
          ctx.clip();
          const fitScale = Math.min(w / bitmap.width, h / bitmap.height);
          const drawW = bitmap.width * fitScale;
          const drawH = bitmap.height * fitScale;
          ctx.drawImage(
            bitmap,
            el.x + (w - drawW) / 2,
            el.y + (h - drawH) / 2,
            drawW,
            drawH
          );
          ctx.restore();
        } else {
          ctx.fillStyle = '#94a3b8';
          ctx.font = '500 12px system-ui, sans-serif';
          ctx.textBaseline = 'top';
          ctx.textAlign = 'left';
          ctx.fillText('Image unavailable', el.x + 12, el.y + 12);
        }

        if (hasBorder) {
          roundedRectPath(ctx, el.x, el.y, w, h, 6);
          ctx.lineWidth = strokeWidth;
          ctx.strokeStyle = strokeColor;
          ctx.setLineDash(isDashed ? [6, 4] : []);
          ctx.stroke();
          ctx.setLineDash([]);
        }
      } else if (el.type === 'text') {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.04)';
        ctx.fillRect(el.x, el.y, w, h);
      } else {
        const radius = w < 30 ? 3 : 8;
        ctx.fillStyle = 'rgba(0, 0, 0, 0.16)';
        roundedRectPath(ctx, el.x + 2, el.y + 3, w, h, radius);
        ctx.fill();

        roundedRectPath(ctx, el.x, el.y, w, h, radius);
        ctx.fillStyle = el.color || '#fef08a';
        ctx.fill();
        if (hasBorder) {
          ctx.lineWidth = strokeWidth;
          ctx.strokeStyle = strokeColor;
          ctx.setLineDash(isDashed ? [6, 4] : []);
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }

      if (el.type !== 'image' && el.text) {
        const fontSize = Math.max(8, Math.min(96, el.fontSize || 14));
        const fontFamily = el.fontFamily || 'system-ui, -apple-system, sans-serif';
        const align = el.textAlign || 'left';
        const lineHeight = fontSize * 1.35;
        const padX = el.type === 'text' ? 4 : 12;
        const padY = el.type === 'circle' ? Math.max(12, w / 2 - 14) : el.type === 'text' ? 4 : 12;
        const maxTextW = Math.max(10, w - padX * 2);
        const maxTextH = Math.max(lineHeight, h - padY - 8);

        ctx.font = `600 ${fontSize}px ${fontFamily}`;
        ctx.fillStyle = TEXT_COLOR;
        ctx.textBaseline = 'top';
        ctx.textAlign = align;

        const lines = wrapTextLinesCtx(ctx, el.text, maxTextW, maxTextH, lineHeight);
        const anchorX =
          align === 'center' ? el.x + padX + maxTextW / 2 : align === 'right' ? el.x + padX + maxTextW : el.x + padX;
        lines.forEach((line, idx) => {
          ctx.fillText(line, anchorX, el.y + padY + idx * lineHeight);
        });
      }

      ctx.restore();
    }

    // 3. Connectors on top
    for (const conn of connectors) {
      const geom = computeConnectorGeometry(conn, byId);
      if (!geom) continue;
      const color = conn.color || '#60a5fa';

      ctx.save();
      ctx.globalAlpha = conn.opacity !== undefined ? conn.opacity : 1;
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.5;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.setLineDash(geom.style === 'dashed' ? [8, 6] : geom.style === 'dotted' ? [3, 4] : []);

      ctx.beginPath();
      ctx.moveTo(geom.fromX, geom.fromY);
      if (geom.type === 'elbow') {
        for (let i = 1; i < geom.points.length; i++) {
          ctx.lineTo(geom.points[i].x, geom.points[i].y);
        }
      } else if (geom.type === 'curved' && geom.cp1x !== undefined && geom.cp1y !== undefined && geom.cp2x !== undefined && geom.cp2y !== undefined) {
        ctx.bezierCurveTo(geom.cp1x, geom.cp1y, geom.cp2x, geom.cp2y, geom.toX, geom.toY);
      } else {
        ctx.lineTo(geom.toX, geom.toY);
      }
      ctx.stroke();
      ctx.setLineDash([]);

      if (conn.arrowEnd !== false) {
        drawArrowhead(ctx, geom.toX, geom.toY, geom.endAngle, color);
      }
      if (conn.arrowStart) {
        drawArrowhead(ctx, geom.fromX, geom.fromY, geom.startAngle, color);
      }

      if (conn.connectorLabel) {
        ctx.font = '600 11px system-ui, sans-serif';
        const pillW = Math.ceil(ctx.measureText(conn.connectorLabel).width) + 12;
        roundedRectPath(ctx, geom.midX - pillW / 2, geom.midY - 10, pillW, 20, 4);
        ctx.fillStyle = '#1e293b';
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = '#475569';
        ctx.stroke();

        ctx.fillStyle = '#f8fafc';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(conn.connectorLabel, geom.midX, geom.midY);
      }

      ctx.restore();
    }

    ctx.restore();

    const outBlob = await canvas.convertToBlob({ type: 'image/png' });
    return await outBlob.arrayBuffer();
  } finally {
    for (const bm of bitmaps.values()) {
      try {
        bm.close();
      } catch {
        // ignore already closed bitmap
      }
    }
  }
}

function renderBoardSVG(elements: CanvasElement[], origin: string): string {
  const { frames, nonConnectors, connectors, byId } = splitElements(elements);
  const bounds = computeBounds(nonConnectors);
  const viewBox = `${bounds.minX} ${bounds.minY} ${bounds.width} ${bounds.height}`;

  const parts: string[] = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" width="${Math.round(bounds.width)}" height="${Math.round(bounds.height)}">`
  );
  parts.push(
    `  <rect x="${bounds.minX}" y="${bounds.minY}" width="${bounds.width}" height="${bounds.height}" fill="${PAPER_BG}" />`
  );

  // 1. Frames
  for (const frame of frames) {
    const rawLabel = (frame.text || 'Frame').slice(0, 48);
    const label = escapeHtml(rawLabel);
    const opacityAttr = frame.opacity !== undefined && frame.opacity < 1 ? ` opacity="${frame.opacity}"` : '';
    const strokeColor = escapeHtml(frame.borderColor || '#64748b');
    const tagW = Math.max(48, rawLabel.length * 7 + 16);

    parts.push(`  <g${opacityAttr}>`);
    parts.push(
      `    <rect x="${frame.x}" y="${frame.y}" width="${frame.width}" height="${frame.height}" rx="8" fill="rgba(255,255,255,0.36)" stroke="${strokeColor}" stroke-width="1.5" stroke-dasharray="8 5" />`
    );
    parts.push(
      `    <rect x="${frame.x}" y="${frame.y - 22}" width="${tagW}" height="22" rx="4" fill="#334155" />`
    );
    parts.push(
      `    <text x="${frame.x + 8}" y="${frame.y - 7}" fill="#ffffff" font-family="system-ui, -apple-system, sans-serif" font-size="11" font-weight="600">${label}</text>`
    );
    parts.push('  </g>');
  }

  // 2. Non-frame elements
  for (const el of nonConnectors) {
    if (el.type === 'frame') continue;
    const w = el.width;
    const h = el.height;
    const fill = escapeHtml(el.color || '#fef08a');
    const strokeWidth = el.borderWidth || (el.borderColor || el.borderStyle === 'dashed' ? 2 : 1.2);
    const strokeColor = el.borderStyle === 'none' ? 'none' : escapeHtml(el.borderColor || 'rgba(15,23,42,0.18)');
    const dashAttr = el.borderStyle === 'dashed' ? ' stroke-dasharray="6 4"' : '';
    const opacityAttr = el.opacity !== undefined && el.opacity < 1 ? ` opacity="${el.opacity}"` : '';
    const cx = el.x + w / 2;
    const cy = el.y + h / 2;
    const transformAttr = el.rotation ? ` transform="rotate(${el.rotation} ${cx} ${cy})"` : '';

    parts.push(`  <g${opacityAttr}${transformAttr}>`);

    if (el.type === 'circle') {
      const r = w / 2;
      parts.push(
        `    <circle cx="${el.x + r}" cy="${el.y + r}" r="${r}" fill="${fill}" stroke="${strokeColor}" stroke-width="${strokeWidth}"${dashAttr} />`
      );
    } else if (el.type === 'image') {
      const safeHref = el.imageUrl ? resolveFetchUrl(el.imageUrl, origin) : null;
      parts.push(
        `    <rect x="${el.x}" y="${el.y}" width="${w}" height="${h}" rx="6" fill="#1e293b" stroke="${strokeColor}" stroke-width="${strokeWidth}"${dashAttr} />`
      );
      if (safeHref) {
        parts.push(
          `    <image href="${escapeHtml(safeHref)}" x="${el.x}" y="${el.y}" width="${w}" height="${h}" preserveAspectRatio="xMidYMid meet" />`
        );
      } else {
        parts.push(
          `    <text x="${el.x + 12}" y="${el.y + 24}" fill="#94a3b8" font-family="system-ui, sans-serif" font-size="12">${escapeHtml(el.imageCaption || 'Image unavailable')}</text>`
        );
      }
    } else if (el.type === 'text') {
      parts.push(
        `    <rect x="${el.x}" y="${el.y}" width="${w}" height="${h}" fill="rgba(255,255,255,0.03)" />`
      );
    } else {
      const rx = w < 30 ? 3 : 8;
      parts.push(
        `    <rect x="${el.x}" y="${el.y}" width="${w}" height="${h}" rx="${rx}" fill="${fill}" stroke="${strokeColor}" stroke-width="${strokeWidth}"${dashAttr} />`
      );
    }

    if (el.type !== 'image' && el.text) {
      const fontSize = Math.max(8, Math.min(96, el.fontSize || 14));
      const fontFamily = escapeHtml(el.fontFamily || 'system-ui, -apple-system, sans-serif');
      const align = el.textAlign || 'left';
      const svgAnchor = align === 'center' ? 'middle' : align === 'right' ? 'end' : 'start';
      const lineHeight = fontSize * 1.35;
      const padX = el.type === 'text' ? 4 : 12;
      const padY = el.type === 'circle' ? Math.max(12, w / 2 - 14) : el.type === 'text' ? 4 : 12;
      const maxTextW = Math.max(10, w - padX * 2);
      const maxLines = Math.max(1, Math.floor((h - padY - 8) / lineHeight));
      const lines = wrapTextLinesApprox(el.text, maxTextW, fontSize, maxLines);
      const anchorX =
        align === 'center' ? el.x + padX + maxTextW / 2 : align === 'right' ? el.x + padX + maxTextW : el.x + padX;

      parts.push(
        `    <text x="${anchorX}" y="${el.y + padY + fontSize}" fill="${TEXT_COLOR}" font-family="${fontFamily}" font-size="${fontSize}" font-weight="600" text-anchor="${svgAnchor}">`
      );
      lines.forEach((line, idx) => {
        const yPos = el.y + padY + fontSize + idx * lineHeight;
        parts.push(`      <tspan x="${anchorX}" y="${yPos}">${escapeHtml(line)}</tspan>`);
      });
      parts.push('    </text>');
    }

    parts.push('  </g>');
  }

  // 3. Connectors
  for (const conn of connectors) {
    const geom = computeConnectorGeometry(conn, byId);
    if (!geom) continue;
    const color = escapeHtml(conn.color || '#60a5fa');
    const dashAttr =
      geom.style === 'dashed'
        ? ' stroke-dasharray="8 6"'
        : geom.style === 'dotted'
        ? ' stroke-dasharray="3 4"'
        : '';

    let d = `M ${geom.fromX} ${geom.fromY}`;
    if (geom.type === 'elbow') {
      d += geom.points
        .slice(1)
        .map((p) => ` L ${p.x} ${p.y}`)
        .join('');
    } else if (geom.type === 'curved' && geom.cp1x !== undefined && geom.cp1y !== undefined && geom.cp2x !== undefined && geom.cp2y !== undefined) {
      d += ` C ${geom.cp1x} ${geom.cp1y}, ${geom.cp2x} ${geom.cp2y}, ${geom.toX} ${geom.toY}`;
    } else {
      d += ` L ${geom.toX} ${geom.toY}`;
    }

    parts.push('  <g>');
    parts.push(
      `    <path d="${d}" fill="none" stroke="${color}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"${dashAttr} />`
    );

    const arrowLen = 12;
    if (conn.arrowEnd !== false) {
      const p1x = geom.toX - arrowLen * Math.cos(geom.endAngle - Math.PI / 6);
      const p1y = geom.toY - arrowLen * Math.sin(geom.endAngle - Math.PI / 6);
      const p2x = geom.toX - arrowLen * Math.cos(geom.endAngle + Math.PI / 6);
      const p2y = geom.toY - arrowLen * Math.sin(geom.endAngle + Math.PI / 6);
      parts.push(`    <polygon points="${geom.toX},${geom.toY} ${p1x},${p1y} ${p2x},${p2y}" fill="${color}" />`);
    }

    if (conn.arrowStart) {
      const p1x = geom.fromX - arrowLen * Math.cos(geom.startAngle - Math.PI / 6);
      const p1y = geom.fromY - arrowLen * Math.sin(geom.startAngle - Math.PI / 6);
      const p2x = geom.fromX - arrowLen * Math.cos(geom.startAngle + Math.PI / 6);
      const p2y = geom.fromY - arrowLen * Math.sin(geom.startAngle + Math.PI / 6);
      parts.push(`    <polygon points="${geom.fromX},${geom.fromY} ${p1x},${p1y} ${p2x},${p2y}" fill="${color}" />`);
    }

    if (conn.connectorLabel) {
      const safeLabel = escapeHtml(conn.connectorLabel);
      const pillW = Math.max(32, conn.connectorLabel.length * 6.6 + 12);
      parts.push(
        `    <rect x="${geom.midX - pillW / 2}" y="${geom.midY - 10}" width="${pillW}" height="20" rx="4" fill="#1e293b" stroke="#475569" stroke-width="1.5" />`
      );
      parts.push(
        `    <text x="${geom.midX}" y="${geom.midY + 4}" fill="#f8fafc" font-family="system-ui, sans-serif" font-size="11" font-weight="600" text-anchor="middle">${safeLabel}</text>`
      );
    }

    parts.push('  </g>');
  }

  parts.push('</svg>');
  return parts.join('\n');
}

workerScope.onmessage = async (event: MessageEvent<ExportWorkerRequest>) => {
  const req = event.data;
  if (!req || typeof req.id !== 'number') return;

  try {
    if (req.kind === 'export-png') {
      const buffer = await renderBoardPNG(req.elements || [], req.origin || '', req.scale || 2);
      workerScope.postMessage({ id: req.id, ok: true, buffer, mimeType: 'image/png' }, [buffer]);
      return;
    }

    if (req.kind === 'export-svg') {
      const svg = renderBoardSVG(req.elements || [], req.origin || '');
      const buffer = textEncoder.encode(svg).buffer;
      workerScope.postMessage({ id: req.id, ok: true, buffer, mimeType: 'image/svg+xml' }, [buffer]);
      return;
    }

    if (req.kind === 'export-json') {
      const jsonStr = JSON.stringify(req.payload, null, 2);
      const buffer = textEncoder.encode(jsonStr).buffer;
      workerScope.postMessage({ id: req.id, ok: true, buffer, mimeType: 'application/json' }, [buffer]);
      return;
    }

    throw new Error('Unknown export worker operation.');
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Export worker encountered an unexpected error.';
    workerScope.postMessage({ id: req.id, ok: false, error: message });
  }
};
