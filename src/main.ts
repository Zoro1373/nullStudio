import './styles/obsidian.css';
import './styles/landing.css';
import './styles/dashboard.css';
import './styles/launchReel.css';
import './styles/menubar.css';
import { initTheme } from './utils/theme';
import { CRDTStore } from './store/crdt';
import { CanvasEngine } from './canvas/controller';
import { PropertyInspector } from './components/propertyInspector';
import { StudioRail, type UploadedMediaAsset } from './components/studioRail';
import { showAlert, showConfirm, showPrompt } from './components/studioModal';
import {
  ensureAuthSession,
  exchangeShareToken,
  stripShareParamsFromAddressBar,
  fetchRoomAccess,
  type ServerRoomRole
} from './utils/authClient';
import { getErrorMessage } from './utils/errors';
import { TelemetryHUD } from './components/telemetry';
import { SyncDebuggerDrawer } from './components/syncDebugger';
import { WorkflowEngine } from './workflow/engine';
import { WorkflowGenerator } from './workflow/generator';
import { WorkflowUi } from './components/workflowUi';
import { CollaborationUi } from './components/collaborationUi';
import { LayersPanel } from './components/layersPanel';
import { PresentationMode } from './components/presentationMode';
import { AIAssistant } from './ai/assistant';
import { AiDrawer } from './components/aiDrawer';
import { CURATED_FONTS, matchCuratedFont } from './utils/fonts';
import { placeTemplate, TEMPLATES_GALLERY } from './templates/gallery';
import { LandingPage } from './components/landingPage';
import { DashboardView } from './components/dashboard';
import { LaunchReel } from './components/launchReel';
import type { BeforeInstallPromptEvent, ElementType, UserPresence } from './types/canvas';
import { bindGlobalCanvasShortcuts } from './app/keyboardShortcuts';
import { insertUploadedImageElement, uploadAndInsertImageFile } from './app/mediaActions';
import {
  createPrimaryElementActions,
  createPrimaryToolbar,
  seedEmptyBoardContent
} from './app/primaryToolbarWiring';
import { createSecondaryClient } from './app/secondaryClient';
import { openShareManagerModal } from './app/shareModal';
import { closeTextEditor, openTextEditor, updateTextEditorPosition } from './app/textEditorOverlay';
import { showToastNotification } from './app/toast';
import type { AppInstance, ToastType } from './app/types';
import { WorkerSimulationController } from './app/workerSim';

/**
 * Top-level controller orchestrating Launch Reel, Landing Page, Room Dashboard,
 * authentication/share-link bootstrap, and primary/secondary CRDT workspaces.
 */
class CollaborativeCanvasApp {
  private primaryApp!: AppInstance;
  private secondaryApp: AppInstance | null = null;
  private syncDrawer!: SyncDebuggerDrawer;
  private workflowEngine: WorkflowEngine;
  private workflowGenerator: WorkflowGenerator;
  private workflowUi!: WorkflowUi;
  private collabUi!: CollaborationUi;
  private layersPanel!: LayersPanel;
  private presentationMode!: PresentationMode;
  private aiAssistant!: AIAssistant;
  private aiDrawer!: AiDrawer;
  private studioRail: StudioRail | null = null;
  private propertyInspector: PropertyInspector | null = null;
  private activeFontFamily: string = CURATED_FONTS[0].family;

  private isDualMode = false;
  private activeClient: 'primary' | 'secondary' = 'primary';
  private spawnCounter = 0;
  private deferredPwaPrompt: BeforeInstallPromptEvent | null = null;
  private canvasInitialized = false;
  private currentRoomId: string | null = null;
  private currentServerRole: ServerRoomRole = 'editor';
  private canvasSessionSeq = 0;
  private pendingTemplateKey: string | undefined = undefined;
  private landingPage: LandingPage | null = null;
  private dashboardView: DashboardView | null = null;
  private launchReel: LaunchReel | null = null;
  private reelCleanupTimerId: number | null = null;
  private globalShortcutsBound = false;
  private connectorListenerBound = false;
  private restoreListenerBound = false;

  // Merged peer presence maps (WebSocket + Dual Mode + 1,000-worker simulation)
  private primaryWsPeers = new Map<number, UserPresence>();
  private secondaryWsPeers = new Map<number, UserPresence>();
  private dualPeerForPrimary: UserPresence | null = null;
  private dualPeerForSecondary: UserPresence | null = null;

  // 1,000-worker live simulation state
  private workerSim = new WorkerSimulationController();

  constructor() {
    this.workflowEngine = new WorkflowEngine();
    initTheme();
    void ensureAuthSession();
    this.workflowGenerator = new WorkflowGenerator();
    this.setupPwaInstall();

    const params = new URLSearchParams(window.location.search);
    if (params.has('room')) {
      const requestedRoom = (params.get('room') || '').trim();
      if (requestedRoom) {
        this.showView('canvas', requestedRoom);
      } else {
        this.showView('dashboard');
      }
    } else if (window.location.hash === '#dashboard') {
      this.showView('dashboard');
    } else {
      this.showView('landing');
      this.playLaunchReel();
    }

    window.addEventListener('hashchange', () => {
      const p = new URLSearchParams(window.location.search);
      if (window.location.hash === '#dashboard' && !p.has('room')) {
        this.showView('dashboard');
      }
    });
  }

  private getSavedUserName(): string {
    return localStorage.getItem('obsidian-studio-user') || 'Alice (Client A)';
  }

  private getWsServerUrl(urlParams: URLSearchParams): string {
    const override = urlParams.get('ws');
    if (override) return override;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return import.meta.env.DEV
      ? `${proto}//${window.location.host}/ws`
      : `${proto}//${window.location.host}`;
  }

  private playLaunchReel(): void {
    const container = document.getElementById('launchReelContainer');
    if (!container) return;
    container.style.display = '';

    if (this.reelCleanupTimerId !== null) {
      window.clearTimeout(this.reelCleanupTimerId);
      this.reelCleanupTimerId = null;
    }

    const landingEl = document.getElementById('landingView');
    const landingRoot = landingEl?.querySelector('.landing-root') as HTMLElement | null;
    if (landingRoot) {
      landingRoot.scrollTop = 0;
    }

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (landingEl && !reducedMotion) {
      landingEl.classList.remove('page-transition-enter', 'is-reel-entering', 'is-quick-enter');
      landingEl.classList.add('is-reel-staged');
    }

    this.launchReel = new LaunchReel(container, {
      onTransitionStart: (skipped) => {
        if (!landingEl) return;
        if (this.reelCleanupTimerId !== null) {
          window.clearTimeout(this.reelCleanupTimerId);
          this.reelCleanupTimerId = null;
        }
        landingEl.classList.remove('is-reel-staged', 'is-reel-entering', 'is-quick-enter', 'page-transition-enter');
        if (reducedMotion) return;
        void landingEl.offsetWidth;
        landingEl.classList.add('is-reel-entering');
        if (skipped) {
          landingEl.classList.add('is-quick-enter');
        }
      },
      onComplete: () => {
        if (!landingEl) return;
        landingEl.classList.remove('is-reel-staged');
        this.reelCleanupTimerId = window.setTimeout(() => {
          this.reelCleanupTimerId = null;
          if (!landingEl.classList.contains('is-reel-staged')) {
            landingEl.classList.remove('is-reel-entering', 'is-quick-enter');
          }
        }, 1100);
      }
    });
    this.launchReel.start();
  }

  private async createAndOpenNewBoard(templateKey?: string): Promise<void> {
    const slug = Math.random().toString(36).slice(2, 7);
    const tpl = templateKey ? TEMPLATES_GALLERY[templateKey] : undefined;
    const title = tpl?.title || `Untitled Board (${slug})`;
    try {
      const auth = await ensureAuthSession();
      if (!auth.authenticated) {
        throw new Error(auth.error || 'Could not start an authenticated session');
      }
      const res = await fetch('/api/rooms', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: title,
          owner: this.getSavedUserName(),
          workspace: 'Core Studio'
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.room?.id) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      this.showView('canvas', data.room.id, templateKey);
    } catch (err: unknown) {
      await showAlert({
        title: 'Could Not Create Board',
        message: getErrorMessage(err, 'Unable to create a new board on the server.'),
        tone: 'danger',
        confirmLabel: 'Back to Dashboard'
      });
      this.currentRoomId = null;
      this.showView('dashboard');
    }
  }

  private async openTemplateFromLanding(tplKey: string): Promise<void> {
    await this.createAndOpenNewBoard(tplKey);
  }

  private teardownCanvasSession(): void {
    this.workerSim.stop();
    this.isDualMode = false;
    this.activeClient = 'primary';
    this.primaryWsPeers.clear();
    this.secondaryWsPeers.clear();
    this.dualPeerForPrimary = null;
    this.dualPeerForSecondary = null;

    if (this.secondaryApp) {
      try { this.secondaryApp.engine.destroy(); } catch (err) { console.warn('[teardown] secondary engine:', err); }
      try { this.secondaryApp.store.destroy(); } catch (err) { console.warn('[teardown] secondary store:', err); }
      this.secondaryApp = null;
    }
    const secPanel = document.getElementById('secondaryClientPanel');
    if (secPanel) secPanel.style.display = 'none';
    const splitWorkspace = document.getElementById('splitWorkspace');
    splitWorkspace?.classList.remove('dual-mode');

    if (this.primaryApp) {
      try { this.primaryApp.toolbar.destroy(); } catch (err) { console.warn('[teardown] primary toolbar:', err); }
      try { this.primaryApp.engine.destroy(); } catch (err) { console.warn('[teardown] primary engine:', err); }
      try { this.primaryApp.store.destroy(); } catch (err) { console.warn('[teardown] primary store:', err); }
    }

    try { this.workflowUi?.destroy(); } catch (err) { console.warn('[teardown] workflowUi:', err); }
    try { this.studioRail?.destroy(); } catch (err) { console.warn('[teardown] studioRail:', err); }
    this.studioRail = null;
    this.propertyInspector = null;
    try { this.syncDrawer?.destroy(); } catch (err) { console.warn('[teardown] syncDrawer:', err); }
    try { this.presentationMode?.destroy(); } catch (err) { console.warn('[teardown] presentationMode:', err); }

    ['layersPanelDrawer', 'dlqDrawer', 'syncDebuggerDrawer', 'collabDrawer', 'aiAssistantDrawer', 'contextualSelectionBar', 'workflowExecutionBar', 'aiWorkflowModal', 'templatesGalleryModal'].forEach((id) => {
      document.getElementById(id)?.remove();
    });

    const mainContainer = document.getElementById('primaryCanvasContainer');
    if (mainContainer) {
      mainContainer.innerHTML =
        '<canvas id="gpu-stage" class="gpu-stage-canvas"></canvas><canvas id="overlay-stage" class="canvas-viewport overlay-stage-canvas"></canvas>';
    }
    const secContainer = document.getElementById('secondaryCanvasContainer');
    if (secContainer) {
      secContainer.innerHTML =
        '<canvas id="gpu-stage-secondary" class="gpu-stage-canvas"></canvas><canvas id="overlay-stage-secondary" class="canvas-viewport overlay-stage-canvas"></canvas>';
    }

    const toolbarContainer = document.getElementById('primaryToolbarContainer');
    if (toolbarContainer) toolbarContainer.innerHTML = '';
    const hudContainer = document.getElementById('primaryHudContainer');
    if (hudContainer) hudContainer.innerHTML = '';
    const secHud = document.getElementById('secondaryHudContainer');
    if (secHud) secHud.innerHTML = '';

    this.canvasInitialized = false;
    this.currentRoomId = null;
    this.currentServerRole = 'editor';
  }

  private showView(view: 'landing' | 'dashboard' | 'canvas', roomId?: string, templateKey?: string): void {
    const landingEl = document.getElementById('landingView');
    const dashEl = document.getElementById('dashboardView');
    const canvasEl = document.getElementById('canvasView');
    const reelEl = document.getElementById('launchReelContainer');
    if (!landingEl || !dashEl || !canvasEl) return;

    if (view !== 'canvas' && this.canvasInitialized) {
      this.teardownCanvasSession();
    }

    if (view !== 'landing') {
      landingEl.classList.remove('is-reel-staged', 'is-reel-entering', 'is-quick-enter');
      if (reelEl) {
        reelEl.innerHTML = '';
        reelEl.style.display = 'none';
      }
    }

    landingEl.style.display = view === 'landing' ? 'block' : 'none';
    dashEl.style.display = view === 'dashboard' ? 'block' : 'none';
    if (view !== 'canvas') {
      canvasEl.style.display = 'none';
    } else if (this.canvasInitialized && this.currentRoomId === (roomId || new URLSearchParams(window.location.search).get('room') || '')) {
      canvasEl.style.display = 'flex';
    }

    const activeEl = view === 'landing' ? landingEl : view === 'dashboard' ? dashEl : canvasEl;
    if (view !== 'canvas' || canvasEl.style.display !== 'none') {
      activeEl.classList.remove('page-transition-enter');
      void activeEl.offsetWidth;
      activeEl.classList.add('page-transition-enter');
    }

    if (view === 'landing') {
      if (!this.landingPage) {
        this.landingPage = new LandingPage(landingEl, {
          onCreateWorkspace: () => this.showView('dashboard'),
          onOpenDashboard: () => this.showView('dashboard'),
          onOpenTemplate: (tplKey) => void this.openTemplateFromLanding(tplKey),
          onReplayIntro: () => this.playLaunchReel()
        });
      }
    } else if (view === 'dashboard') {
      if (window.location.search || window.location.hash !== '#dashboard') {
        history.replaceState(null, '', `${window.location.pathname}#dashboard`);
      }
      if (!this.dashboardView) {
        this.dashboardView = new DashboardView(dashEl, {
          onOpenBoard: (id, tplKey) => this.showView('canvas', id, tplKey),
          onGoLanding: () => {
            history.replaceState(null, '', window.location.pathname);
            this.showView('landing');
          }
        });
      } else {
        void this.dashboardView.reload();
      }
    } else if (view === 'canvas') {
      const targetRoom = roomId || new URLSearchParams(window.location.search).get('room') || 'hackathon';
      if (roomId) {
        const nextParams = new URLSearchParams(window.location.search);
        nextParams.set('room', targetRoom);
        history.replaceState(null, '', `${window.location.pathname}?${nextParams.toString()}`);
      }

      if (this.canvasInitialized && this.currentRoomId !== targetRoom) {
        this.teardownCanvasSession();
      }

      this.pendingTemplateKey = templateKey;
      if (!this.canvasInitialized) {
        this.currentRoomId = targetRoom;
        const seq = ++this.canvasSessionSeq;
        void this.bootstrapAndInitCanvas(targetRoom, seq);
        this.setupGlobalShortcuts();
      } else if (templateKey && this.primaryApp) {
        placeTemplate(templateKey, this.primaryApp.store, { x: 0, y: 0 });
        this.primaryApp.engine.fitToContent();
        this.pendingTemplateKey = undefined;
      }
    }
  }

  private async bootstrapAndInitCanvas(targetRoom: string, seq: number): Promise<void> {
    const authStatus = await ensureAuthSession();
    if (this.canvasSessionSeq !== seq) return;

    if (!authStatus.authenticated) {
      stripShareParamsFromAddressBar();
      await showAlert({
        title: 'Session Unavailable',
        message: `Could not initialize an authenticated session (${authStatus.error || 'backend unavailable'}). Please ensure the current server is running and try again.`,
        tone: 'danger',
        confirmLabel: 'Back to Dashboard'
      });
      if (this.canvasSessionSeq !== seq) return;
      this.currentRoomId = null;
      this.showView('dashboard');
      return;
    }

    const urlParams = new URLSearchParams(window.location.search);
    const rawShareToken = urlParams.get('share') || urlParams.get('token');
    let exchangeError: string | undefined;

    if (rawShareToken) {
      const exchanged = await exchangeShareToken(rawShareToken, targetRoom);
      stripShareParamsFromAddressBar();
      if (!exchanged.ok) {
        exchangeError = exchanged.error || 'Share token rejected';
      }
    } else {
      stripShareParamsFromAddressBar();
    }

    if (this.canvasSessionSeq !== seq) return;

    let accessRes = await fetchRoomAccess(targetRoom);
    if (!accessRes.ok) {
      if (accessRes.status === 404 || accessRes.status === 410) {
        const isDeleted = accessRes.status === 410;
        const shouldCreateNew = await showConfirm({
          title: isDeleted ? 'Board Deleted' : 'Board Not Found',
          message: isDeleted
            ? `The board "${targetRoom}" has been deleted. Create a new board instead?`
            : `Board not found: "${targetRoom}" does not exist on the server. Would you like to create a new board?`,
          confirmLabel: 'Create New Board',
          cancelLabel: 'Back to Dashboard'
        });
        if (this.canvasSessionSeq !== seq) return;
        if (shouldCreateNew) {
          await this.createAndOpenNewBoard();
          return;
        }
        this.currentRoomId = null;
        this.showView('dashboard');
        return;
      }

      const promptMsg = exchangeError
        ? `${exchangeError}.\n\nPaste another share link/token to access "${targetRoom}", or cancel to return to the Dashboard:`
        : `You do not currently have permission to open "${targetRoom}" (${accessRes.error || 'Access required'}).\n\nPaste a valid share link/token or cancel to go back:`;
      const entered = await showPrompt({
        title: 'Room Access Required',
        message: promptMsg,
        placeholder: 'https://.../room=...&share=... or raw token',
        confirmLabel: 'Unlock Room',
        cancelLabel: 'Back to Dashboard'
      });
      if (this.canvasSessionSeq !== seq) return;
      if (entered && entered.trim()) {
        const retry = await exchangeShareToken(entered.trim(), targetRoom);
        if (retry.ok) {
          accessRes = await fetchRoomAccess(targetRoom);
        } else {
          await showAlert({
            title: 'Access Denied',
            message: retry.error || 'Invalid, expired, or wrong-room share token.',
            tone: 'danger',
            confirmLabel: 'Back to Dashboard'
          });
          this.currentRoomId = null;
          this.showView('dashboard');
          return;
        }
      } else {
        this.currentRoomId = null;
        this.showView('dashboard');
        return;
      }
    }

    if (!accessRes.ok || !accessRes.room || this.canvasSessionSeq !== seq) {
      if (!accessRes.ok) {
        this.currentRoomId = null;
        this.showView('dashboard');
      }
      return;
    }

    this.canvasInitialized = true;
    this.currentServerRole = accessRes.room.myRole;
    const canvasEl = document.getElementById('canvasView');
    if (canvasEl) {
      canvasEl.style.display = 'flex';
      canvasEl.classList.remove('page-transition-enter');
      void canvasEl.offsetWidth;
      canvasEl.classList.add('page-transition-enter');
    }
    this.initPrimaryClient(accessRes.room.id, accessRes.room.name, accessRes.room.myRole);
  }

  private syncMergedPeers(target: 'primary' | 'secondary'): void {
    const app = target === 'primary' ? this.primaryApp : this.secondaryApp;
    if (!app) return;
    const base = target === 'primary' ? this.primaryWsPeers : this.secondaryWsPeers;
    const merged = new Map<number, UserPresence>(base);

    if (target === 'primary' && this.isDualMode && this.dualPeerForPrimary) {
      merged.set(1002, this.dualPeerForPrimary);
    }
    if (target === 'secondary' && this.isDualMode && this.dualPeerForSecondary) {
      merged.set(1001, this.dualPeerForSecondary);
    }

    if (target === 'primary' && this.workerSim.isActive()) {
      for (const entry of this.workerSim.getActiveWorkerEntries()) {
        merged.set(entry.id, entry.presence);
      }
    }

    app.engine.setPeers(merged);
    if (target === 'primary') {
      app.toolbar.setPeers(merged);
    }
  }

  private setupPwaInstall(): void {
    window.addEventListener('beforeinstallprompt', (e: Event) => {
      e.preventDefault();
      if ('prompt' in e && 'userChoice' in e) {
        this.deferredPwaPrompt = e as BeforeInstallPromptEvent;
      }
    });
  }

  private initPrimaryClient(explicitRoom?: string, resolvedRoomTitle?: string, serverRole: ServerRoomRole = 'editor'): void {
    const mainContainer = document.getElementById('primaryCanvasContainer')!;
    const toolbarContainer = document.getElementById('primaryToolbarContainer')!;
    const hudContainer = document.getElementById('primaryHudContainer')!;
    const textEditor = document.getElementById('textEditorOverlay') as HTMLTextAreaElement;

    // Parse room name from explicit navigation or URL query parameter
    const urlParams = new URLSearchParams(window.location.search);
    const roomParam = explicitRoom || urlParams.get('room') || 'hackathon';
    const userNameParam = urlParams.get('user') || this.getSavedUserName();
    const wsServerUrl = this.getWsServerUrl(urlParams);

    const idNameEl = document.querySelector('#primaryClientPanel .client-identity-tag .user-name');
    const idAvatarEl = document.querySelector('#primaryClientPanel .client-identity-tag .user-avatar');
    const roleSuffix = serverRole === 'viewer' ? ' (Viewer)' : '';
    if (idNameEl) idNameEl.textContent = `${userNameParam}${roleSuffix}`;
    if (idAvatarEl) idAvatarEl.textContent = (userNameParam[0] || 'A').toUpperCase();

    const store = new CRDTStore({
      roomName: roomParam,
      userName: userNameParam,
      userColor: '#3b82f6',
      serverUrl: wsServerUrl,
      enableWebrtc: false,
      skipAuthBootstrap: true,
      onRoomDeleted: async () => {
        if (!this.canvasInitialized) return;
        this.teardownCanvasSession();
        await showAlert({
          title: 'Board Deleted',
          message: 'This board was deleted in another session. Local offline cache has been cleared.',
          tone: 'danger',
          confirmLabel: 'Back to Dashboard'
        });
        this.showView('dashboard');
      },
      onAccessRevoked: async (_room, reason) => {
        if (!this.canvasInitialized) return;
        this.teardownCanvasSession();
        await showAlert({
          title: 'Room Access Revoked',
          message: reason || 'Your access to this shared board was revoked or expired.',
          tone: 'danger',
          confirmLabel: 'Back to Dashboard'
        });
        this.showView('dashboard');
      }
    });

    const engine = new CanvasEngine({
      onElementMoved: (id, x, y) => {
        store.updateElementPosition(id, x, y);
      },
      onElementsMoved: (ids, dx, dy) => {
        store.moveElements(ids, dx, dy);
      },
      onElementsMovedBatch: (updates) => {
        store.updateElementsPositions(updates);
      },
      onElementResized: (id, x, y, width, height) => {
        store.updateElement(id, { x, y, width, height });
      },
      onElementRotated: (id, rotation) => {
        store.updateElement(id, { rotation });
      },
      onDragStart: () => store.stopCapturing(),
      onDragEnd: () => store.stopCapturing(),
      onRequestEdit: (id) => openTextEditor(this.primaryApp, id),
      onResolveConflict: (id, keepOther) => {
        store.resolveConflict(id, keepOther);
        this.showToast(keepOther ? 'Restored local alternative value' : 'Kept merged value', 'info');
      },
      onStatsUpdate: (stats) => {
        this.primaryApp?.hud.setStats(stats);
      },
      onFrameTick: (drawTimeMs) => {
        this.primaryApp?.hud.setDrawTimeMs(drawTimeMs);
      },
      onCursorMove: (x, y, sel) => {
        store.updateCursor(x, y, sel);
        if (this.isDualMode && this.secondaryApp) {
          this.dualPeerForSecondary = {
            name: userNameParam,
            color: '#3b82f6',
            cursor: { x: Math.round(x), y: Math.round(y) },
            selectedIds: sel
          };
          this.syncMergedPeers('secondary');
        }
      },
      onCreateConnector: (fromId, toId) => {
        store.createElement('connector', 0, 0, '', '#60a5fa', 0, 0, fromId, toId);
        engine.setTool('select');
        this.primaryApp?.toolbar.setTool('select');
        this.studioRail?.setTool('select');
      },
      onFileDrop: (file, worldX, worldY) => {
        void uploadAndInsertImageFile(
          this.primaryApp,
          true,
          this.propertyInspector,
          this.studioRail,
          this.showToastBound,
          file,
          { x: worldX, y: worldY }
        );
      },
      onSelectionChange: (selectedIds) => {
        this.primaryApp?.toolbar.updateSelectionState(selectedIds.length > 0, selectedIds.length);
        this.propertyInspector?.updateSelection(selectedIds);
        const selEl = selectedIds.length > 0 ? store.getAllElements().get(selectedIds[0]) : undefined;
        if (selEl?.fontFamily) {
          this.studioRail?.setFont(selEl.fontFamily);
        } else {
          this.studioRail?.setFont(this.activeFontFamily);
        }
        this.collabUi?.setActiveElement(selectedIds[0] || null);
      }
    });

    const primaryPane = document.getElementById('primaryClientPanel');
    primaryPane?.addEventListener('pointerenter', () => { this.activeClient = 'primary'; });
    primaryPane?.addEventListener('pointerdown', () => { this.activeClient = 'primary'; });

    this.syncDrawer = new SyncDebuggerDrawer(store);
    this.collabUi = new CollaborationUi(store, {
      onSelectElement: (id) => engine.setSelectedId(id),
      onFocusCamera: (x, y) => engine.setCamera(x, y, engine.getCamera().zoom)
    });
    this.layersPanel = new LayersPanel(store, {
      onSelectElement: (id) => engine.setSelectedId(id),
      onFocusElement: (id) => engine.fitToContent([id])
    });
    this.presentationMode = new PresentationMode(engine, store);
    this.aiAssistant = new AIAssistant(store);
    this.aiDrawer = new AiDrawer(store, this.aiAssistant, {
      onShowToast: (msg, type) => this.showToast(msg, type),
      onGenerateWorkflow: async (prompt) => {
        const tpl = await this.aiAssistant.generateWorkflowFromAI(prompt);
        this.workflowGenerator.generateFromPrompt(prompt, store, tpl);
        this.showToast('Generated connected workflow pipeline from heuristic builder!', 'success');
      }
    });

    const actions = createPrimaryElementActions(store, engine, this.showToastBound);

    const toolbar = createPrimaryToolbar({
      toolbarContainer,
      roomParam,
      store,
      engine,
      actions,
      getStudioRail: () => this.studioRail,
      layersPanel: this.layersPanel,
      aiDrawer: this.aiDrawer,
      collabUi: this.collabUi,
      presentationMode: this.presentationMode,
      syncDrawer: this.syncDrawer,
      onAddElement: (s, e, type, color) => this.handleAddElement(s, e, type, color),
      onSimulate1000Workers: () => this.toggle1000WorkersSimulation(),
      onToggleDualClient: () => this.toggleDualMode(),
      onShare: () => {
        void openShareManagerModal(roomParam, this.currentServerRole, this.showToastBound);
      },
      onBackToDashboard: () => {
        this.showView('dashboard');
      },
      getDeferredPwaPrompt: () => this.deferredPwaPrompt,
      clearDeferredPwaPrompt: () => {
        this.deferredPwaPrompt = null;
      },
      showToast: this.showToastBound
    });

    // Workflow Engine & UI Subsystem
    this.workflowUi = new WorkflowUi(
      this.workflowEngine,
      this.workflowGenerator,
      {
        onRunSimulation: async (mode) => {
          this.showToast(
            `Starting ${mode === 'dry-run' ? 'Dry-Run Simulation' : 'Live Run'} across DAG nodes...`,
            'info'
          );
          const elements = Array.from(store.getAllElements().values());
          const result = await this.workflowEngine.runSimulation(mode, elements, (elId, status) => {
            const color = status === 'completed' ? '#34d399' : status === 'failed' ? '#ef4444' : '#60a5fa';
            store.updateElementColor(elId, color);
          });

          this.workflowUi.setExecutionResult(result);

          if (result.success) {
            this.showToast(`Execution succeeded! ${result.stepsCompleted}/${result.totalSteps} steps completed.`, 'success');
          } else {
            this.showToast(`Step failed: ${result.error}. Routed to Dead-Letter Inbox.`, 'danger');
            this.workflowUi.updateDlqBadge();
          }
        },
        onToggleChaos: (enabled) => {
          this.showToast(`Chaos Fault Injection: ${enabled ? 'ENABLED' : 'DISABLED'}`, enabled ? 'danger' : 'info');
        },
        onReplayDlq: async (dlqId) => {
          this.showToast('Replaying failed execution step with real backend retry...', 'info');
          const outcome = await this.workflowEngine.replayDeadLetter(dlqId, (elId, status) => {
            const color = status === 'completed' ? '#34d399' : '#ef4444';
            store.updateElementColor(elId, color);
          });
          if (outcome.success) {
            this.showToast('Dead-letter action replayed and recovered successfully!', 'success');
          } else {
            this.showToast(`Replay failed: ${outcome.error}`, 'danger');
          }
          this.workflowUi.updateDlqBadge();
          return outcome.success;
        },
        onGenerateTemplate: (key) => {
          this.workflowGenerator.generate(key, store);
          this.showToast(`Generated ${key} template non-destructively on canvas!`, 'success');
        },
        onGenerateAiPrompt: async (prompt) => {
          const tpl = await this.aiAssistant.generateWorkflowFromAI(prompt);
          this.workflowGenerator.generateFromPrompt(prompt, store, tpl);
          this.showToast('Generated connected workflow pipeline from heuristic builder!', 'success');
        }
      },
      this.aiAssistant
    );

    if (!this.restoreListenerBound) {
      this.restoreListenerBound = true;
      window.addEventListener('restore-snapshot', (e: Event) => {
        const { id } = (e as CustomEvent).detail;
        const activeStore = this.primaryApp?.store;
        if (!activeStore) return;
        const ok = activeStore.restoreSnapshot(id);
        if (ok) this.showToast('Snapshot Restored (Undoable via Ctrl+Z)', 'success');
      });
    }

    const hud = new TelemetryHUD(hudContainer, {
      onToggleConnection: () => store.toggleConnection(),
      onToggleCulling: (enabled) => engine.setCullingEnabled(enabled)
    });

    this.primaryApp = {
      store,
      engine,
      toolbar,
      hud,
      container: mainContainer,
      textEditorOverlay: textEditor,
      activeEditingId: null
    };

    this.propertyInspector = new PropertyInspector(store, {
      onDuplicateSelected: actions.duplicateSelected,
      onGroupSelected: actions.groupSelected,
      onUngroupSelected: actions.ungroupSelected,
      onAlign: actions.alignSelected,
      onDistribute: actions.distributeSelected,
      onBringToFront: actions.bringToFront,
      onSendToBack: actions.sendToBack,
      onLockToggle: actions.toggleLock,
      onToggleComments: () => this.collabUi.togglePanel('comments'),
      onToggleTasks: () => this.collabUi.togglePanel('tasks'),
      onDeleteSelected: actions.deleteSelected
    });

    const railContainer = document.getElementById('studioRailContainer');
    if (railContainer) {
      this.studioRail = new StudioRail(railContainer, {
        onToolSelect: (tool) => {
          engine.setTool(tool);
          toolbar.setTool(tool);
        },
        onAddElement: (type, color) => this.handleAddElement(store, engine, type, color),
        onColorChange: (color) => {
          toolbar.setColor(color);
          const selIds = engine.getSelectedIds();
          selIds.forEach((id) => store.updateElementColor(id, color));
        },
        onSelectTemplate: (templateKey) => {
          const createdIds = placeTemplate(templateKey, store, engine.getCamera());
          if (createdIds.length > 0) {
            const elements = store.getAllElements();
            engine.patchElements(elements, new Set(createdIds));
            this.propertyInspector?.setElementsMap(elements);
            const selectableIds = createdIds.filter((id) => elements.get(id)?.type !== 'connector');
            engine.setSelectedIds(selectableIds);
            const title = TEMPLATES_GALLERY[templateKey]?.title || templateKey;
            this.showToast(`Placed "${title}" template (Ctrl+Z to undo)`, 'success');
          }
        },
        onSelectFont: (fontFamily) => {
          this.activeFontFamily = fontFamily;
          this.studioRail?.setFont(fontFamily);
          const selIds = engine.getSelectedIds();
          const all = store.getAllElements();
          const targets = selIds.filter((id) => {
            const el = all.get(id);
            return el && !el.deleted && el.type !== 'connector' && el.type !== 'image';
          });
          const label = matchCuratedFont(fontFamily).name;
          if (targets.length > 0) {
            store.stopCapturing();
            store.transact(() => {
              for (const id of targets) {
                store.updateElement(id, { fontFamily });
              }
            }, store.localOrigin);
            this.showToast(`Applied ${label} font`, 'success');
          } else {
            this.showToast(`Active font set to ${label}`, 'info');
          }
        },
        onSelectMediaFile: (file) => {
          const active = this.getActiveApp();
          void uploadAndInsertImageFile(
            active,
            active === this.primaryApp,
            this.propertyInspector,
            this.studioRail,
            this.showToastBound,
            file
          );
        },
        onSelectMediaAsset: (asset: UploadedMediaAsset) => {
          const app = this.getActiveApp();
          insertUploadedImageElement(
            app,
            app === this.primaryApp,
            this.propertyInspector,
            this.studioRail,
            asset.url,
            asset.width,
            asset.height,
            asset.name,
            app.engine.getCamera()
          );
          this.showToast(`Placed "${asset.name}" onto canvas`, 'success');
        }
      });
    }

    toolbar.setLocalUser(userNameParam, '#3b82f6');
    toolbar.setZoom(engine.getCamera().zoom);
    toolbar.setBoardTitle(resolvedRoomTitle || roomParam);
    if (serverRole === 'viewer') {
      this.showToast('Connected as Read-Only Viewer (edits rejected by server)', 'info');
    }

    fetch(`/api/rooms/${encodeURIComponent(roomParam)}`, { credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        const roomMeta = data?.room;
        if (roomMeta?.name && this.primaryApp?.toolbar === toolbar) {
          toolbar.setBoardTitle(roomMeta.name);
        }
      })
      .catch(() => {});

    engine.init(mainContainer);
    engine.setLocalUser(userNameParam, '#3b82f6');

    const btnZoomOut = document.getElementById('btnZoomOut');
    const btnZoomIn = document.getElementById('btnZoomIn');
    const btnZoomFit = document.getElementById('btnZoomFit');
    const zoomReadout = document.getElementById('zoomReadout');
    if (btnZoomOut) {
      btnZoomOut.onclick = () => {
        const cam = engine.getCamera();
        engine.setCamera(cam.x, cam.y, Math.max(0.15, cam.zoom / 1.2));
      };
    }
    if (btnZoomIn) {
      btnZoomIn.onclick = () => {
        const cam = engine.getCamera();
        engine.setCamera(cam.x, cam.y, Math.min(4.0, cam.zoom * 1.2));
      };
    }
    if (btnZoomFit) {
      btnZoomFit.onclick = () => engine.fitToContent();
    }
    if (zoomReadout) {
      zoomReadout.onclick = () => {
        const cam = engine.getCamera();
        engine.setCamera(cam.x, cam.y, 1.0);
      };
    }

    if (typeof document !== 'undefined' && document.fonts) {
      void document.fonts.ready.then(() => {
        if (this.primaryApp?.engine === engine) {
          engine.markAllElementsDirty();
        }
      });
      document.fonts.addEventListener?.('loadingdone', () => {
        if (this.primaryApp?.engine === engine) {
          engine.markAllElementsDirty();
        }
      });
    }

    const fitFooterBtn = document.getElementById('btnFitFooter');
    if (fitFooterBtn) {
      fitFooterBtn.onclick = () => {
        engine.fitToContent();
        this.showToast('Framed whole process to screen', 'info');
      };
    }

    // Bind Yjs changes to Engine incrementally (O(changed) per frame instead of full rebuild)
    store.onElementsChange((elements, changedIds, removedIds) => {
      engine.patchElements(elements, changedIds, removedIds);
      this.propertyInspector?.setElementsMap(elements);
      this.studioRail?.syncMediaAssetsFromElements(elements);
      const selId = engine.getSelectedId();
      if (selId) {
        const selEl = elements.get(selId);
        if (selEl?.fontFamily) {
          this.studioRail?.setFont(selEl.fontFamily);
        }
      }
      if (this.primaryApp.activeEditingId && !elements.has(this.primaryApp.activeEditingId)) {
        closeTextEditor(this.primaryApp);
      }
    });

    store.onStatusChange((status) => {
      hud.setConnectionStatus(status);
      toolbar.setSyncStatus(status);
    });

    store.onAwarenessChange((peers) => {
      this.primaryWsPeers = peers;
      this.syncMergedPeers('primary');
    });

    if (!this.connectorListenerBound) {
      this.connectorListenerBound = true;
      window.addEventListener('create-connector', (e: Event) => {
        const { fromId, toId } = (e as CustomEvent).detail;
        const app = this.getActiveApp();
        app.store.createElement('connector', 0, 0, '', '#60a5fa', 0, 0, fromId, toId);
        app.engine.setTool('select');
        if (app === this.primaryApp) this.primaryApp.toolbar.setTool('select');
      });
    }

    engine.onCameraChange(() => {
      updateTextEditorPosition(this.primaryApp);
      toolbar.setZoom(engine.getCamera().zoom);
    });

    // Seed starter content or apply requested template once synced
    store.whenSynced().then((synced) => {
      this.updateBrandBadge(synced);
      const tplToApply = this.pendingTemplateKey;
      this.pendingTemplateKey = undefined;
      seedEmptyBoardContent(store, tplToApply);

      // Automatically frame & fit the entire process cleanly on screen at 100% zoom!
      setTimeout(() => {
        engine.fitToContent();
      }, 150);
    });
  }

  private updateBrandBadge(isSynced: boolean): void {
    const badge = document.getElementById('brandPersistenceBadge');
    if (badge) {
      badge.textContent = isSynced ? 'IndexedDB Persistent' : 'Syncing Storage...';
      badge.className = isSynced ? 'badge-offline-first synced' : 'badge-offline-first pending';
    }
  }

  private handleAddElement(store: CRDTStore, engine: CanvasEngine, type: ElementType, color: string): void {
    const cam = engine.getCamera();
    const offset = (this.spawnCounter++ % 5) * 24;
    const x = cam.x - 110 + offset;
    const y = cam.y - 70 + offset;
    const defaultText =
      type === 'sticky'
        ? 'Note text...'
        : type === 'circle'
        ? 'Circle'
        : type === 'text'
        ? 'Heading text'
        : type === 'frame'
        ? 'Slide Frame'
        : 'Box';
    const id = store.createElement(
      type,
      x,
      y,
      defaultText,
      color,
      type === 'circle' ? 140 : type === 'frame' ? 480 : 220,
      type === 'circle' ? 140 : type === 'frame' ? 320 : 120,
      undefined,
      undefined,
      { fontFamily: this.activeFontFamily }
    );
    engine.setSelectedId(id);
    engine.setTool('select');
    this.primaryApp.toolbar.setTool('select');
    this.studioRail?.setTool('select');
  }

  private toggleDualMode(): void {
    this.isDualMode = !this.isDualMode;
    const splitWorkspace = document.getElementById('splitWorkspace')!;
    const secondaryPanel = document.getElementById('secondaryClientPanel')!;

    if (this.isDualMode) {
      splitWorkspace.classList.add('dual-mode');
      secondaryPanel.style.display = 'flex';
      this.primaryApp.toolbar.setDualMode(true);

      if (!this.secondaryApp) {
        const urlParams = new URLSearchParams(window.location.search);
        this.secondaryApp = createSecondaryClient({
          roomName: this.primaryApp.store.roomName,
          wsServerUrl: this.getWsServerUrl(urlParams),
          primaryToolbar: this.primaryApp.toolbar,
          onActivateSecondary: () => {
            this.activeClient = 'secondary';
          },
          isDualMode: () => this.isDualMode && Boolean(this.primaryApp),
          onDualPeerUpdate: (peer) => {
            this.dualPeerForPrimary = peer;
            this.syncMergedPeers('primary');
          },
          onSecondaryPeersChange: (peers) => {
            this.secondaryWsPeers = peers;
            this.syncMergedPeers('secondary');
          },
          onUploadFile: (app, file, worldPos) =>
            uploadAndInsertImageFile(
              app,
              false,
              this.propertyInspector,
              this.studioRail,
              this.showToastBound,
              file,
              worldPos
            ),
          onAddElement: (store, engine, type, color) => this.handleAddElement(store, engine, type, color),
          showToast: this.showToastBound
        });
      } else {
        setTimeout(() => {
          this.primaryApp.engine.resizeCanvas();
          this.secondaryApp?.engine.resizeCanvas();
        }, 80);
      }
    } else {
      splitWorkspace.classList.remove('dual-mode');
      secondaryPanel.style.display = 'none';
      this.primaryApp.toolbar.setDualMode(false);
      this.activeClient = 'primary';
      setTimeout(() => {
        this.primaryApp.engine.resizeCanvas();
      }, 80);
    }
  }

  private toggle1000WorkersSimulation(): void {
    this.workerSim.toggle({
      store: this.primaryApp.store,
      primaryEngine: this.primaryApp.engine,
      getSecondaryEngine: () => this.secondaryApp?.engine ?? null,
      isDualMode: () => this.isDualMode,
      getPrimaryPeers: () => this.primaryWsPeers,
      syncPrimaryPeers: () => this.syncMergedPeers('primary'),
      showToast: this.showToastBound
    });
  }

  private showToastBound = (message: string, type: ToastType = 'info'): void => {
    this.showToast(message, type);
  };

  private showToast(message: string, type: ToastType = 'info'): void {
    showToastNotification(message, type);
  }

  private getActiveApp(): AppInstance {
    if (this.isDualMode && this.activeClient === 'secondary' && this.secondaryApp) {
      return this.secondaryApp;
    }
    return this.primaryApp;
  }

  private setupGlobalShortcuts(): void {
    if (this.globalShortcutsBound) return;
    this.globalShortcutsBound = true;
    bindGlobalCanvasShortcuts({
      isCanvasReady: () => this.canvasInitialized,
      getPrimaryApp: () => this.primaryApp,
      getSecondaryApp: () => this.secondaryApp,
      getActiveApp: () => this.getActiveApp(),
      getStudioRail: () => this.studioRail,
      onAddElement: (store, engine, type, color) => this.handleAddElement(store, engine, type, color),
      showToast: this.showToastBound
    });
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const skipLink = document.getElementById('globalSkipLink');
  skipLink?.addEventListener('click', (e) => {
    const landingVisible = document.getElementById('landingView')?.style.display !== 'none';
    const dashVisible = document.getElementById('dashboardView')?.style.display !== 'none';
    const target = landingVisible
      ? document.getElementById('landingMain')
      : dashVisible
        ? document.getElementById('dashMainContent')
        : document.getElementById('primaryCanvasContainer');
    if (target) {
      e.preventDefault();
      target.focus({ preventScroll: false });
    }
  });
  new CollaborativeCanvasApp();
});
