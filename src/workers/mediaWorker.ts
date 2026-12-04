export interface MediaWorkerRequest {
  id: number;
  buffer: ArrayBuffer;
  mimeType: string;
  maxEdge?: number;
  quality?: number;
}

export interface MediaWorkerSuccessResponse {
  id: number;
  ok: true;
  buffer: ArrayBuffer;
  mimeType: string;
  width: number;
  height: number;
}

export interface MediaWorkerErrorResponse {
  id: number;
  ok: false;
  error: string;
}

export type MediaWorkerResponse = MediaWorkerSuccessResponse | MediaWorkerErrorResponse;

interface WorkerGlobalLike {
  onmessage: ((event: MessageEvent<MediaWorkerRequest>) => void) | null;
  postMessage(message: MediaWorkerResponse, transfer?: Transferable[]): void;
}

const DEFAULT_MAX_EDGE = 1600;
const DEFAULT_WEBP_QUALITY = 0.82;

const workerScope = self as unknown as WorkerGlobalLike;

workerScope.onmessage = async (event: MessageEvent<MediaWorkerRequest>) => {
  const { id, buffer, mimeType, maxEdge, quality } = event.data;

  try {
    if (!buffer || buffer.byteLength === 0) {
      throw new Error('Empty image payload');
    }

    const inputBlob = new Blob([buffer], { type: mimeType || 'application/octet-stream' });
    const bitmap = await createImageBitmap(inputBlob);

    try {
      const srcWidth = bitmap.width;
      const srcHeight = bitmap.height;
      if (srcWidth <= 0 || srcHeight <= 0) {
        throw new Error('Decoded image has invalid dimensions');
      }

      const limit = Number.isFinite(maxEdge) && (maxEdge as number) > 0 ? (maxEdge as number) : DEFAULT_MAX_EDGE;
      const longestEdge = Math.max(srcWidth, srcHeight);
      let targetWidth = srcWidth;
      let targetHeight = srcHeight;

      // Clamp longest edge to <= maxEdge without upscaling smaller images
      if (longestEdge > limit) {
        const scale = limit / longestEdge;
        targetWidth = Math.max(1, Math.round(srcWidth * scale));
        targetHeight = Math.max(1, Math.round(srcHeight * scale));
      }

      if (typeof OffscreenCanvas === 'undefined') {
        throw new Error('OffscreenCanvas is unavailable in this worker environment');
      }

      const canvas = new OffscreenCanvas(targetWidth, targetHeight);
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new Error('Failed to acquire 2D context on OffscreenCanvas');
      }

      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bitmap, 0, 0, targetWidth, targetHeight);

      const q =
        typeof quality === 'number' && Number.isFinite(quality)
          ? Math.min(1, Math.max(0.05, quality))
          : DEFAULT_WEBP_QUALITY;

      const outBlob = await canvas.convertToBlob({ type: 'image/webp', quality: q });
      const outBuffer = await outBlob.arrayBuffer();

      workerScope.postMessage(
        {
          id,
          ok: true,
          buffer: outBuffer,
          mimeType: outBlob.type || 'image/webp',
          width: targetWidth,
          height: targetHeight
        },
        [outBuffer]
      );
    } finally {
      bitmap.close();
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to process image in worker';
    workerScope.postMessage({
      id,
      ok: false,
      error: message
    });
  }
};
