import type { CanvasElement } from '../types/canvas';
import type { SpatialGrid } from './spatialIndex';

export type ResizeHandleType = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'rot';

export type WorldToScreenFn = (wx: number, wy: number) => { x: number; y: number };

/**
 * Computes connector attachment points along shape edges based on relative orientation.
 */
export function getConnectorAnchors(
  conn: CanvasElement,
  elements: Map<string, CanvasElement>
): { fromX: number; fromY: number; toX: number; toY: number } | null {
  if (!conn.fromId || !conn.toId) return null;
  const fromEl = elements.get(conn.fromId);
  const toEl = elements.get(conn.toId);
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

/**
 * Returns whether a connector falls within the current world viewport bounds.
 */
export function isConnectorInViewport(
  conn: CanvasElement,
  elements: Map<string, CanvasElement>,
  viewLeft: number,
  viewTop: number,
  viewRight: number,
  viewBottom: number
): boolean {
  if (!conn.fromId || !conn.toId) return false;
  const fromEl = elements.get(conn.fromId);
  const toEl = elements.get(conn.toId);
  if (!fromEl || !toEl || fromEl.deleted || toEl.deleted || fromEl.hidden || toEl.hidden) {
    return false;
  }
  const minX = Math.min(fromEl.x, toEl.x) - 80;
  const maxX = Math.max(fromEl.x + fromEl.width, toEl.x + toEl.width) + 80;
  const minY = Math.min(fromEl.y, toEl.y) - 80;
  const maxY = Math.max(fromEl.y + fromEl.height, toEl.y + toEl.height) + 80;
  return maxX >= viewLeft && minX <= viewRight && maxY >= viewTop && minY <= viewBottom;
}

/**
 * Shortest Euclidean distance from point `(px, py)` to segment `(x1, y1)-(x2, y2)`.
 */
export function distToSegment(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

/**
 * Tests screen coordinates against the 8 resize handles and rotation handle of a selected element.
 */
export function hitTestResizeHandles(
  sx: number,
  sy: number,
  el: CanvasElement,
  zoom: number,
  worldToScreen: WorldToScreenFn
): ResizeHandleType | null {
  const s = worldToScreen(el.x, el.y);
  const sw = el.width * zoom;
  const sh = el.height * zoom;
  const r = 10;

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

/**
 * Hit-tests shapes via SpatialGrid and falls back to straight, elbow, and curved connectors.
 */
export function hitTestElements(
  wx: number,
  wy: number,
  spatialGrid: SpatialGrid<CanvasElement>,
  elements: Map<string, CanvasElement>,
  cachedConnectors: CanvasElement[],
  zoom: number
): CanvasElement | null {
  const candidates = spatialGrid.queryPoint(wx, wy);
  if (candidates.length > 0) {
    candidates.sort((a, b) => b.zIndex - a.zIndex);
    for (const el of candidates) {
      if (el.deleted || el.hidden) continue;
      if (el.type === 'circle') {
        const radius = el.width / 2;
        const cx = el.x + radius;
        const cy = el.y + radius;
        if (Math.hypot(wx - cx, wy - cy) <= radius) return el;
      } else {
        return el;
      }
    }
  }

  const hitTolerance = 10 / zoom;
  for (let i = cachedConnectors.length - 1; i >= 0; i--) {
    const conn = cachedConnectors[i];
    if (conn.deleted || conn.hidden) continue;
    const anchors = getConnectorAnchors(conn, elements);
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
        distToSegment(wx, wy, fromX, fromY, midX, fromY) <= hitTolerance ||
        distToSegment(wx, wy, midX, fromY, midX, toY) <= hitTolerance ||
        distToSegment(wx, wy, midX, toY, toX, toY) <= hitTolerance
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
        if (distToSegment(wx, wy, prevX, prevY, bx, by) <= hitTolerance) {
          return conn;
        }
        prevX = bx;
        prevY = by;
      }
    } else if (distToSegment(wx, wy, fromX, fromY, toX, toY) <= hitTolerance) {
      return conn;
    }
  }

  return null;
}
