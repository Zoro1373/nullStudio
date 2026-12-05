import type { StudioRail } from '../components/studioRail';
import type { AddElementFn, AppInstance, ShowToastFn } from './types';

export interface GlobalShortcutDeps {
  isCanvasReady: () => boolean;
  getPrimaryApp: () => AppInstance | undefined;
  getSecondaryApp: () => AppInstance | null;
  getActiveApp: () => AppInstance;
  getStudioRail: () => StudioRail | null;
  onAddElement: AddElementFn;
  showToast: ShowToastFn;
}

/**
 * Attaches keyboard shortcuts for panning (`Space`), undo/redo, duplicate, grouping,
 * delete, fit-to-content, and single-key drawing tools.
 */
export function bindGlobalCanvasShortcuts(deps: GlobalShortcutDeps): void {
  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space') {
      deps.getPrimaryApp()?.engine.setSpacePan(false);
      deps.getSecondaryApp()?.engine.setSpacePan(false);
    }
  });

  window.addEventListener('keydown', (e) => {
    const canvasViewEl = document.getElementById('canvasView');
    if (!deps.isCanvasReady() || !canvasViewEl || canvasViewEl.style.display === 'none') return;
    if (document.body.classList.contains('presentation-mode-active')) return;
    const targetEl = e.target as HTMLElement | null;
    if (
      e.target instanceof HTMLInputElement ||
      e.target instanceof HTMLTextAreaElement ||
      targetEl?.isContentEditable
    ) {
      return;
    }

    const app = deps.getActiveApp();
    if (!app) return;
    const primaryApp = deps.getPrimaryApp();
    const isBob = app === deps.getSecondaryApp();
    const key = e.key.toLowerCase();

    if (e.code === 'Space' && !e.repeat) {
      e.preventDefault();
      app.engine.setSpacePan(true);
      return;
    }

    if ((e.ctrlKey || e.metaKey) && key === 'z') {
      e.preventDefault();
      if (e.shiftKey) app.store.redo();
      else app.store.undo();
      return;
    } else if ((e.ctrlKey || e.metaKey) && key === 'y') {
      e.preventDefault();
      app.store.redo();
      return;
    }

    if ((e.ctrlKey || e.metaKey) && key === 'd') {
      e.preventDefault();
      const selIds = app.engine.getSelectedIds();
      if (selIds.length > 0) {
        const dup = app.store.duplicateElements(selIds);
        app.engine.setSelectedIds(dup);
        deps.showToast(`Duplicated ${dup.length} element(s)`, 'success');
      }
      return;
    }

    if ((e.ctrlKey || e.metaKey) && key === 'a') {
      e.preventDefault();
      app.engine.selectAll();
      return;
    }

    if ((e.ctrlKey || e.metaKey) && key === 'g') {
      e.preventDefault();
      const selIds = app.engine.getSelectedIds();
      if (e.shiftKey) {
        const selId = app.engine.getSelectedId();
        if (selId) {
          const el = app.store.getAllElements().get(selId);
          if (el?.groupId) {
            app.store.ungroupElements(el.groupId);
            deps.showToast('Ungrouped elements', 'info');
          }
        }
      } else if (selIds.length > 1) {
        app.store.groupElements(selIds);
        deps.showToast(`Grouped ${selIds.length} elements`, 'success');
      }
      return;
    }

    if (e.key === 'Delete' || e.key === 'Backspace') {
      const selIds = app.engine.getSelectedIds();
      if (selIds.length > 0) {
        e.preventDefault();
        app.store.deleteElements(selIds);
        app.engine.setSelectedIds([]);
      }
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      app.engine.setSelectedId(null);
      app.engine.setTool('select');
      if (!isBob) {
        primaryApp?.toolbar.setTool('select');
        deps.getStudioRail()?.setTool('select');
      }
      return;
    }

    if (key === '0' || (e.shiftKey && (key === '1' || e.key === '!'))) {
      e.preventDefault();
      app.engine.fitToContent();
      deps.showToast(`Framed ${isBob ? "Bob's" : 'whole'} process to screen`, 'info');
      return;
    }

    if (!e.ctrlKey && !e.altKey && !e.metaKey) {
      const syncPrimaryTool = (tool: 'select' | 'sticky' | 'rectangle' | 'circle' | 'text' | 'connector' | 'frame' | 'pan') => {
        app.engine.setTool(tool);
        if (!isBob) {
          primaryApp?.toolbar.setTool(tool);
          deps.getStudioRail()?.setTool(tool);
        }
      };

      if (key === 'v') {
        syncPrimaryTool('select');
      } else if (key === 'n') {
        syncPrimaryTool('sticky');
        deps.onAddElement(app.store, app.engine, 'sticky', isBob ? '#fbcfe8' : '#fef08a');
      } else if (key === 'r') {
        syncPrimaryTool('rectangle');
        deps.onAddElement(app.store, app.engine, 'rectangle', isBob ? '#f472b6' : '#bbf7d0');
      } else if (key === 'c') {
        syncPrimaryTool('circle');
        deps.onAddElement(app.store, app.engine, 'circle', isBob ? '#ec4899' : '#fbcfe8');
      } else if (key === 't') {
        syncPrimaryTool('text');
        deps.onAddElement(app.store, app.engine, 'text', '#ffffff');
      } else if (key === 'l') {
        syncPrimaryTool('connector');
      } else if (key === 'f') {
        syncPrimaryTool('frame');
        deps.onAddElement(app.store, app.engine, 'frame', '#334155');
      } else if (key === 'h') {
        syncPrimaryTool('pan');
      }
    }
  });
}
