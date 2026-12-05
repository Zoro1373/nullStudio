import { CRDTStore } from '../store/crdt';
import { CanvasEngine } from '../canvas/controller';
import { TelemetryHUD } from '../components/telemetry';
import type { CollaborativeToolbar } from '../components/toolbar';
import type { UserPresence } from '../types/canvas';
import { closeTextEditor, openTextEditor, updateTextEditorPosition } from './textEditorOverlay';
import type { AddElementFn, AppInstance, ShowToastFn } from './types';

export interface SecondaryClientDeps {
  roomName: string;
  wsServerUrl: string;
  primaryToolbar: CollaborativeToolbar;
  onActivateSecondary: () => void;
  isDualMode: () => boolean;
  onDualPeerUpdate: (peer: UserPresence) => void;
  onSecondaryPeersChange: (peers: Map<number, UserPresence>) => void;
  onUploadFile: (app: AppInstance, file: File, worldPos: { x: number; y: number }) => Promise<void>;
  onAddElement: AddElementFn;
  showToast: ShowToastFn;
}

/**
 * Initializes the secondary ("Bob / Client B") split-pane CRDT store, Pixi/2D canvas, and toolbar buttons.
 */
export function createSecondaryClient(deps: SecondaryClientDeps): AppInstance {
  const secContainer = document.getElementById('secondaryCanvasContainer')!;
  const secHudContainer = document.getElementById('secondaryHudContainer')!;
  const secOverlay = document.getElementById('secondaryTextEditorOverlay') as HTMLTextAreaElement;
  const secondaryPanel = document.getElementById('secondaryClientPanel');

  secondaryPanel?.addEventListener('pointerenter', deps.onActivateSecondary);
  secondaryPanel?.addEventListener('pointerdown', deps.onActivateSecondary);

  const store = new CRDTStore({
    roomName: deps.roomName,
    userName: 'Bob (Client B)',
    userColor: '#ec4899',
    serverUrl: deps.wsServerUrl,
    enableWebrtc: false
  });

  let secondaryApp: AppInstance | null = null;

  const engine = new CanvasEngine({
    onElementMoved: (id, x, y) => store.updateElementPosition(id, x, y),
    onElementsMoved: (ids, dx, dy) => store.moveElements(ids, dx, dy),
    onElementsMovedBatch: (updates) => store.updateElementsPositions(updates),
    onElementResized: (id, x, y, width, height) => store.updateElement(id, { x, y, width, height }),
    onElementRotated: (id, rotation) => store.updateElement(id, { rotation }),
    onDragStart: () => store.stopCapturing(),
    onDragEnd: () => store.stopCapturing(),
    onRequestEdit: (id) => {
      if (secondaryApp) openTextEditor(secondaryApp, id);
    },
    onResolveConflict: (id, keepOther) => {
      store.resolveConflict(id, keepOther);
      deps.showToast(keepOther ? 'Restored local alternative value' : 'Kept merged value', 'info');
    },
    onStatsUpdate: (stats) => secondaryApp?.hud.setStats(stats),
    onCursorMove: (x, y, sel) => {
      store.updateCursor(x, y, sel);
      if (deps.isDualMode()) {
        deps.onDualPeerUpdate({
          name: 'Bob (Client B)',
          color: '#ec4899',
          cursor: { x: Math.round(x), y: Math.round(y) },
          selectedIds: sel
        });
      }
    },
    onCreateConnector: (fromId, toId) => {
      store.createElement('connector', 0, 0, '', '#ec4899', 0, 0, fromId, toId);
      engine.setTool('select');
    },
    onFileDrop: (file, worldX, worldY) => {
      if (secondaryApp) {
        void deps.onUploadFile(secondaryApp, file, { x: worldX, y: worldY });
      }
    },
    onSelectionChange: (selectedIds) => {
      store.updateCursor(
        store.wsProvider?.awareness.getLocalState()?.user?.cursor?.x || 0,
        store.wsProvider?.awareness.getLocalState()?.user?.cursor?.y || 0,
        selectedIds
      );
    }
  });

  const hud = new TelemetryHUD(secHudContainer, {
    onToggleConnection: () => store.toggleConnection(),
    onToggleCulling: (enabled) => engine.setCullingEnabled(enabled)
  });

  secondaryApp = {
    store,
    engine,
    toolbar: deps.primaryToolbar,
    hud,
    container: secContainer,
    textEditorOverlay: secOverlay,
    activeEditingId: null
  };
  const instance = secondaryApp;

  engine.init(secContainer);
  engine.setLocalUser('Bob (Client B)', '#ec4899');
  engine.setFrameOffset(1);

  store.onElementsChange((elements, changedIds, removedIds) => {
    engine.patchElements(elements, changedIds, removedIds);
    if (instance.activeEditingId && !elements.has(instance.activeEditingId)) {
      closeTextEditor(instance);
    }
  });

  store.onStatusChange((status) => {
    hud.setConnectionStatus(status);
  });

  store.onAwarenessChange((peers) => {
    deps.onSecondaryPeersChange(peers);
  });

  engine.onCameraChange(() => {
    updateTextEditorPosition(instance);
  });

  setTimeout(() => {
    engine.fitToContent();
  }, 180);

  document.getElementById('secBtnAddNote')?.addEventListener('click', () => {
    deps.onAddElement(store, engine, 'sticky', '#fbcfe8');
  });
  document.getElementById('secBtnAddBox')?.addEventListener('click', () => {
    deps.onAddElement(store, engine, 'rectangle', '#f472b6');
  });
  document.getElementById('secBtnAddCircle')?.addEventListener('click', () => {
    deps.onAddElement(store, engine, 'circle', '#ec4899');
  });
  document.getElementById('secBtnAddText')?.addEventListener('click', () => {
    deps.onAddElement(store, engine, 'text', '#ffffff');
  });
  document.getElementById('secBtnConnect')?.addEventListener('click', () => {
    engine.setTool('connector');
    deps.showToast('Bob: Click an element then another to connect', 'info');
  });
  document.getElementById('secBtnDelete')?.addEventListener('click', () => {
    const selIds = engine.getSelectedIds();
    if (selIds.length > 0) {
      store.deleteElements(selIds);
      engine.setSelectedIds([]);
    }
  });
  document.getElementById('secBtnUndo')?.addEventListener('click', () => store.undo());
  document.getElementById('secBtnRedo')?.addEventListener('click', () => store.redo());
  document.getElementById('secBtnFit')?.addEventListener('click', () => {
    engine.fitToContent();
    deps.showToast("Framed Bob's view to content", 'info');
  });

  return instance;
}
