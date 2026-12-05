import { CollaborativeToolbar } from '../components/toolbar';
import type { StudioRail } from '../components/studioRail';
import type { SyncDebuggerDrawer } from '../components/syncDebugger';
import type { LayersPanel } from '../components/layersPanel';
import type { PresentationMode } from '../components/presentationMode';
import type { CollaborationUi } from '../components/collaborationUi';
import type { AiDrawer } from '../components/aiDrawer';
import type { CRDTStore } from '../store/crdt';
import type { CanvasEngine } from '../canvas/controller';
import { showAlert } from '../components/studioModal';
import { ExportImportManager } from '../utils/exportImport';
import { toggleTheme } from '../utils/theme';
import { placeTemplate, TEMPLATES_GALLERY } from '../templates/gallery';
import type { BeforeInstallPromptEvent } from '../types/canvas';
import type { AddElementFn, ShowToastFn } from './types';

export interface PrimaryElementActions {
  deleteSelected: () => void;
  duplicateSelected: () => void;
  groupSelected: () => void;
  ungroupSelected: () => void;
  alignSelected: (alignment: 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom') => void;
  distributeSelected: (dir: 'horizontal' | 'vertical') => void;
  bringToFront: () => void;
  sendToBack: () => void;
  toggleLock: () => void;
}

/**
 * Builds reusable selection mutation actions shared by the top toolbar and property inspector.
 */
export function createPrimaryElementActions(
  store: CRDTStore,
  engine: CanvasEngine,
  showToast: ShowToastFn
): PrimaryElementActions {
  return {
    deleteSelected: () => {
      const selIds = engine.getSelectedIds();
      if (selIds.length > 0) {
        store.deleteElements(selIds);
        engine.setSelectedIds([]);
      }
    },
    duplicateSelected: () => {
      const selIds = engine.getSelectedIds();
      if (selIds.length > 0) {
        const newIds = store.duplicateElements(selIds);
        engine.setSelectedIds(newIds);
        showToast(`Duplicated ${newIds.length} element(s)`, 'success');
      }
    },
    groupSelected: () => {
      const selIds = engine.getSelectedIds();
      if (selIds.length > 1) {
        const gid = store.groupElements(selIds);
        showToast(`Grouped ${selIds.length} items (ID: ${gid.slice(0, 8)})`, 'success');
      }
    },
    ungroupSelected: () => {
      const selId = engine.getSelectedId();
      if (selId) {
        const el = store.getAllElements().get(selId);
        if (el?.groupId) {
          store.ungroupElements(el.groupId);
          showToast('Elements ungrouped', 'info');
        }
      }
    },
    alignSelected: (alignment) => {
      const selIds = engine.getSelectedIds();
      if (selIds.length > 1) {
        store.alignElements(selIds, alignment);
        showToast(`Aligned ${alignment}`, 'info');
      }
    },
    distributeSelected: (dir) => {
      const selIds = engine.getSelectedIds();
      if (selIds.length > 2) {
        store.distributeElements(selIds, dir);
        showToast(`Distributed ${dir}`, 'info');
      }
    },
    bringToFront: () => {
      const selId = engine.getSelectedId();
      if (selId) store.bringToFront(selId);
    },
    sendToBack: () => {
      const selId = engine.getSelectedId();
      if (selId) store.sendToBack(selId);
    },
    toggleLock: () => {
      const selIds = engine.getSelectedIds();
      if (selIds.length === 0) return;
      const elements = store.getAllElements();
      const firstEl = elements.get(selIds[0]);
      const nextLocked = !firstEl?.locked;
      store.transact(() => {
        selIds.forEach((id) => store.updateElement(id, { locked: nextLocked }));
      });
      showToast(nextLocked ? `Locked ${selIds.length} element(s)` : `Unlocked ${selIds.length} element(s)`, 'info');
    }
  };
}

export interface PrimaryToolbarWiringDeps {
  toolbarContainer: HTMLElement;
  roomParam: string;
  store: CRDTStore;
  engine: CanvasEngine;
  actions: PrimaryElementActions;
  getStudioRail: () => StudioRail | null;
  layersPanel: LayersPanel;
  aiDrawer: AiDrawer;
  collabUi: CollaborationUi;
  presentationMode: PresentationMode;
  syncDrawer: SyncDebuggerDrawer;
  onAddElement: AddElementFn;
  onSimulate1000Workers: () => void;
  onToggleDualClient: () => void;
  onShare: () => void;
  onBackToDashboard: () => void;
  getDeferredPwaPrompt: () => BeforeInstallPromptEvent | null;
  clearDeferredPwaPrompt: () => void;
  showToast: ShowToastFn;
}

/**
 * Instantiates `CollaborativeToolbar` and wires all menu, export, zoom, and view controls.
 */
export function createPrimaryToolbar(deps: PrimaryToolbarWiringDeps): CollaborativeToolbar {
  const { toolbarContainer, store, engine, actions, showToast } = deps;

  const runExport = async (
    toolbar: CollaborativeToolbar,
    busyLabel: string,
    title: string,
    fallbackMsg: string,
    fn: () => Promise<void>
  ) => {
    toolbar.setExportBusy(true, busyLabel);
    try {
      await fn();
    } catch (err) {
      const msg = err instanceof Error ? err.message : fallbackMsg;
      await showAlert({ title, message: msg, tone: 'danger' });
    } finally {
      toolbar.setExportBusy(false);
    }
  };

  const toolbar: CollaborativeToolbar = new CollaborativeToolbar(toolbarContainer, {
    onToolSelect: (tool) => {
      engine.setTool(tool);
      deps.getStudioRail()?.setTool(tool);
    },
    onAddElement: (type, color) => deps.onAddElement(store, engine, type, color),
    onColorChange: (color) => {
      const selIds = engine.getSelectedIds();
      selIds.forEach((id) => store.updateElementColor(id, color));
      deps.getStudioRail()?.setColor(color);
    },
    onUndo: () => store.undo(),
    onRedo: () => store.redo(),
    onDeleteSelected: actions.deleteSelected,
    onDuplicateSelected: actions.duplicateSelected,
    onGroupSelected: actions.groupSelected,
    onUngroupSelected: actions.ungroupSelected,
    onAlign: actions.alignSelected,
    onDistribute: actions.distributeSelected,
    onBringToFront: actions.bringToFront,
    onSendToBack: actions.sendToBack,
    onLockToggle: actions.toggleLock,
    onToggleSnapGrid: () => {
      const on = engine.toggleSnapToGrid();
      showToast(on ? 'Snap to Grid: ON (20px)' : 'Snap to Grid: OFF', 'info');
      return on;
    },
    onToggleLayers: () => deps.layersPanel.toggle(),
    onToggleAi: () => deps.aiDrawer.toggle(),
    onToggleComments: () => deps.collabUi.togglePanel('comments'),
    onToggleVoting: () => deps.collabUi.togglePanel('voting'),
    onToggleTasks: () => deps.collabUi.togglePanel('tasks'),
    onToggleTimeline: () => deps.collabUi.togglePanel('timeline'),
    onStartPresentation: () => deps.presentationMode.startPresentation(),
    onSpawn500: (count) => {
      const cam = engine.getCamera();
      store.spawnStressTest(count, cam.x, cam.y);
    },
    onSimulate1000Workers: deps.onSimulate1000Workers,
    onClearBoard: () => {
      store.clearAll();
      engine.setSelectedIds([]);
      toolbar.updateSelectionState(false, 0);
    },
    onToggleDualClient: deps.onToggleDualClient,
    onResetView: () => engine.setCamera(0, 0, 1.0),
    onToggleDebugger: () => deps.syncDrawer.toggle(),
    onFitContent: () => engine.fitToContent(),
    onZoomIn: () => {
      const cam = engine.getCamera();
      engine.setCamera(cam.x, cam.y, Math.min(4.0, cam.zoom * 1.2));
    },
    onZoomOut: () => {
      const cam = engine.getCamera();
      engine.setCamera(cam.x, cam.y, Math.max(0.15, cam.zoom / 1.2));
    },
    onZoomReset: () => {
      const cam = engine.getCamera();
      engine.setCamera(cam.x, cam.y, 1.0);
    },
    onToggleMinimap: () => {
      const on = engine.toggleMinimap();
      showToast(on ? 'Minimap Enabled' : 'Minimap Hidden', 'info');
    },
    onExportPNG: async () => {
      await runExport(toolbar, 'Exporting PNG...', 'PNG Export Failed', 'Failed to export PNG.', async () => {
        const elements = Array.from(store.getAllElements().values());
        const blob = await ExportImportManager.exportToPNGAsync(elements);
        ExportImportManager.triggerDownload(blob, `canvas_export_${Date.now()}.png`, 'image/png');
        showToast('Canvas Exported to PNG', 'success');
      });
    },
    onExportSVG: async () => {
      await runExport(toolbar, 'Exporting SVG...', 'SVG Export Failed', 'Failed to export SVG.', async () => {
        const elements = Array.from(store.getAllElements().values());
        const blob = await ExportImportManager.exportToSVGAsync(elements);
        ExportImportManager.triggerDownload(blob, `canvas_vector_${Date.now()}.svg`, 'image/svg+xml');
        showToast('Canvas Exported to SVG Vector', 'success');
      });
    },
    onExportPDF: () => {
      window.print();
    },
    onExportMarkdown: () => {
      const md = store.exportToMarkdown();
      ExportImportManager.triggerDownload(md, `canvas_notes_${Date.now()}.md`, 'text/markdown');
      showToast('Notes Exported to Markdown', 'success');
    },
    onExportJSON: async () => {
      await runExport(toolbar, 'Exporting JSON...', 'JSON Export Failed', 'Failed to export JSON v2.', async () => {
        const blob = await ExportImportManager.exportToJSONAsync(store);
        ExportImportManager.triggerDownload(blob, `canvas_board_${Date.now()}.json`, 'application/json');
        showToast('Board Exported to JSON', 'success');
      });
    },
    onExportCSV: () => {
      const csv = ExportImportManager.exportTasksToCSV(Array.from(store.getAllElements().values()));
      ExportImportManager.triggerDownload(csv, `canvas_tasks_${Date.now()}.csv`, 'text/csv');
      showToast('Tasks Exported to CSV', 'success');
    },
    onImportJSON: () => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.json';
      input.onchange = (e) => {
        const file = (e.target as HTMLInputElement).files?.[0];
        if (file) {
          const reader = new FileReader();
          reader.onload = (loadEvt) => {
            const content = loadEvt.target?.result as string;
            if (content) {
              const res = ExportImportManager.importFromJSON(content, store, false);
              if (res.success) {
                showToast(`Imported ${res.importedCount} elements onto canvas!`, 'success');
              } else {
                showToast(`Import error: ${res.error}`, 'danger');
              }
            }
          };
          reader.readAsText(file);
        }
      };
      input.click();
    },
    onShare: deps.onShare,
    onToggleTheme: () => {
      const next = toggleTheme();
      showToast(`Switched to ${next} theme`, 'info');
    },
    onBackToDashboard: deps.onBackToDashboard,
    onInstallApp: () => {
      const promptEvt = deps.getDeferredPwaPrompt();
      if (promptEvt) {
        void promptEvt.prompt();
        void promptEvt.userChoice.then((choice) => {
          if (choice.outcome === 'accepted') {
            showToast('CollabCanvas installed as native app!', 'success');
          }
          deps.clearDeferredPwaPrompt();
        });
      } else {
        showToast('App is ready! Use your browser address bar icon or Menu to install.', 'info');
      }
    }
  });

  return toolbar;
}

/**
 * Seeds starter notes, shapes, and connectors or places the requested template on an empty board.
 */
export function seedEmptyBoardContent(
  store: CRDTStore,
  templateKey: string | undefined
): void {
  if (templateKey && TEMPLATES_GALLERY[templateKey] && store.getAllElements().size === 0) {
    placeTemplate(templateKey, store, { x: 0, y: 0 });
  } else if (store.getAllElements().size === 0) {
    const id1 = store.createElement(
      'sticky',
      -260,
      -100,
      'CollabCanvas 2.0 — AI-Powered Collaborative Workspace',
      '#fef08a',
      260,
      140
    );
    const id2 = store.createElement(
      'sticky',
      80,
      -100,
      'Offline-First CRDT: Edit concurrently offline for ~5 mins — character diffs merge without data loss!',
      '#bfdbfe',
      270,
      140
    );
    const id3 = store.createElement(
      'rectangle',
      -260,
      100,
      '⚡ Automated Workflow Node',
      '#bbf7d0',
      260,
      110,
      undefined,
      undefined,
      {
        workflowNode: { nodeType: 'trigger', label: 'Start Trigger' }
      }
    );
    const id4 = store.createElement(
      'circle',
      140,
      90,
      'Outcome State',
      '#fbcfe8',
      140,
      140
    );
    store.createElement('connector', 0, 0, 'data link', '#60a5fa', 0, 0, id1, id3, {
      connectorType: 'elbow'
    });
    store.createElement('connector', 0, 0, 'dispatch', '#ec4899', 0, 0, id2, id4, {
      connectorType: 'curved'
    });
  }
}
