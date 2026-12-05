import type { MediaWorkerResponse } from '../workers/mediaWorker';

export interface CompressedImageResult {
  blob: Blob;
  width: number;
  height: number;
}

export interface UploadedImageResult {
  url: string;
  width: number;
  height: number;
}

interface PendingJob {
  resolve: (result: CompressedImageResult) => void;
  reject: (err: Error) => void;
}

let workerInstance: Worker | null = null;
let nextRequestId = 1;
const pendingJobs = new Map<number, PendingJob>();

function rejectAllPending(reason: string): void {
  const err = new Error(reason);
  for (const job of pendingJobs.values()) {
    job.reject(err);
  }
  pendingJobs.clear();
}

function getMediaWorker(): Worker {
  if (workerInstance) return workerInstance;

  if (typeof Worker === 'undefined') {
    throw new Error('Web Workers are not supported in this environment.');
  }

  const worker = new Worker(new URL('../workers/mediaWorker.ts', import.meta.url), {
    type: 'module'
  });

  worker.onmessage = (event: MessageEvent<MediaWorkerResponse>) => {
    const msg = event.data;
    if (!msg || typeof msg.id !== 'number') return;

    const job = pendingJobs.get(msg.id);
    if (!job) return;
    pendingJobs.delete(msg.id);

    if ('error' in msg) {
      job.reject(new Error(msg.error || 'Worker failed to compress image.'));
      return;
    }

    const blob = new Blob([msg.buffer], { type: msg.mimeType || 'image/webp' });
    job.resolve({
      blob,
      width: msg.width,
      height: msg.height
    });
  };

  worker.onerror = (event: ErrorEvent) => {
    const detail = event?.message || 'Media worker encountered an unexpected error.';
    if (workerInstance === worker) {
      workerInstance = null;
    }
    try {
      worker.terminate();
    } catch {
      // ignore termination failure
    }
    rejectAllPending(detail);
  };

  workerInstance = worker;
  return worker;
}

/**
 * Resizes (max 1600px longest edge) and compresses an image Blob to WebP off the main thread.
 * Transfers binary ArrayBuffers cleanly with zero base64 encoding.
 */
export async function compressImageInWorker(file: Blob): Promise<CompressedImageResult> {
  if (!file || !(file instanceof Blob) || file.size === 0) {
    throw new Error('Invalid or empty image file.');
  }
  if (file.type && !file.type.startsWith('image/')) {
    throw new Error(`Unsupported file type "${file.type}". Expected an image.`);
  }

  const buffer = await file.arrayBuffer();
  if (buffer.byteLength === 0) {
    throw new Error('Image buffer is empty.');
  }

  const worker = getMediaWorker();
  const id = nextRequestId++;

  return new Promise<CompressedImageResult>((resolve, reject) => {
    pendingJobs.set(id, { resolve, reject });
    try {
      worker.postMessage(
        {
          id,
          buffer,
          mimeType: file.type || 'image/png',
          maxEdge: 1600,
          quality: 0.82
        },
        [buffer]
      );
    } catch (err) {
      pendingJobs.delete(id);
      reject(err instanceof Error ? err : new Error('Failed to post image buffer to worker.'));
    }
  });
}

/**
 * Compresses an image off-thread via `mediaWorker.ts` and uploads raw WebP binary to `POST /api/upload`.
 * Returns `{ url, width, height }` without storing base64 or `data:` URIs.
 */
export async function processAndUploadImage(
  file: File | Blob,
  apiBaseUrl: string = '',
  roomId?: string
): Promise<UploadedImageResult> {
  const { blob, width, height } = await compressImageInWorker(file);

  const normalizedBase = apiBaseUrl ? apiBaseUrl.replace(/\/+$/, '') : '';
  const query = roomId ? `?roomId=${encodeURIComponent(roomId)}` : '';
  const uploadUrl = `${normalizedBase}/api/upload${query}`;

  const response = await fetch(uploadUrl, {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'Content-Type': blob.type || 'image/webp'
    },
    body: blob
  });

  if (!response.ok) {
    let errorDetail = `HTTP ${response.status}`;
    try {
      const errJson = (await response.json()) as { error?: string };
      if (errJson?.error) errorDetail = errJson.error;
    } catch {
      try {
        const errText = await response.text();
        if (errText) errorDetail = errText;
      } catch {
        // ignore body read error
      }
    }
    throw new Error(`Media upload failed (${response.status}): ${errorDetail}`);
  }

  const payload = (await response.json()) as { url?: string };
  if (!payload || typeof payload.url !== 'string' || payload.url.length === 0) {
    throw new Error('Upload server returned an invalid response without a media url.');
  }
  if (payload.url.startsWith('data:')) {
    throw new Error('Upload server returned a disallowed data URI.');
  }

  return {
    url: payload.url,
    width,
    height
  };
}

export function disposeMediaWorker(): void {
  if (workerInstance) {
    workerInstance.terminate();
    workerInstance = null;
  }
  rejectAllPending('Media worker disposed.');
}
