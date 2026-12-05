import type { AppInstance } from './types';

/**
 * Repositions the floating inline textarea overlay to match the edited element's screen bounds.
 */
export function updateTextEditorPosition(app: AppInstance): void {
  if (!app.activeEditingId) return;
  const el = app.store.getAllElements().get(app.activeEditingId);
  if (!el) return;

  const s = app.engine.worldToScreen(el.x, el.y);
  const cam = app.engine.getCamera();
  const overlay = app.textEditorOverlay;

  const pad = Math.max(8, 14 * cam.zoom);
  overlay.style.left = `${s.x + pad}px`;
  overlay.style.top = `${s.y + pad}px`;
  overlay.style.width = `${Math.max(80, (el.width - 28) * cam.zoom)}px`;
  overlay.style.height = `${Math.max(40, (el.height - 38) * cam.zoom)}px`;
  overlay.style.fontSize = `${Math.max(11, 14 * cam.zoom)}px`;
}

/**
 * Closes and detaches event handlers from the inline text editor overlay.
 */
export function closeTextEditor(app: AppInstance): void {
  app.activeEditingId = null;
  app.textEditorOverlay.style.display = 'none';
  app.textEditorOverlay.oninput = null;
  app.textEditorOverlay.onblur = null;
  app.textEditorOverlay.onkeydown = null;
}

/**
 * Opens the floating inline text editor over an editable canvas element and streams Yjs diffs.
 */
export function openTextEditor(app: AppInstance, id: string): void {
  const el = app.store.getAllElements().get(id);
  if (!el) return;

  app.activeEditingId = id;
  const overlay = app.textEditorOverlay;
  overlay.value = el.text;
  overlay.style.display = 'block';

  updateTextEditorPosition(app);

  overlay.focus();
  overlay.select();

  overlay.oninput = () => {
    if (app.activeEditingId === id) {
      app.store.updateElementTextDiff(id, overlay.value);
    }
  };

  const commit = () => {
    if (app.activeEditingId === id) {
      app.store.updateElementTextDiff(id, overlay.value);
      closeTextEditor(app);
    }
  };

  overlay.onblur = commit;
  overlay.onkeydown = (e) => {
    if (e.key === 'Escape') {
      closeTextEditor(app);
    } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      commit();
    }
  };
}
