import type { CanvasElement, ElementType } from '../types/canvas';
import type { CRDTStore } from '../store/crdt';
import { getErrorMessage, isRecord } from './errors';
import { escapeCsvCell, escapeHtml, sanitizeCssColor, sanitizeImageUrl } from './sanitize';
import type {
  ExportJsonPayload,
  ExportWorkerPayload,
  ExportWorkerRequest,
  ExportWorkerResponse
} from '../workers/exportWorker';

interface PendingExportJob {
  resolve: (blob: Blob) => void;
  reject: (err: Error) => void;
}

let exportWorkerInstance: Worker | null = null;
let nextExportRequestId = 1;
const pendingExportJobs = new Map<number, PendingExportJob>();

function rejectAllPendingExports(reason: string): void {
  const err = new Error(reason);
  for (const job of pendingExportJobs.values()) {
    job.reject(err);
  }
  pendingExportJobs.clear();
}

function getExportWorker(): Worker {
  if (exportWorkerInstance) return exportWorkerInstance;

  if (typeof Worker === 'undefined') {
    throw new Error('Web Workers are not supported in this browser.');
  }

  const worker = new Worker(new URL('../workers/exportWorker.ts', import.meta.url), {
    type: 'module'
  });

  worker.onmessage = (event: MessageEvent<ExportWorkerResponse>) => {
    const msg = event.data;
    if (!msg || typeof msg.id !== 'number') return;
    const job = pendingExportJobs.get(msg.id);
    if (!job) return;
    pendingExportJobs.delete(msg.id);

    if ('error' in msg) {
      job.reject(new Error(msg.error || 'Worker export failed.'));
      return;
    }

    job.resolve(new Blob([msg.buffer], { type: msg.mimeType }));
  };

  worker.onerror = (event: ErrorEvent) => {
    const detail = event?.message || 'Export worker crashed unexpectedly.';
    if (exportWorkerInstance === worker) {
      exportWorkerInstance = null;
    }
    try {
      worker.terminate();
    } catch {
      // ignore termination failure
    }
    rejectAllPendingExports(detail);
  };

  exportWorkerInstance = worker;
  return worker;
}

function dispatchExportWorker(request: ExportWorkerPayload): Promise<Blob> {
  const worker = getExportWorker();
  const id = nextExportRequestId++;
  const message = { ...request, id } as ExportWorkerRequest;

  return new Promise<Blob>((resolve, reject) => {
    pendingExportJobs.set(id, { resolve, reject });
    try {
      worker.postMessage(message);
    } catch (err) {
      pendingExportJobs.delete(id);
      reject(err instanceof Error ? err : new Error('Failed to post export task to worker.'));
    }
  });
}

interface ImportedElementRecord {
  id?: string;
  type?: ElementType;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  color?: string;
  text?: string;
  deleted?: boolean;
  fromId?: string;
  toId?: string;
  groupId?: string;
  rotation?: number;
  opacity?: number;
  locked?: boolean;
  borderStyle?: CanvasElement['borderStyle'];
  borderWidth?: number;
  borderColor?: string;
  fontSize?: number;
  fontFamily?: string;
  textAlign?: CanvasElement['textAlign'];
  imageUrl?: string;
  src?: string;
  imageCaption?: string;
  task?: CanvasElement['task'];
  workflowNode?: CanvasElement['workflowNode'];
  connectorType?: CanvasElement['connectorType'];
  connectorStyle?: CanvasElement['connectorStyle'];
  connectorLabel?: string;
  arrowStart?: boolean;
  arrowEnd?: boolean;
}

function isImportedElement(val: unknown): val is ImportedElementRecord {
  return isRecord(val) && !val.deleted;
}

export class ExportImportManager {
  /**
   * Export Canvas to Scalable Vector Graphics (SVG)
   */
  public static exportToSVG(elements: CanvasElement[]): string {
    const active = elements.filter((e) => !e.deleted);
    if (active.length === 0) {
      return `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><text x="50" y="50" fill="#fff">Canvas is empty</text></svg>`;
    }

    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const el of active) {
      if (el.type === 'connector') continue;
      minX = Math.min(minX, el.x);
      minY = Math.min(minY, el.y);
      maxX = Math.max(maxX, el.x + el.width);
      maxY = Math.max(maxY, el.y + el.height);
    }

    const padding = 60;
    const width = maxX - minX + padding * 2;
    const height = maxY - minY + padding * 2;
    const viewBox = `${minX - padding} ${minY - padding} ${width} ${height}`;

    let svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" width="${width}" height="${height}">\n`;
    svg += `  <rect x="${minX - padding}" y="${minY - padding}" width="${width}" height="${height}" fill="#0a0f1d"/>\n`;

    // Connectors first
    active
      .filter((e) => e.type === 'connector')
      .forEach((conn) => {
        const from = elements.find((e) => e.id === conn.fromId);
        const to = elements.find((e) => e.id === conn.toId);
        if (from && to) {
          const x1 = Number(from.x) + Number(from.width);
          const y1 = Number(from.y) + Number(from.height) / 2;
          const x2 = Number(to.x);
          const y2 = Number(to.y) + Number(to.height) / 2;
          const safeConnColor = escapeHtml(sanitizeCssColor(conn.color, '#60a5fa'));
          svg += `  <line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${safeConnColor}" stroke-width="2.5" />\n`;
        }
      });

    // Shapes & Text
    active
      .filter((e) => e.type !== 'connector')
      .forEach((el) => {
        const escaped = escapeHtml(el.text || '');
        const safeFill = escapeHtml(sanitizeCssColor(el.color, '#fef08a'));
        const x = Number(el.x) || 0;
        const y = Number(el.y) || 0;
        const w = Number(el.width) || 0;
        const h = Number(el.height) || 0;

        if (el.type === 'circle') {
          const r = w / 2;
          svg += `  <circle cx="${x + r}" cy="${y + r}" r="${r}" fill="${safeFill}" stroke="rgba(0,0,0,0.15)" stroke-width="1.5" />\n`;
        } else {
          svg += `  <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8" fill="${safeFill}" stroke="rgba(0,0,0,0.15)" stroke-width="1.5" />\n`;
        }
        svg += `  <text x="${x + 16}" y="${y + 28}" fill="#0f172a" font-family="system-ui, sans-serif" font-size="14" font-weight="600">${escaped.slice(0, 30)}</text>\n`;
      });

    svg += `</svg>`;
    return svg;
  }

  private static buildJSONPayload(store: CRDTStore): ExportJsonPayload {
    const elements = Array.from(store.getAllElements().values()).filter((e) => !e.deleted);
    return {
      version: '2.0.0',
      exportedAt: new Date().toISOString(),
      roomName: store.roomName,
      elementsCount: elements.length,
      elements,
      votingSession: store.getVotingSession(),
      activityLog: store.getActivityLog().slice(0, 50)
    };
  }

  /**
   * Export to JSON with Schema Versioning (synchronous helper)
   */
  public static exportToJSON(store: CRDTStore): string {
    return JSON.stringify(this.buildJSONPayload(store), null, 2);
  }

  /**
   * Export Canvas to high-res PNG off the main thread via exportWorker
   */
  public static async exportToPNGAsync(elements: CanvasElement[], scale: number = 2): Promise<Blob> {
    const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost';
    return dispatchExportWorker({
      kind: 'export-png',
      elements,
      origin,
      scale
    });
  }

  /**
   * Export Canvas to escaped SVG vector off the main thread via exportWorker
   */
  public static async exportToSVGAsync(elements: CanvasElement[]): Promise<Blob> {
    const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost';
    return dispatchExportWorker({
      kind: 'export-svg',
      elements,
      origin
    });
  }

  /**
   * Serialize JSON v2 snapshot off the main thread via exportWorker
   */
  public static async exportToJSONAsync(store: CRDTStore): Promise<Blob> {
    const payload = this.buildJSONPayload(store);
    return dispatchExportWorker({
      kind: 'export-json',
      payload
    });
  }

  /**
   * Import from JSON with full ID remapping, connector endpoint rewriting,
   * data/base64 image rejection, and single-transaction atomic Undo support.
   */
  public static importFromJSON(
    jsonStr: string,
    store: CRDTStore,
    replaceExisting = false
  ): { success: boolean; importedCount: number; error?: string } {
    try {
      const data = JSON.parse(jsonStr);
      if (!data.elements || !Array.isArray(data.elements)) {
        return { success: false, importedCount: 0, error: 'Invalid file format: missing elements array' };
      }

      const activeElements = (data.elements as unknown[]).filter(isImportedElement);
      const nonConnectors = activeElements.filter((el) => el.type !== 'connector');
      const connectors = activeElements.filter((el) => el.type === 'connector');

      const idMap = new Map<string, string>();
      const groupMap = new Map<string, string>();
      let count = 0;

      store.stopCapturing();
      store.transact(() => {
        if (replaceExisting) {
          store.clearAll();
        }

        // Pass 1: Import all non-connector elements first and record oldId -> newId
        for (const el of nonConnectors) {
          const rawImageUrl = el.imageUrl ?? el.src;
          let safeImageUrl: string | undefined;

          if (rawImageUrl !== undefined && rawImageUrl !== null && String(rawImageUrl).trim() !== '') {
            const sanitized = sanitizeImageUrl(rawImageUrl);
            if (!sanitized) {
              console.warn(
                `[ExportImportManager] Skipping disallowed image URL on element "${el.id || '(unknown)'}".`
              );
              if (el.type === 'image') {
                continue;
              }
            } else {
              safeImageUrl = sanitized;
            }
          }

          let mappedGroupId: string | undefined;
          if (typeof el.groupId === 'string' && el.groupId.length > 0) {
            mappedGroupId = groupMap.get(el.groupId);
            if (!mappedGroupId) {
              mappedGroupId = `group_imp_${Date.now()}_${groupMap.size + 1}`;
              groupMap.set(el.groupId, mappedGroupId);
            }
          }

          const newId = store.createElement(
            el.type || 'sticky',
            typeof el.x === 'number' && Number.isFinite(el.x) ? el.x : 0,
            typeof el.y === 'number' && Number.isFinite(el.y) ? el.y : 0,
            typeof el.text === 'string' ? el.text : '',
            el.color,
            typeof el.width === 'number' && Number.isFinite(el.width) ? el.width : 220,
            typeof el.height === 'number' && Number.isFinite(el.height) ? el.height : 140,
            undefined,
            undefined,
            {
              rotation: el.rotation,
              opacity: el.opacity,
              locked: el.locked,
              groupId: mappedGroupId,
              borderStyle: el.borderStyle,
              borderWidth: el.borderWidth,
              borderColor: el.borderColor,
              fontSize: el.fontSize,
              fontFamily: el.fontFamily,
              textAlign: el.textAlign,
              imageUrl: safeImageUrl,
              imageCaption: el.imageCaption,
              task: el.task,
              workflowNode: el.workflowNode
            }
          );

          if (typeof el.id === 'string' && el.id.length > 0) {
            idMap.set(el.id, newId);
          }
          count++;
        }

        // Pass 2: Import connectors, rewriting fromId/toId via idMap and dropping dangling edges
        for (const conn of connectors) {
          const mappedFromId = typeof conn.fromId === 'string' ? idMap.get(conn.fromId) : undefined;
          const mappedToId = typeof conn.toId === 'string' ? idMap.get(conn.toId) : undefined;

          if (!mappedFromId || !mappedToId) {
            console.warn(
              `[ExportImportManager] Dropping connector "${conn.id || '(unknown)'}" because endpoint(s) were not found in idMap (fromId=${String(conn.fromId)}, toId=${String(conn.toId)}).`
            );
            continue;
          }

          const rawConnUrl = conn.imageUrl ?? conn.src;
          if (
            rawConnUrl !== undefined &&
            rawConnUrl !== null &&
            String(rawConnUrl).trim() !== '' &&
            !sanitizeImageUrl(rawConnUrl)
          ) {
            console.warn(
              `[ExportImportManager] Stripping disallowed image URL on connector "${conn.id || '(unknown)'}".`
            );
          }

          const newConnId = store.createElement(
            'connector',
            typeof conn.x === 'number' && Number.isFinite(conn.x) ? conn.x : 0,
            typeof conn.y === 'number' && Number.isFinite(conn.y) ? conn.y : 0,
            typeof conn.text === 'string' ? conn.text : '',
            conn.color || '#60a5fa',
            typeof conn.width === 'number' && Number.isFinite(conn.width) ? conn.width : 0,
            typeof conn.height === 'number' && Number.isFinite(conn.height) ? conn.height : 0,
            mappedFromId,
            mappedToId,
            {
              connectorType: conn.connectorType,
              connectorStyle: conn.connectorStyle,
              connectorLabel: conn.connectorLabel,
              arrowStart: conn.arrowStart,
              arrowEnd: conn.arrowEnd,
              opacity: conn.opacity,
              locked: conn.locked
            }
          );

          if (typeof conn.id === 'string' && conn.id.length > 0) {
            idMap.set(conn.id, newConnId);
          }
          count++;
        }
      }, store.localOrigin);
      store.stopCapturing();

      return { success: true, importedCount: count };
    } catch (err: unknown) {
      return { success: false, importedCount: 0, error: getErrorMessage(err, 'Failed to import JSON') };
    }
  }

  /**
   * Export Tasks to CSV format
   */
  public static exportTasksToCSV(elements: CanvasElement[]): string {
    const tasks = elements.filter((e) => !e.deleted && e.task);
    let csv = 'ID,Title,Assignee,Priority,Status,DueDate,Completed,Color,X,Y\n';

    tasks.forEach((t) => {
      const id = escapeCsvCell(t.id);
      const title = escapeCsvCell(t.task?.title || t.text);
      const assignee = escapeCsvCell(t.task?.assignee || 'Unassigned');
      const priority = escapeCsvCell(t.task?.priority || 'medium');
      const status = escapeCsvCell(t.task?.status || 'todo');
      const dueDate = escapeCsvCell(t.task?.dueDate || '');
      const completed = t.task?.completed ? 'true' : 'false';
      const color = escapeCsvCell(sanitizeCssColor(t.color, '#fef08a'));
      const x = Number.isFinite(Number(t.x)) ? String(Number(t.x)) : '0';
      const y = Number.isFinite(Number(t.y)) ? String(Number(t.y)) : '0';
      csv += `${id},${title},${assignee},${priority},${status},${dueDate},${completed},${color},${x},${y}\n`;
    });

    return csv;
  }

  /**
   * Trigger Download of any blob/text content in browser
   */
  public static triggerDownload(content: string | Blob, filename: string, mimeType: string): void {
    const blob = content instanceof Blob ? content : new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
