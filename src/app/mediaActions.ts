import { showAlert } from '../components/studioModal';
import type { PropertyInspector } from '../components/propertyInspector';
import type { StudioRail } from '../components/studioRail';
import { processAndUploadImage } from '../utils/mediaPipeline';
import type { AppInstance, ShowToastFn } from './types';

/**
 * Checks whether a dropped or selected `File` is a supported raster image format.
 */
export function isValidRasterImageFile(file: File): boolean {
  if (!file || file.size <= 0) return false;
  if (file.type) {
    return /^image\/(png|jpeg|jpg|webp|gif|bmp|avif)$/i.test(file.type);
  }
  return /\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(file.name || '');
}

/**
 * Scales natural image dimensions down cleanly to fit within `maxEdge` pixels.
 */
export function computeInitialImageDisplaySize(
  naturalWidth: number,
  naturalHeight: number,
  maxEdge: number = 420
): { width: number; height: number } {
  if (!Number.isFinite(naturalWidth) || !Number.isFinite(naturalHeight) || naturalWidth <= 0 || naturalHeight <= 0) {
    return { width: 320, height: 220 };
  }
  const longest = Math.max(naturalWidth, naturalHeight);
  if (longest <= maxEdge) {
    return { width: Math.round(naturalWidth), height: Math.round(naturalHeight) };
  }
  const scale = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(naturalWidth * scale)),
    height: Math.max(1, Math.round(naturalHeight * scale))
  };
}

/**
 * Creates a CRDT image element at `centerWorld` and synchronizes selection/inspector state.
 */
export function insertUploadedImageElement(
  app: AppInstance,
  isPrimary: boolean,
  propertyInspector: PropertyInspector | null,
  studioRail: StudioRail | null,
  url: string,
  naturalWidth: number,
  naturalHeight: number,
  caption: string,
  centerWorld: { x: number; y: number }
): string {
  const { width, height } = computeInitialImageDisplaySize(naturalWidth, naturalHeight, 420);
  const x = Math.round(centerWorld.x - width / 2);
  const y = Math.round(centerWorld.y - height / 2);

  let createdId = '';
  app.store.stopCapturing();
  app.store.transact(() => {
    createdId = app.store.createElement(
      'image',
      x,
      y,
      caption || 'Image',
      '#ffffff',
      width,
      height,
      undefined,
      undefined,
      {
        imageUrl: url,
        imageCaption: caption
      }
    );
  }, app.store.localOrigin);
  app.store.stopCapturing();

  const elements = app.store.getAllElements();
  app.engine.patchElements(elements, new Set([createdId]));
  if (isPrimary) {
    propertyInspector?.setElementsMap(elements);
  }
  app.engine.setSelectedId(createdId);
  app.engine.setTool('select');
  app.toolbar.setTool('select');
  if (isPrimary) {
    studioRail?.setTool('select');
  }
  return createdId;
}

/**
 * Validates, WebP-compresses via Web Worker, uploads to `/api/upload`, and inserts onto the canvas.
 */
export async function uploadAndInsertImageFile(
  app: AppInstance,
  isPrimary: boolean,
  propertyInspector: PropertyInspector | null,
  studioRail: StudioRail | null,
  showToast: ShowToastFn,
  file: File,
  targetCenterWorld?: { x: number; y: number }
): Promise<void> {
  if (!isValidRasterImageFile(file)) {
    await showAlert({
      title: 'Unsupported Image File',
      message: `"${file?.name || 'Selected file'}" is not a supported raster image (PNG, JPEG, WebP, GIF, BMP, or AVIF).`,
      tone: 'danger'
    });
    return;
  }

  studioRail?.setMediaUploading(true, `Optimizing ${file.name} to WebP...`);
  try {
    const uploaded = await processAndUploadImage(file, '', app.store.roomName);
    const center = targetCenterWorld ?? app.engine.getCamera();
    insertUploadedImageElement(
      app,
      isPrimary,
      propertyInspector,
      studioRail,
      uploaded.url,
      uploaded.width,
      uploaded.height,
      file.name,
      center
    );
    studioRail?.addMediaAsset({
      url: uploaded.url,
      name: file.name,
      width: uploaded.width,
      height: uploaded.height
    });
    showToast(`Uploaded "${file.name}" (${uploaded.width}×${uploaded.height} WebP)`, 'success');
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'Unexpected upload error.';
    await showAlert({
      title: 'Image Upload Failed',
      message: `Could not process and upload "${file.name}": ${detail}`,
      tone: 'danger'
    });
  } finally {
    studioRail?.setMediaUploading(false);
  }
}
