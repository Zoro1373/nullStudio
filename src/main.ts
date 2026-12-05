import './styles/obsidian.css';
import './styles/landing.css';
import './styles/dashboard.css';
import './styles/launchReel.css';
import './styles/menubar.css';
import { initTheme, toggleTheme } from './utils/theme';
import { CRDTStore } from './store/crdt';
import { CanvasEngine } from './canvas/controller';
import { CollaborativeToolbar } from './components/toolbar';
import { PropertyInspector } from './components/propertyInspector';
import { StudioRail, type UploadedMediaAsset } from './components/studioRail';
import { showAlert, showConfirm, showPrompt } from './components/studioModal';
import {
  ensureAuthSession,
  exchangeShareToken,
  stripShareParamsFromAddressBar,
  fetchRoomAccess,
  createRoomShareLink,
  listRoomShareLinks,
  revokeRoomShareLink,
  type ServerRoomRole
} from './utils/authClient';
import { escapeHtml } from './utils/sanitize';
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
import { ExportImportManager } from './utils/exportImport';
import { processAndUploadImage } from './utils/mediaPipeline';
import { CURATED_FONTS, matchCuratedFont } from './utils/fonts';
import { placeTemplate, TEMPLATES_GALLERY } from './templates/gallery';
import { LandingPage } from './components/landingPage';
import { DashboardView } from './components/dashboard';
import { LaunchReel } from './components/launchReel';
import type { BeforeInstallPromptEvent, ElementType, UserPresence } from './types/canvas';

interface AppInstance {
  store: CRDTStore;
  engine: CanvasEngine;
  toolbar: CollaborativeToolbar;
  hud: TelemetryHUD;
  container: HTMLElement;
  textEditorOverlay: HTMLTextAreaElement;
  activeEditingId: string | null;
}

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
  private workerSimActive = false;
  private workerSimRafId: number | null = null;
  private workerSimLastCrdtTick = 0;
  private simWorkers: Array<{ id: number; name: string; color: string; x: number; y: number; vx: number; vy: number }> = [];
  private simElementIds: string[] = [];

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
    this.workerSimActive = false;
    if (this.workerSimRafId !== null) {
      cancelAnimationFrame(this.workerSimRafId);
      this.workerSimRafId = null;
    }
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

    if (target === 'primary' && this.workerSimActive) {
      for (const w of this.simWorkers) {
        merged.set(w.id, {
          name: w.name,
          color: w.color,
          cursor: { x: Math.round(w.x), y: Math.round(w.y) },
          selectedIds: []
        });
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
      onRequestEdit: (id) => this.openTextEditor(this.primaryApp, id),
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
        void this.handleImageFileUpload(this.primaryApp, file, { x: worldX, y: worldY });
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

    const deleteSelected = () => {
      const selIds = engine.getSelectedIds();
      if (selIds.length > 0) {
        store.deleteElements(selIds);
        engine.setSelectedIds([]);
      }
    };

    const duplicateSelected = () => {
      const selIds = engine.getSelectedIds();
      if (selIds.length > 0) {
        const newIds = store.duplicateElements(selIds);
        engine.setSelectedIds(newIds);
        this.showToast(`Duplicated ${newIds.length} element(s)`, 'success');
      }
    };

    const groupSelected = () => {
      const selIds = engine.getSelectedIds();
      if (selIds.length > 1) {
        const gid = store.groupElements(selIds);
        this.showToast(`Grouped ${selIds.length} items (ID: ${gid.slice(0, 8)})`, 'success');
      }
    };

    const ungroupSelected = () => {
      const selId = engine.getSelectedId();
      if (selId) {
        const el = store.getAllElements().get(selId);
        if (el?.groupId) {
          store.ungroupElements(el.groupId);
          this.showToast('Elements ungrouped', 'info');
        }
      }
    };

    const alignSelected = (alignment: 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom') => {
      const selIds = engine.getSelectedIds();
      if (selIds.length > 1) {
        store.alignElements(selIds, alignment);
        this.showToast(`Aligned ${alignment}`, 'info');
      }
    };

    const distributeSelected = (dir: 'horizontal' | 'vertical') => {
      const selIds = engine.getSelectedIds();
      if (selIds.length > 2) {
        store.distributeElements(selIds, dir);
        this.showToast(`Distributed ${dir}`, 'info');
      }
    };

    const bringToFront = () => {
      const selId = engine.getSelectedId();
      if (selId) store.bringToFront(selId);
    };

    const sendToBack = () => {
      const selId = engine.getSelectedId();
      if (selId) store.sendToBack(selId);
    };

    const toggleLock = () => {
      const selIds = engine.getSelectedIds();
      if (selIds.length === 0) return;
      const elements = store.getAllElements();
      const firstEl = elements.get(selIds[0]);
      const nextLocked = !firstEl?.locked;
      store.transact(() => {
        selIds.forEach((id) => store.updateElement(id, { locked: nextLocked }));
      });
      this.showToast(nextLocked ? `Locked ${selIds.length} element(s)` : `Unlocked ${selIds.length} element(s)`, 'info');
    };

    const toolbar = new CollaborativeToolbar(toolbarContainer, {
      onToolSelect: (tool) => {
        engine.setTool(tool);
        this.studioRail?.setTool(tool);
      },
      onAddElement: (type, color) => this.handleAddElement(store, engine, type, color),
      onColorChange: (color) => {
        const selIds = engine.getSelectedIds();
        selIds.forEach((id) => store.updateElementColor(id, color));
        this.studioRail?.setColor(color);
      },
      onUndo: () => store.undo(),
      onRedo: () => store.redo(),
      onDeleteSelected: deleteSelected,
      onDuplicateSelected: duplicateSelected,
      onGroupSelected: groupSelected,
      onUngroupSelected: ungroupSelected,
      onAlign: alignSelected,
      onDistribute: distributeSelected,
      onBringToFront: bringToFront,
      onSendToBack: sendToBack,
      onLockToggle: toggleLock,
      onToggleSnapGrid: () => {
        const on = engine.toggleSnapToGrid();
        this.showToast(on ? 'Snap to Grid: ON (20px)' : 'Snap to Grid: OFF', 'info');
        return on;
      },
      onToggleLayers: () => this.layersPanel.toggle(),
      onToggleAi: () => this.aiDrawer.toggle(),
      onToggleComments: () => this.collabUi.togglePanel('comments'),
      onToggleVoting: () => this.collabUi.togglePanel('voting'),
      onToggleTasks: () => this.collabUi.togglePanel('tasks'),
      onToggleTimeline: () => this.collabUi.togglePanel('timeline'),
      onStartPresentation: () => this.presentationMode.startPresentation(),
      onSpawn500: (count) => {
        const cam = engine.getCamera();
        store.spawnStressTest(count, cam.x, cam.y);
      },
      onSimulate1000Workers: () => this.toggle1000WorkersSimulation(),
      onClearBoard: () => {
        store.clearAll();
        engine.setSelectedIds([]);
        toolbar.updateSelectionState(false, 0);
      },
      onToggleDualClient: () => this.toggleDualMode(),
      onResetView: () => engine.setCamera(0, 0, 1.0),
      onToggleDebugger: () => this.syncDrawer.toggle(),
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
        this.showToast(on ? 'Minimap Enabled' : 'Minimap Hidden', 'info');
      },
      onExportPNG: async () => {
        toolbar.setExportBusy(true, 'Exporting PNG...');
        try {
          const elements = Array.from(store.getAllElements().values());
          const blob = await ExportImportManager.exportToPNGAsync(elements);
          ExportImportManager.triggerDownload(blob, `canvas_export_${Date.now()}.png`, 'image/png');
          this.showToast('Canvas Exported to PNG', 'success');
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Failed to export PNG.';
          await showAlert({ title: 'PNG Export Failed', message: msg, tone: 'danger' });
        } finally {
          toolbar.setExportBusy(false);
        }
      },
      onExportSVG: async () => {
        toolbar.setExportBusy(true, 'Exporting SVG...');
        try {
          const elements = Array.from(store.getAllElements().values());
          const blob = await ExportImportManager.exportToSVGAsync(elements);
          ExportImportManager.triggerDownload(blob, `canvas_vector_${Date.now()}.svg`, 'image/svg+xml');
          this.showToast('Canvas Exported to SVG Vector', 'success');
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Failed to export SVG.';
          await showAlert({ title: 'SVG Export Failed', message: msg, tone: 'danger' });
        } finally {
          toolbar.setExportBusy(false);
        }
      },
      onExportPDF: () => {
        window.print();
      },
      onExportMarkdown: () => {
        const md = store.exportToMarkdown();
        ExportImportManager.triggerDownload(md, `canvas_notes_${Date.now()}.md`, 'text/markdown');
        this.showToast('Notes Exported to Markdown', 'success');
      },
      onExportJSON: async () => {
        toolbar.setExportBusy(true, 'Exporting JSON...');
        try {
          const blob = await ExportImportManager.exportToJSONAsync(store);
          ExportImportManager.triggerDownload(blob, `canvas_board_${Date.now()}.json`, 'application/json');
          this.showToast('Board Exported to JSON', 'success');
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Failed to export JSON v2.';
          await showAlert({ title: 'JSON Export Failed', message: msg, tone: 'danger' });
        } finally {
          toolbar.setExportBusy(false);
        }
      },
      onExportCSV: () => {
        const csv = ExportImportManager.exportTasksToCSV(Array.from(store.getAllElements().values()));
        ExportImportManager.triggerDownload(csv, `canvas_tasks_${Date.now()}.csv`, 'text/csv');
        this.showToast('Tasks Exported to CSV', 'success');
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
                  this.showToast(`Imported ${res.importedCount} elements onto canvas!`, 'success');
                } else {
                  this.showToast(`Import error: ${res.error}`, 'danger');
                }
              }
            };
            reader.readAsText(file);
          }
        };
        input.click();
      },
      onShare: () => {
        void this.openShareManagerModal(roomParam);
      },
      onToggleTheme: () => {
        const next = toggleTheme();
        this.showToast(`Switched to ${next} theme`, 'info');
      },
      onBackToDashboard: () => {
        this.showView('dashboard');
      },
      onInstallApp: () => {
        if (this.deferredPwaPrompt) {
          void this.deferredPwaPrompt.prompt();
          void this.deferredPwaPrompt.userChoice.then((choice) => {
            if (choice.outcome === 'accepted') {
              this.showToast('CollabCanvas installed as native app!', 'success');
            }
            this.deferredPwaPrompt = null;
          });
        } else {
          this.showToast('App is ready! Use your browser address bar icon or Menu to install.', 'info');
        }
      }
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
      onDuplicateSelected: duplicateSelected,
      onGroupSelected: groupSelected,
      onUngroupSelected: ungroupSelected,
      onAlign: alignSelected,
      onDistribute: distributeSelected,
      onBringToFront: bringToFront,
      onSendToBack: sendToBack,
      onLockToggle: toggleLock,
      onToggleComments: () => this.collabUi.togglePanel('comments'),
      onToggleTasks: () => this.collabUi.togglePanel('tasks'),
      onDeleteSelected: deleteSelected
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
          void this.handleImageFileUpload(this.getActiveApp(), file);
        },
        onSelectMediaAsset: (asset: UploadedMediaAsset) => {
          const app = this.getActiveApp();
          this.insertUploadedImageElement(
            app,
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
        this.closeTextEditor(this.primaryApp);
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
      this.updateEditorPosition(this.primaryApp);
      toolbar.setZoom(engine.getCamera().zoom);
    });

    // Seed starter content or apply requested template once synced
    store.whenSynced().then((synced) => {
      this.updateBrandBadge(synced);
      const tplToApply = this.pendingTemplateKey;
      this.pendingTemplateKey = undefined;
      if (tplToApply && TEMPLATES_GALLERY[tplToApply] && store.getAllElements().size === 0) {
        placeTemplate(tplToApply, store, { x: 0, y: 0 });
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

  private isValidRasterImageFile(file: File): boolean {
    if (!file || file.size <= 0) return false;
    if (file.type) {
      return /^image\/(png|jpeg|jpg|webp|gif|bmp|avif)$/i.test(file.type);
    }
    return /\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(file.name || '');
  }

  private computeInitialImageDisplaySize(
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

  private insertUploadedImageElement(
    app: AppInstance,
    url: string,
    naturalWidth: number,
    naturalHeight: number,
    caption: string,
    centerWorld: { x: number; y: number }
  ): string {
    const { width, height } = this.computeInitialImageDisplaySize(naturalWidth, naturalHeight, 420);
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
    if (app === this.primaryApp) {
      this.propertyInspector?.setElementsMap(elements);
    }
    app.engine.setSelectedId(createdId);
    app.engine.setTool('select');
    app.toolbar.setTool('select');
    if (app === this.primaryApp) {
      this.studioRail?.setTool('select');
    }
    return createdId;
  }

  private async handleImageFileUpload(
    app: AppInstance,
    file: File,
    targetCenterWorld?: { x: number; y: number }
  ): Promise<void> {
    if (!this.isValidRasterImageFile(file)) {
      await showAlert({
        title: 'Unsupported Image File',
        message: `"${file?.name || 'Selected file'}" is not a supported raster image (PNG, JPEG, WebP, GIF, BMP, or AVIF).`,
        tone: 'danger'
      });
      return;
    }

    this.studioRail?.setMediaUploading(true, `Optimizing ${file.name} to WebP...`);
    try {
      const uploaded = await processAndUploadImage(file, '', app.store.roomName);
      const center = targetCenterWorld ?? app.engine.getCamera();
      this.insertUploadedImageElement(app, uploaded.url, uploaded.width, uploaded.height, file.name, center);
      this.studioRail?.addMediaAsset({
        url: uploaded.url,
        name: file.name,
        width: uploaded.width,
        height: uploaded.height
      });
      this.showToast(`Uploaded "${file.name}" (${uploaded.width}×${uploaded.height} WebP)`, 'success');
    } catch (err) {
      const detail = err instanceof Error ? err.message : 'Unexpected upload error.';
      await showAlert({
        title: 'Image Upload Failed',
        message: `Could not process and upload "${file.name}": ${detail}`,
        tone: 'danger'
      });
    } finally {
      this.studioRail?.setMediaUploading(false);
    }
  }

  private openTextEditor(app: AppInstance, id: string): void {
    const el = app.store.getAllElements().get(id);
    if (!el) return;

    app.activeEditingId = id;
    const overlay = app.textEditorOverlay;
    overlay.value = el.text;
    overlay.style.display = 'block';

    this.updateEditorPosition(app);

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
        this.closeTextEditor(app);
      }
    };

    overlay.onblur = commit;
    overlay.onkeydown = (e) => {
      if (e.key === 'Escape') {
        this.closeTextEditor(app);
      } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        commit();
      }
    };
  }

  private updateEditorPosition(app: AppInstance): void {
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

  private closeTextEditor(app: AppInstance): void {
    app.activeEditingId = null;
    app.textEditorOverlay.style.display = 'none';
    app.textEditorOverlay.oninput = null;
    app.textEditorOverlay.onblur = null;
    app.textEditorOverlay.onkeydown = null;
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
        this.initSecondaryClient();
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

  private initSecondaryClient(): void {
    const secContainer = document.getElementById('secondaryCanvasContainer')!;
    const secHudContainer = document.getElementById('secondaryHudContainer')!;
    const secOverlay = document.getElementById('secondaryTextEditorOverlay') as HTMLTextAreaElement;
    const secondaryPanel = document.getElementById('secondaryClientPanel');

    secondaryPanel?.addEventListener('pointerenter', () => { this.activeClient = 'secondary'; });
    secondaryPanel?.addEventListener('pointerdown', () => { this.activeClient = 'secondary'; });

    const urlParams = new URLSearchParams(window.location.search);
    const wsServerUrl = this.getWsServerUrl(urlParams);

    const store = new CRDTStore({
      roomName: this.primaryApp.store.roomName,
      userName: 'Bob (Client B)',
      userColor: '#ec4899',
      serverUrl: wsServerUrl,
      enableWebrtc: false
    });

    const engine = new CanvasEngine({
      onElementMoved: (id, x, y) => store.updateElementPosition(id, x, y),
      onElementsMoved: (ids, dx, dy) => store.moveElements(ids, dx, dy),
      onElementsMovedBatch: (updates) => store.updateElementsPositions(updates),
      onElementResized: (id, x, y, width, height) => store.updateElement(id, { x, y, width, height }),
      onElementRotated: (id, rotation) => store.updateElement(id, { rotation }),
      onDragStart: () => store.stopCapturing(),
      onDragEnd: () => store.stopCapturing(),
      onRequestEdit: (id) => this.openTextEditor(this.secondaryApp!, id),
      onResolveConflict: (id, keepOther) => {
        store.resolveConflict(id, keepOther);
        this.showToast(keepOther ? 'Restored local alternative value' : 'Kept merged value', 'info');
      },
      onStatsUpdate: (stats) => this.secondaryApp?.hud.setStats(stats),
      onCursorMove: (x, y, sel) => {
        store.updateCursor(x, y, sel);
        if (this.isDualMode && this.primaryApp) {
          this.dualPeerForPrimary = {
            name: 'Bob (Client B)',
            color: '#ec4899',
            cursor: { x: Math.round(x), y: Math.round(y) },
            selectedIds: sel
          };
          this.syncMergedPeers('primary');
        }
      },
      onCreateConnector: (fromId, toId) => {
        store.createElement('connector', 0, 0, '', '#ec4899', 0, 0, fromId, toId);
        engine.setTool('select');
      },
      onFileDrop: (file, worldX, worldY) => {
        if (this.secondaryApp) {
          void this.handleImageFileUpload(this.secondaryApp, file, { x: worldX, y: worldY });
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

    this.secondaryApp = {
      store,
      engine,
      toolbar: this.primaryApp.toolbar,
      hud,
      container: secContainer,
      textEditorOverlay: secOverlay,
      activeEditingId: null
    };

    engine.init(secContainer);
    engine.setLocalUser('Bob (Client B)', '#ec4899');
    // Stagger secondary engine to draw on odd rAF frames only —
    // halves CPU load in dual mode so both canvases stay at 60 FPS.
    engine.setFrameOffset(1);

    store.onElementsChange((elements, changedIds, removedIds) => {
      engine.patchElements(elements, changedIds, removedIds);
      if (this.secondaryApp?.activeEditingId && !elements.has(this.secondaryApp.activeEditingId)) {
        this.closeTextEditor(this.secondaryApp);
      }
    });

    store.onStatusChange((status) => {
      hud.setConnectionStatus(status);
    });

    store.onAwarenessChange((peers) => {
      this.secondaryWsPeers = peers;
      this.syncMergedPeers('secondary');
    });

    engine.onCameraChange(() => {
      if (this.secondaryApp) {
        this.updateEditorPosition(this.secondaryApp);
      }
    });

    // Auto-frame Bob's canvas once elements are synced
    setTimeout(() => {
      engine.fitToContent();
    }, 180);

    // Bind Bob's toolbar action buttons
    document.getElementById('secBtnAddNote')?.addEventListener('click', () => {
      this.handleAddElement(store, engine, 'sticky', '#fbcfe8');
    });
    document.getElementById('secBtnAddBox')?.addEventListener('click', () => {
      this.handleAddElement(store, engine, 'rectangle', '#f472b6');
    });
    document.getElementById('secBtnAddCircle')?.addEventListener('click', () => {
      this.handleAddElement(store, engine, 'circle', '#ec4899');
    });
    document.getElementById('secBtnAddText')?.addEventListener('click', () => {
      this.handleAddElement(store, engine, 'text', '#ffffff');
    });
    document.getElementById('secBtnConnect')?.addEventListener('click', () => {
      engine.setTool('connector');
      this.showToast('Bob: Click an element then another to connect', 'info');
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
      this.showToast("Framed Bob's view to content", 'info');
    });
  }

  private toggle1000WorkersSimulation(): void {
    const btn = document.getElementById('btnSimulate1000Workers');
    if (this.workerSimActive) {
      this.workerSimActive = false;
      if (this.workerSimRafId !== null) {
        cancelAnimationFrame(this.workerSimRafId);
        this.workerSimRafId = null;
      }
      this.simWorkers = [];
      this.syncMergedPeers('primary');
      if (btn) {
        btn.classList.remove('btn-accent-active');
        btn.innerHTML = '<span>👥 1000 Workers</span>';
      }
      this.showToast('Stopped 1,000-worker simulation', 'info');
      return;
    }

    this.workerSimActive = true;
    const store = this.primaryApp.store;
    const cam = this.primaryApp.engine.getCamera();

    // Ensure board has enough objects for 1,000 workers to collaborate on
    if (store.getAllElements().size < 200) {
      store.spawnStressTest(250, cam.x, cam.y);
    }

    this.simElementIds = Array.from(store.getAllElements().keys()).filter((id) => {
      const el = store.getAllElements().get(id);
      return Boolean(el && !el.deleted && el.type !== 'connector');
    });

    const colors = ['#3b82f6', '#ec4899', '#10b981', '#f59e0b', '#8b5cf6', '#06b6d4', '#f43f5e'];
    this.simWorkers = [];
    const simPeerEntries: Array<{ id: number; presence: UserPresence }> = [];
    for (let i = 0; i < 1000; i++) {
      const angle = (i / 1000) * Math.PI * 2;
      const dist = 120 + ((i * 73) % 1400);
      const sx = cam.x + Math.cos(angle) * dist;
      const sy = cam.y + Math.sin(angle) * (dist * 0.65);
      const color = colors[i % colors.length];
      const name = `Worker-${i + 1}`;
      const id = 50000 + i;
      this.simWorkers.push({
        id,
        name,
        color,
        x: sx,
        y: sy,
        vx: ((i % 7) - 3) * 1.4 || 1.2,
        vy: (((i * 3) % 7) - 3) * 1.2 || -1.1
      });
      simPeerEntries.push({
        id,
        presence: {
          name,
          color,
          cursor: { x: Math.round(sx), y: Math.round(sy) },
          selectedIds: []
        }
      });
    }

    const persistentSimPeers = new Map<number, UserPresence>(this.primaryWsPeers);
    for (const entry of simPeerEntries) {
      persistentSimPeers.set(entry.id, entry.presence);
    }

    if (btn) {
      btn.classList.add('btn-accent-active');
      btn.innerHTML = '<span>👥 Stop 1000</span>';
    }
    this.showToast('Live 1,000-worker simulation active (60 FPS)', 'success');

    this.workerSimLastCrdtTick = performance.now();
    let lastSimFrameAt = 0;
    const step = (now: number) => {
      if (!this.workerSimActive) return;

      // Cap simulation updates at ~60 Hz so 120Hz/144Hz monitors don't over-render 2.4x
      if (now - lastSimFrameAt < 15.5) {
        this.workerSimRafId = requestAnimationFrame(step);
        return;
      }
      lastSimFrameAt = now;

      const minX = cam.x - 1600;
      const maxX = cam.x + 1600;
      const minY = cam.y - 1000;
      const maxY = cam.y + 1000;

      // Zero-allocation in-place coordinate update for all 1,000 workers
      for (let i = 0; i < this.simWorkers.length; i++) {
        const w = this.simWorkers[i];
        w.x += w.vx;
        w.y += w.vy;
        if (w.x < minX || w.x > maxX) w.vx = -w.vx;
        if (w.y < minY || w.y > maxY) w.vy = -w.vy;
        const c = simPeerEntries[i].presence.cursor!;
        c.x = w.x;
        c.y = w.y;
      }

      this.primaryApp.engine.setPeers(persistentSimPeers);
      // Keep secondary engine painted too when dual-mode is active
      if (this.isDualMode && this.secondaryApp) {
        this.secondaryApp.engine.markDirty();
      }

      // Periodically apply real batched CRDT mutations from simulated workers
      if (now - this.workerSimLastCrdtTick >= 250 && this.simElementIds.length > 0) {
        this.workerSimLastCrdtTick = now;
        const batch: Array<{ id: string; x: number; y: number }> = [];
        const all = store.getAllElements();
        const baseIdx = Math.floor(now / 250) % this.simElementIds.length;
        for (let k = 0; k < Math.min(16, this.simElementIds.length); k++) {
          const id = this.simElementIds[(baseIdx + k * 13) % this.simElementIds.length];
          const el = all.get(id);
          if (el && !el.locked) {
            batch.push({
              id,
              x: el.x + ((k % 2 === 0 ? 1 : -1) * 4),
              y: el.y + ((k % 3 === 0 ? 1 : -1) * 3)
            });
          }
        }
        if (batch.length > 0) {
          store.updateElementsPositions(batch);
        }
      }

      this.workerSimRafId = requestAnimationFrame(step);
    };

    this.workerSimRafId = requestAnimationFrame(step);
  }

  private showToast(message: string, type: 'info' | 'success' | 'danger' = 'info'): void {
    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    toast.textContent = message;
    let container = document.getElementById('toastContainer');
    if (!container) {
      container = document.createElement('div');
      container.id = 'toastContainer';
      container.className = 'toast-container';
      document.body.appendChild(container);
    }
    container.appendChild(toast);
    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transition = 'opacity 0.3s ease';
      setTimeout(() => toast.remove(), 300);
    }, 2800);
  }

  private getActiveApp(): AppInstance {
    if (this.isDualMode && this.activeClient === 'secondary' && this.secondaryApp) {
      return this.secondaryApp;
    }
    return this.primaryApp;
  }

  private async openShareManagerModal(roomId: string): Promise<void> {
    if (this.currentServerRole !== 'owner' && this.currentServerRole !== 'admin') {
      await showAlert({
        title: `Shared Access (${this.currentServerRole.toUpperCase()})`,
        message: 'Only the room owner or an administrator can create or revoke share links.',
        tone: 'info',
        confirmLabel: 'OK'
      });
      return;
    }

    const existingBackdrop = document.getElementById('roomShareModalBackdrop');
    existingBackdrop?.remove();

    const backdrop = document.createElement('div');
    backdrop.id = 'roomShareModalBackdrop';
    backdrop.className = 'studio-modal-backdrop open';
    backdrop.setAttribute('role', 'presentation');

    const dialog = document.createElement('div');
    dialog.className = 'studio-modal';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-label', 'Share Board Access');

    dialog.innerHTML = `
      <div class="studio-modal-header">
        <h3 class="studio-modal-title">Share Board &amp; Permissions</h3>
        <button type="button" id="shareModalCloseBtn" class="studio-modal-close" aria-label="Close share dialog">&times;</button>
      </div>
      <div class="studio-modal-body">
        <p class="studio-modal-message">Links are cryptographically scoped to this room, expire automatically, and can be revoked anytime.</p>
        <div style="display:flex;gap:8px;align-items:center;">
          <select id="shareRoleSelect" class="studio-modal-input" aria-label="Share role">
            <option value="editor">Editor (Can edit &amp; sync)</option>
            <option value="viewer">Viewer (Read-only enforced)</option>
          </select>
          <select id="shareTtlSelect" class="studio-modal-input" aria-label="Expiration">
            <option value="3600">1 hour</option>
            <option value="86400" selected>24 hours</option>
            <option value="604800">7 days</option>
          </select>
        </div>
        <button type="button" id="shareCreateBtn" class="studio-modal-btn studio-modal-btn-primary">Create &amp; Copy Share Link</button>
        <div id="shareCreatedBox" style="display:none;font-size:0.75rem;word-break:break-all;padding:8px;border:1px solid var(--border-default);border-radius:8px;background:var(--bg-app);"></div>
        <div style="font-size:0.76rem;font-weight:600;color:var(--text-secondary);margin-top:4px;">Issued Share Links</div>
        <div id="shareLinksList" style="max-height:180px;overflow-y:auto;display:flex;flex-direction:column;gap:6px;">
          <span style="font-size:0.75rem;color:var(--text-muted);">Loading links...</span>
        </div>
      </div>
      <div class="studio-modal-footer">
        <button type="button" id="shareDoneBtn" class="studio-modal-btn studio-modal-btn-secondary">Done</button>
      </div>
    `;

    backdrop.appendChild(dialog);
    document.body.appendChild(backdrop);

    const closeModal = () => backdrop.remove();
    dialog.querySelector('#shareModalCloseBtn')?.addEventListener('click', closeModal);
    dialog.querySelector('#shareDoneBtn')?.addEventListener('click', closeModal);
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeModal();
    });

    const renderShares = async () => {
      const listEl = dialog.querySelector('#shareLinksList');
      if (!listEl) return;
      const shares = await listRoomShareLinks(roomId);
      if (shares.length === 0) {
        listEl.innerHTML = '<span style="font-size:0.75rem;color:var(--text-muted);">No share links issued yet.</span>';
        return;
      }
      listEl.innerHTML = shares
        .map((s) => {
          const expired = Date.now() >= s.expiresAt;
          const status = s.revoked ? 'Revoked' : expired ? 'Expired' : 'Active';
          return `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 8px;border:1px solid var(--border-subtle);border-radius:6px;background:var(--bg-app);font-size:0.74rem;">
              <div>
                <strong>${escapeHtml(s.role.toUpperCase())}</strong> • ${escapeHtml(status)}
                <div style="font-size:0.68rem;color:var(--text-muted);">Exp: ${escapeHtml(new Date(s.expiresAt).toLocaleString())}</div>
              </div>
              ${
                !s.revoked
                  ? `<button type="button" class="studio-modal-btn studio-modal-btn-danger share-revoke-btn" data-jti="${escapeHtml(s.jti)}" style="padding:4px 8px;font-size:0.7rem;">Revoke</button>`
                  : ''
              }
            </div>
          `;
        })
        .join('');

      listEl.querySelectorAll('.share-revoke-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const jti = btn.getAttribute('data-jti');
          if (!jti) return;
          const res = await revokeRoomShareLink(roomId, jti);
          if (res.ok) {
            this.showToast('Share link revoked and active peers disconnected', 'info');
            await renderShares();
          } else {
            this.showToast(res.error || 'Failed to revoke link', 'danger');
          }
        });
      });
    };

    dialog.querySelector('#shareCreateBtn')?.addEventListener('click', async () => {
      const roleSel = dialog.querySelector<HTMLSelectElement>('#shareRoleSelect');
      const ttlSel = dialog.querySelector<HTMLSelectElement>('#shareTtlSelect');
      const role = roleSel?.value === 'viewer' ? 'viewer' : 'editor';
      const ttl = Number(ttlSel?.value) || 86400;
      const created = await createRoomShareLink(roomId, role, ttl);
      if (!created.ok || !created.token) {
        this.showToast(created.error || 'Could not create share link', 'danger');
        return;
      }
      const shareUrl = `${window.location.origin}/?room=${encodeURIComponent(roomId)}&share=${encodeURIComponent(created.token)}`;
      const box = dialog.querySelector<HTMLElement>('#shareCreatedBox');
      if (box) {
        box.style.display = 'block';
        box.textContent = shareUrl;
      }
      try {
        await navigator.clipboard?.writeText(shareUrl);
        this.showToast(`Copied ${role} share link to clipboard!`, 'success');
      } catch {
        this.showToast(`Created ${role} share link`, 'success');
      }
      await renderShares();
    });

    await renderShares();
  }

  private setupGlobalShortcuts(): void {
    if (this.globalShortcutsBound) return;
    this.globalShortcutsBound = true;

    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') {
        this.primaryApp?.engine.setSpacePan(false);
        this.secondaryApp?.engine.setSpacePan(false);
      }
    });

    window.addEventListener('keydown', (e) => {
      const canvasViewEl = document.getElementById('canvasView');
      if (!this.canvasInitialized || !canvasViewEl || canvasViewEl.style.display === 'none') return;
      if (document.body.classList.contains('presentation-mode-active')) return;
      const targetEl = e.target as HTMLElement | null;
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        targetEl?.isContentEditable
      ) {
        return;
      }

      const app = this.getActiveApp();
      if (!app) return;
      const isBob = app === this.secondaryApp;
      const key = e.key.toLowerCase();

      if (e.code === 'Space' && !e.repeat) {
        e.preventDefault();
        app.engine.setSpacePan(true);
        return;
      }

      // Undo / Redo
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

      // Duplicate (Ctrl+D)
      if ((e.ctrlKey || e.metaKey) && key === 'd') {
        e.preventDefault();
        const selIds = app.engine.getSelectedIds();
        if (selIds.length > 0) {
          const dup = app.store.duplicateElements(selIds);
          app.engine.setSelectedIds(dup);
          this.showToast(`Duplicated ${dup.length} element(s)`, 'success');
        }
        return;
      }

      // Select All (Ctrl+A)
      if ((e.ctrlKey || e.metaKey) && key === 'a') {
        e.preventDefault();
        app.engine.selectAll();
        return;
      }

      // Group (Ctrl+G)
      if ((e.ctrlKey || e.metaKey) && key === 'g') {
        e.preventDefault();
        const selIds = app.engine.getSelectedIds();
        if (e.shiftKey) {
          // Ungroup
          const selId = app.engine.getSelectedId();
          if (selId) {
            const el = app.store.getAllElements().get(selId);
            if (el?.groupId) {
              app.store.ungroupElements(el.groupId);
              this.showToast('Ungrouped elements', 'info');
            }
          }
        } else if (selIds.length > 1) {
          app.store.groupElements(selIds);
          this.showToast(`Grouped ${selIds.length} elements`, 'success');
        }
        return;
      }

      // Delete selected
      if (e.key === 'Delete' || e.key === 'Backspace') {
        const selIds = app.engine.getSelectedIds();
        if (selIds.length > 0) {
          e.preventDefault();
          app.store.deleteElements(selIds);
          app.engine.setSelectedIds([]);
        }
        return;
      }

      // Escape -> Deselect & return to select tool
      if (e.key === 'Escape') {
        e.preventDefault();
        app.engine.setSelectedId(null);
        app.engine.setTool('select');
        if (!isBob) {
          this.primaryApp.toolbar.setTool('select');
          this.studioRail?.setTool('select');
        }
        return;
      }

      // '0' or Shift+1 -> Fit whole process to screen
      if (key === '0' || (e.shiftKey && (key === '1' || e.key === '!'))) {
        e.preventDefault();
        app.engine.fitToContent();
        this.showToast(`Framed ${isBob ? "Bob's" : "whole"} process to screen`, 'info');
        return;
      }

      // Single-key Tool Shortcuts
      if (!e.ctrlKey && !e.altKey && !e.metaKey) {
        if (key === 'v') {
          app.engine.setTool('select');
          if (!isBob) {
            this.primaryApp.toolbar.setTool('select');
            this.studioRail?.setTool('select');
          }
        } else if (key === 'n') {
          app.engine.setTool('sticky');
          if (!isBob) {
            this.primaryApp.toolbar.setTool('sticky');
            this.studioRail?.setTool('sticky');
          }
          this.handleAddElement(app.store, app.engine, 'sticky', isBob ? '#fbcfe8' : '#fef08a');
        } else if (key === 'r') {
          app.engine.setTool('rectangle');
          if (!isBob) {
            this.primaryApp.toolbar.setTool('rectangle');
            this.studioRail?.setTool('rectangle');
          }
          this.handleAddElement(app.store, app.engine, 'rectangle', isBob ? '#f472b6' : '#bbf7d0');
        } else if (key === 'c') {
          app.engine.setTool('circle');
          if (!isBob) {
            this.primaryApp.toolbar.setTool('circle');
            this.studioRail?.setTool('circle');
          }
          this.handleAddElement(app.store, app.engine, 'circle', isBob ? '#ec4899' : '#fbcfe8');
        } else if (key === 't') {
          app.engine.setTool('text');
          if (!isBob) {
            this.primaryApp.toolbar.setTool('text');
            this.studioRail?.setTool('text');
          }
          this.handleAddElement(app.store, app.engine, 'text', '#ffffff');
        } else if (key === 'l') {
          app.engine.setTool('connector');
          if (!isBob) {
            this.primaryApp.toolbar.setTool('connector');
            this.studioRail?.setTool('connector');
          }
        } else if (key === 'f') {
          app.engine.setTool('frame');
          if (!isBob) {
            this.primaryApp.toolbar.setTool('frame');
            this.studioRail?.setTool('frame');
          }
          this.handleAddElement(app.store, app.engine, 'frame', '#334155');
        } else if (key === 'h') {
          app.engine.setTool('pan');
          if (!isBob) {
            this.primaryApp.toolbar.setTool('pan');
            this.studioRail?.setTool('pan');
          }
        }
      }
    });
  }
}

document.addEventListener('DOMContentLoaded', () => {
  new CollaborativeCanvasApp();
});
