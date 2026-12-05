import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import { IndexeddbPersistence } from 'y-indexeddb';
import { WebrtcProvider } from 'y-webrtc';
import { nanoid } from 'nanoid';
import { sanitizeImageUrl } from '../utils/sanitize';
import { ensureAuthSession } from '../utils/authClient';
import {
  CanvasElement,
  ConnectionStatus,
  ElementType,
  UserPresence,
  ConflictRecord,
  SyncDebugState,
  MergeEntry,
  SnapshotMeta,
  ChaosMode,
  TaskData,
  CommentItem,
  VotingSession,
  ActivityItem,
  PresentationFrame,
  ORIGINS
} from '../types/canvas';

export interface CRDTStoreOptions {
  roomName?: string;
  serverUrl?: string;
  userName?: string;
  userColor?: string;
  enableIndexedDB?: boolean;
  enableWebrtc?: boolean;
  autoConnect?: boolean;
  skipAuthBootstrap?: boolean;
  onRoomDeleted?: (roomName: string) => void;
  onAccessRevoked?: (roomName: string, reason?: string) => void;
}

const PALETTE = ['#fef08a', '#bbf7d0', '#fbcfe8', '#bfdbfe', '#fed7aa', '#ddd6fe'];
const USER_COLORS = ['#3b82f6', '#10b981', '#f59e0b', '#ec4899', '#8b5cf6', '#06b6d4'];

export class CRDTStore {
  public ydoc: Y.Doc;
  public elements: Y.Map<Y.Map<unknown>>;
  public activityArray: Y.Array<unknown>;
  public votingMap: Y.Map<unknown>;
  public framesArray: Y.Array<unknown>;

  public undoManager: Y.UndoManager;
  public wsProvider: WebsocketProvider | null = null;
  public webrtcProvider: WebrtcProvider | null = null;
  public idbPersistence: IndexeddbPersistence | null = null;
  public localOrigin: string;
  public userName: string;
  public userColor: string;
  public roomName: string;
  public connectionStatus: ConnectionStatus = 'connecting';
  public isSynced: boolean = false;
  public isWebrtcActive: boolean = false;
  public chaosMode: ChaosMode = 'none';

  // Flashed elements (Tier A1: remote merge highlight)
  private flashedElements = new Map<string, number>();

  // Conflict Tracking (P1: Promoted to active surfaced badge)
  private activeConflicts = new Map<string, ConflictRecord>();
  private localScalarMutations = new Map<string, { val: unknown; at: number }>();
  private isPerformingUndoRedo: boolean = false;

  // Tier A3: Version Snapshots History
  private snapshots: SnapshotMeta[] = [];

  // Sync Debugger State
  private pendingChanges: number = 0;
  private lastSyncAt: number | null = null;
  private mergeLog: MergeEntry[] = [];
  private noopUpdatesIgnored: number = 0;

  // Sync promise
  private syncedPromise: Promise<boolean>;
  private resolveSynced!: (value: boolean) => void;

  // Incremental projection & coalesced frame notifications (60 FPS under 1000 concurrent peers)
  private cachedElements = new Map<string, CanvasElement>();
  private dirtyElementIds = new Set<string>();
  private removedElementIds = new Set<string>();
  private fullRebuildNeeded = true;
  private pendingNotifyChangedIds = new Set<string>();
  private pendingNotifyRemovedIds = new Set<string>();
  private pendingNotifyFullRebuild = false;
  private notifyRafScheduled = false;
  private awarenessRafScheduled = false;
  private peersMap = new Map<number, UserPresence>();
  private lastCursorSentAt = 0;
  private lastCursorPayload: { x: number; y: number; selKey: string } | null = null;
  private pendingCursorTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingCursorArgs: { x: number; y: number; sel?: string[] } | null = null;
  private lastActivityNotifyAt = 0;
  private activityNotifyTimer: ReturnType<typeof setTimeout> | null = null;

  // Listeners
  private statusListeners = new Set<(status: ConnectionStatus) => void>();
  private elementListeners = new Set<(elements: Map<string, CanvasElement>, changedIds?: Set<string>, removedIds?: Set<string>) => void>();
  private awarenessListeners = new Set<(peers: Map<number, UserPresence>) => void>();
  private syncDebugListeners = new Set<(state: SyncDebugState) => void>();
  private activityListeners = new Set<(activities: ActivityItem[]) => void>();
  private votingListeners = new Set<(session: VotingSession | null) => void>();
  private roomDeletedListeners = new Set<(roomName: string) => void>();
  private accessRevokedListeners = new Set<(roomName: string, reason?: string) => void>();
  private roomDeletedHandled = false;
  private accessRevokedHandled = false;
  private destroyed = false;
  private consecutiveHandshakeFailures = 0;
  private isDiagnosingWs = false;
  private webrtcEnabling = false;
  private chaosTimer: any = null;

  constructor(options: CRDTStoreOptions = {}) {
    const rawRoom = options.roomName || 'default';
    this.roomName = rawRoom.startsWith('board-v1-') ? rawRoom : `board-v1-${rawRoom}`;
    if (options.onRoomDeleted) {
      this.roomDeletedListeners.add(options.onRoomDeleted);
    }
    if (options.onAccessRevoked) {
      this.accessRevokedListeners.add(options.onAccessRevoked);
    }
    this.localOrigin = 'client_' + nanoid(8);
    this.userName = options.userName || `User-${this.localOrigin.substring(7, 11)}`;
    this.userColor = options.userColor || USER_COLORS[Math.floor(Math.random() * USER_COLORS.length)];

    this.syncedPromise = new Promise((resolve) => {
      this.resolveSynced = resolve;
    });

    // 1. Initialize Single Y.Doc with gc enabled to bound memory under 1,000+ active collaborators
    this.ydoc = new Y.Doc({ gc: true });
    this.elements = this.ydoc.getMap<Y.Map<unknown>>('elements');
    this.activityArray = this.ydoc.getArray<unknown>('activities');
    this.votingMap = this.ydoc.getMap<unknown>('voting');
    this.framesArray = this.ydoc.getArray<unknown>('frames');

    // 2. Tracked-Origin UndoManager (P1: User-Isolated Undo)
    this.undoManager = new Y.UndoManager(this.elements, {
      trackedOrigins: new Set([this.localOrigin, ORIGINS.RESTORE])
    });

    let idbReady = false;
    let settledInitialSync = false;
    const settleSynced = (val: boolean) => {
      if (settledInitialSync) return;
      settledInitialSync = true;
      this.resolveSynced(val);
    };

    // 3. Local Offline Persistence via IndexedDB (P0: Offline-first)
    if (options.enableIndexedDB !== false) {
      try {
        this.idbPersistence = new IndexeddbPersistence(this.roomName, this.ydoc);
        this.idbPersistence.on('synced', () => {
          idbReady = true;
          this.isSynced = true;
          this.fullRebuildNeeded = true;
          this.scheduleElementsNotification();
          this.notifySyncDebug();
          if (this.elements.size > 0 || !this.wsProvider || this.wsProvider.synced) {
            settleSynced(true);
          } else {
            // Fresh empty local DB while WS is connecting: wait briefly for initial room sync so peers don't duplicate starter elements
            setTimeout(() => settleSynced(true), 1200);
          }
        });
      } catch (err) {
        console.warn('IndexedDB persistence init failed:', err);
        idbReady = true;
        settleSynced(false);
      }
    } else {
      idbReady = true;
      settleSynced(true);
    }

    // 4. Primary Transport: WebSocket Relay (port 3000)
    const isViteDev = typeof import.meta !== 'undefined' && Boolean((import.meta as any).env?.DEV);
    const wsUrl =
      options.serverUrl ||
      `${window.location.protocol === 'https:' ? 'wss://' : 'ws://'}${window.location.host}${isViteDev ? '/ws' : ''}`;
    try {
      this.wsProvider = new WebsocketProvider(wsUrl, this.roomName, this.ydoc, {
        connect: false,
        maxBackoffTime: 15000
      });

      this.wsProvider.on('sync', (isSynced: boolean) => {
        if (isSynced && idbReady) {
          this.fullRebuildNeeded = true;
          this.scheduleElementsNotification();
          settleSynced(true);
        }
      });

      this.wsProvider.on('connection-close', (event: CloseEvent | null) => {
        if (!event) return;
        if (event.code === 4410) {
          this.stopWsReconnects();
          if (!this.roomDeletedHandled) {
            this.roomDeletedHandled = true;
            void this.handleRemoteRoomDeleted();
          }
          return;
        }
        if (event.code === 4403 || event.code === 4401) {
          this.stopWsReconnects();
          if (!this.accessRevokedHandled) {
            this.accessRevokedHandled = true;
            this.handleRemoteAccessRevoked(event.reason || 'Access revoked or expired');
          }
          return;
        }
        if (!this.wsProvider?.wsconnected && (event.code === 1006 || !event.wasClean)) {
          this.consecutiveHandshakeFailures++;
          void this.diagnoseWsHandshakeFailure();
        }
      });

      this.wsProvider.on('status', (event: { status: 'connecting' | 'connected' | 'disconnected' }) => {
        if (event.status === 'connected') {
          this.consecutiveHandshakeFailures = 0;
          this.connectionStatus = 'connected';
          this.lastSyncAt = Date.now();
          this.pendingChanges = 0;
        } else if (event.status === 'connecting') {
          this.connectionStatus = 'reconnecting';
        } else {
          this.connectionStatus = 'offline';
        }
        this.notifyStatusChanged();
        this.notifySyncDebug();
      });

      // 5. Awareness: Incremental presence & cursor tracking (scales to 1,000+ concurrent peers)
      this.wsProvider.awareness.setLocalStateField('user', {
        name: this.userName,
        color: this.userColor,
        cursor: null,
        selectedIds: []
      });

      this.wsProvider.awareness.on(
        'change',
        ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }) => {
          const states = this.wsProvider?.awareness.getStates();
          if (!states) return;

          for (const clientId of removed) {
            this.peersMap.delete(clientId);
          }

          const changed = added.length + updated.length;
          if (changed > 0) {
            for (const clientId of added) {
              if (clientId === this.ydoc.clientID) continue;
              const st = states.get(clientId);
              if (st?.user && (st.user as any).name !== this.userName) {
                this.peersMap.set(clientId, st.user as UserPresence);
              }
            }
            for (const clientId of updated) {
              if (clientId === this.ydoc.clientID) continue;
              const st = states.get(clientId);
              if (st?.user && (st.user as any).name !== this.userName) {
                this.peersMap.set(clientId, st.user as UserPresence);
              } else {
                this.peersMap.delete(clientId);
              }
            }
          }

          this.scheduleAwarenessNotification();
        }
      );

      if (options.autoConnect !== false) {
        void this.bootstrapAndConnectWs(options.skipAuthBootstrap === true);
      } else {
        this.connectionStatus = 'offline';
      }
    } catch (err) {
      console.warn('WebSocket provider initial connection failed:', err);
      this.connectionStatus = 'offline';
      this.notifyStatusChanged();
    }

    // 6. Secondary Transport: WebRTC P2P (P1 Toggle)
    if (options.enableWebrtc) {
      this.toggleWebrtc(true);
    }

    // 7. Deep Observer for Elements Map & Scalar Conflict Detection (O(changed) incremental updates)
    this.elements.observeDeep((events, tr) => {
      const isUndoRedo = tr.origin === this.undoManager || this.isPerformingUndoRedo;
      const isLocal = tr.origin === this.localOrigin || tr.origin === ORIGINS.RESTORE || isUndoRedo;
      const isRemote = !isLocal;

      if (isRemote) {
        this.lastSyncAt = Date.now();
      } else if (this.connectionStatus === 'offline' && !isUndoRedo) {
        this.pendingChanges++;
      }

      for (const event of events) {
        const target = event.target;

        if (target === this.elements) {
          // Top-level elements Y.Map add / update / delete
          event.changes.keys.forEach((change, key) => {
            if (change.action === 'delete') {
              this.removedElementIds.add(key);
              this.dirtyElementIds.delete(key);
            } else {
              this.dirtyElementIds.add(key);
              this.removedElementIds.delete(key);
            }
          });
          continue;
        }

        // Resolve parent element map & ID safely for both Y.Map and nested Y.Text events
        let elementMap: Y.Map<unknown> | null = null;
        if (target instanceof Y.Map) {
          elementMap = target;
        } else if (target instanceof Y.Text && target.parent instanceof Y.Map) {
          elementMap = target.parent;
        }

        const elId = elementMap ? (elementMap.get('id') as string | undefined) : undefined;
        if (!elId || !elementMap) continue;

        this.dirtyElementIds.add(elId);
        this.removedElementIds.delete(elId);

        if (isUndoRedo || tr.origin === ORIGINS.RESTORE) {
          this.activeConflicts.delete(elId);
          for (const key of ['x', 'y', 'width', 'height', 'color', 'rotation', 'opacity']) {
            if (elementMap.has(key)) {
              this.localScalarMutations.set(`${elId}:${key}`, { val: elementMap.get(key), at: Date.now() });
            }
          }
        } else if (isRemote) {
          this.flashedElements.set(elId, Date.now() + 850);

          if (target instanceof Y.Map) {
            event.changes.keys.forEach((_change, key) => {
              this.mergeLog.unshift({
                id: nanoid(6),
                timestamp: Date.now(),
                elementId: elId,
                field: key,
                remoteOrigin: String(tr.origin || 'remote_peer')
              });
              if (this.mergeLog.length > 50) this.mergeLog.pop();

              if (key === 'x' || key === 'y' || key === 'width' || key === 'height' || key === 'color') {
                const mutationKey = `${elId}:${key}`;
                const localMutation = this.localScalarMutations.get(mutationKey);
                const winningVal = elementMap!.get(key);
                if (localMutation && localMutation.val !== winningVal) {
                  this.activeConflicts.set(elId, {
                    elementId: elId,
                    field: key,
                    winning: winningVal,
                    losing: localMutation.val,
                    at: Date.now()
                  });
                }
              }
            });
          } else if (target instanceof Y.Text) {
            this.mergeLog.unshift({
              id: nanoid(6),
              timestamp: Date.now(),
              elementId: elId,
              field: 'text',
              remoteOrigin: String(tr.origin || 'remote_peer')
            });
            if (this.mergeLog.length > 50) this.mergeLog.pop();
          }
        }
      }

      this.scheduleElementsNotification();
      this.notifySyncDebug();
    });

    // 8. Observers for Activity Log & Voting Sessions
    this.activityArray.observe(() => {
      this.scheduleActivityNotification();
    });

    this.votingMap.observe(() => {
      this.notifyVotingChanged();
    });
  }

  public whenSynced(): Promise<boolean> {
    return this.syncedPromise;
  }

  public transact(fn: () => void, origin?: string): void {
    this.ydoc.transact(fn, origin || this.localOrigin);
  }

  // --- Transport Controls (WebSocket & WebRTC) ---
  private stopWsReconnects(): void {
    if (!this.wsProvider) return;
    this.wsProvider.shouldConnect = false;
    try {
      this.wsProvider.disconnect();
    } catch {}
  }

  private async bootstrapAndConnectWs(skipAuthBootstrap: boolean): Promise<void> {
    if (this.destroyed || !this.wsProvider || this.roomDeletedHandled || this.accessRevokedHandled) {
      return;
    }

    if (!skipAuthBootstrap && typeof window !== 'undefined' && typeof fetch === 'function') {
      const auth = await ensureAuthSession();
      if (this.destroyed || !this.wsProvider || this.roomDeletedHandled || this.accessRevokedHandled) {
        return;
      }
      if (!auth.authenticated) {
        this.stopWsReconnects();
        if ((auth.status === 401 || auth.status === 403) && !this.accessRevokedHandled) {
          this.accessRevokedHandled = true;
          this.handleRemoteAccessRevoked(auth.error || 'Authentication required');
          return;
        }
        this.connectionStatus = 'offline';
        this.notifyStatusChanged();
        this.notifySyncDebug();
        return;
      }
    }

    if (!this.destroyed && this.wsProvider && !this.roomDeletedHandled && !this.accessRevokedHandled) {
      this.consecutiveHandshakeFailures = 0;
      this.wsProvider.connect();
    }
  }

  private async diagnoseWsHandshakeFailure(): Promise<void> {
    if (
      this.destroyed ||
      this.isDiagnosingWs ||
      this.roomDeletedHandled ||
      this.accessRevokedHandled ||
      !this.wsProvider ||
      !this.wsProvider.shouldConnect
    ) {
      return;
    }

    if (typeof fetch !== 'function') {
      if (this.consecutiveHandshakeFailures >= 4) {
        this.stopWsReconnects();
        this.connectionStatus = 'offline';
        this.notifyStatusChanged();
        this.notifySyncDebug();
      }
      return;
    }

    this.isDiagnosingWs = true;
    try {
      let res = await fetch(`/api/rooms/${encodeURIComponent(this.roomName)}`, {
        method: 'GET',
        credentials: 'same-origin'
      });

      if (res.status === 401) {
        const auth = await ensureAuthSession();
        if (this.destroyed || this.roomDeletedHandled || this.accessRevokedHandled) return;
        if (!auth.authenticated) {
          if (auth.status === 401 || auth.status === 403) {
            this.stopWsReconnects();
            this.accessRevokedHandled = true;
            this.handleRemoteAccessRevoked(auth.error || 'Session expired or unauthorized');
            return;
          }
        } else {
          res = await fetch(`/api/rooms/${encodeURIComponent(this.roomName)}`, {
            method: 'GET',
            credentials: 'same-origin'
          });
        }
      }

      if (this.destroyed || this.roomDeletedHandled || this.accessRevokedHandled) return;

      if (res.status === 401 || res.status === 403) {
        this.stopWsReconnects();
        this.accessRevokedHandled = true;
        this.handleRemoteAccessRevoked('Room access expired or revoked');
        return;
      }

      if (res.status === 410) {
        this.stopWsReconnects();
        this.roomDeletedHandled = true;
        void this.handleRemoteRoomDeleted();
        return;
      }

      if (res.status === 404) {
        this.stopWsReconnects();
        this.connectionStatus = 'offline';
        this.notifyStatusChanged();
        this.notifySyncDebug();
        return;
      }

      if (res.status >= 500 && this.consecutiveHandshakeFailures >= 4) {
        this.stopWsReconnects();
        this.connectionStatus = 'offline';
        this.notifyStatusChanged();
        this.notifySyncDebug();
      }
    } catch {
      if (this.consecutiveHandshakeFailures >= 4 && !this.destroyed) {
        this.stopWsReconnects();
        this.connectionStatus = 'offline';
        this.notifyStatusChanged();
        this.notifySyncDebug();
      }
    } finally {
      this.isDiagnosingWs = false;
    }
  }

  public toggleConnection(): boolean {
    if (!this.wsProvider) return false;
    if (this.wsProvider.shouldConnect) {
      this.wsProvider.disconnect();
      this.connectionStatus = 'offline';
      this.notifyStatusChanged();
      this.notifySyncDebug();
      return false;
    }
    this.consecutiveHandshakeFailures = 0;
    this.accessRevokedHandled = false;
    this.connectionStatus = 'connecting';
    this.notifyStatusChanged();
    this.notifySyncDebug();
    void this.bootstrapAndConnectWs(false);
    return true;
  }

  public toggleWebrtc(enabled?: boolean): boolean {
    const targetState = enabled !== undefined ? enabled : !this.isWebrtcActive;
    if (targetState && !this.webrtcProvider) {
      if (!this.webrtcEnabling) {
        void this.enableAuthenticatedWebrtc();
      }
    } else if (!targetState) {
      this.webrtcEnabling = false;
      if (this.webrtcProvider) {
        this.webrtcProvider.destroy();
        this.webrtcProvider = null;
      }
      this.isWebrtcActive = false;
    }
    this.notifySyncDebug();
    return this.isWebrtcActive;
  }

  private async enableAuthenticatedWebrtc(): Promise<void> {
    if (this.destroyed || this.webrtcProvider || this.webrtcEnabling) return;
    if (typeof window === 'undefined' || typeof fetch !== 'function') {
      return;
    }
    this.webrtcEnabling = true;
    try {
      const res = await fetch(`/api/rooms/${encodeURIComponent(this.roomName)}/webrtc-config`, {
        method: 'GET',
        credentials: 'same-origin'
      });
      if (!res.ok || this.destroyed || !this.webrtcEnabling) {
        this.isWebrtcActive = false;
        this.notifySyncDebug();
        return;
      }
      const cfg = (await res.json()) as {
        roomId?: string;
        webrtcSecret?: string;
        signalingPath?: string;
      };
      if (
        !cfg ||
        typeof cfg.webrtcSecret !== 'string' ||
        cfg.webrtcSecret.length < 32 ||
        typeof cfg.signalingPath !== 'string' ||
        !cfg.signalingPath.startsWith('/webrtc-signal/')
      ) {
        this.isWebrtcActive = false;
        this.notifySyncDebug();
        return;
      }

      const isViteDev = typeof import.meta !== 'undefined' && Boolean((import.meta as any).env?.DEV);
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const prefix = isViteDev ? '/ws' : '';
      const signalingUrl = `${proto}//${window.location.host}${prefix}${cfg.signalingPath}?secret=${encodeURIComponent(cfg.webrtcSecret)}`;

      this.webrtcProvider = new WebrtcProvider(cfg.roomId || this.roomName, this.ydoc, {
        signaling: [signalingUrl],
        password: cfg.webrtcSecret
      });
      this.isWebrtcActive = true;
    } catch (err) {
      console.warn('Authenticated WebRTC initialization failed:', err);
      this.isWebrtcActive = false;
    } finally {
      this.webrtcEnabling = false;
      this.notifySyncDebug();
    }
  }

  public setChaosMode(mode: ChaosMode): void {
    this.chaosMode = mode;
    if (this.chaosTimer) {
      clearInterval(this.chaosTimer);
      this.chaosTimer = null;
    }

    if (mode === 'offline') {
      if (this.wsProvider?.shouldConnect) {
        this.wsProvider.disconnect();
        this.connectionStatus = 'offline';
      }
    } else if (mode === 'flaky') {
      this.chaosTimer = setInterval(() => {
        if (this.wsProvider) {
          if (this.wsProvider.shouldConnect) {
            this.wsProvider.disconnect();
            this.connectionStatus = 'offline';
          } else {
            this.wsProvider.connect();
            this.connectionStatus = 'connecting';
          }
          this.notifyStatusChanged();
        }
      }, 6000);
    } else {
      if (this.wsProvider && !this.wsProvider.shouldConnect) {
        this.consecutiveHandshakeFailures = 0;
        this.wsProvider.connect();
        this.connectionStatus = 'connecting';
      }
    }
    this.notifyStatusChanged();
    this.notifySyncDebug();
  }

  public updateCursor(worldX: number, worldY: number, selectedIds?: string[]): void {
    if (!this.wsProvider) return;
    const rx = Math.round(worldX);
    const ry = Math.round(worldY);
    const selKey = selectedIds && selectedIds.length > 0 ? selectedIds.join(',') : '';

    if (
      this.lastCursorPayload &&
      this.lastCursorPayload.x === rx &&
      this.lastCursorPayload.y === ry &&
      this.lastCursorPayload.selKey === selKey
    ) {
      return;
    }

    const now = performance.now ? performance.now() : Date.now();
    const elapsed = now - this.lastCursorSentAt;

    const sendNow = (x: number, y: number, sel?: string[], key?: string) => {
      this.lastCursorSentAt = performance.now ? performance.now() : Date.now();
      this.lastCursorPayload = { x, y, selKey: key ?? (sel ? sel.join(',') : '') };
      this.wsProvider?.awareness.setLocalStateField('user', {
        name: this.userName,
        color: this.userColor,
        cursor: { x, y },
        selectedIds: sel || []
      });
    };

    if (elapsed >= 50) {
      if (this.pendingCursorTimer) {
        clearTimeout(this.pendingCursorTimer);
        this.pendingCursorTimer = null;
      }
      sendNow(rx, ry, selectedIds, selKey);
    } else {
      this.pendingCursorArgs = { x: rx, y: ry, sel: selectedIds };
      if (!this.pendingCursorTimer) {
        this.pendingCursorTimer = setTimeout(() => {
          this.pendingCursorTimer = null;
          if (this.pendingCursorArgs) {
            const args = this.pendingCursorArgs;
            this.pendingCursorArgs = null;
            sendNow(args.x, args.y, args.sel);
          }
        }, 50 - elapsed);
      }
    }
  }

  private validateImageUrl(url: unknown, elementType?: string): void {
    if (typeof url !== 'string') return;
    const trimmed = url.trim();
    if (!trimmed) return;
    if (/^data:/i.test(trimmed) || /;base64,/i.test(trimmed)) {
      throw new Error(
        `[CRDTStore] Inline data/base64 image URLs are not allowed${elementType ? ` for "${elementType}"` : ''}. Upload via /api/upload instead.`
      );
    }
    if (!sanitizeImageUrl(trimmed)) {
      throw new Error(
        `[CRDTStore] Disallowed or invalid image URL scheme${elementType ? ` for "${elementType}"` : ''}.`
      );
    }
  }

  // --- Element CRUD with Y.Text & Locked Soft-Tombstone Policy ---
  public createElement(
    type: ElementType,
    x: number,
    y: number,
    initialText: string = '',
    color?: string,
    width: number = 220,
    height: number = 140,
    fromId?: string,
    toId?: string,
    extraProps: Partial<CanvasElement> = {}
  ): string {
    const rawImageUrl = extraProps.imageUrl ?? (extraProps as { src?: unknown }).src;
    if (rawImageUrl !== undefined) {
      this.validateImageUrl(rawImageUrl, type);
    }
    const id = 'el_' + Date.now() + '_' + nanoid(6);
    const chosenColor = color || PALETTE[Math.floor(Math.random() * PALETTE.length)];
    const zIndex = this.elements.size + 1;

    this.ydoc.transact(() => {
      const nested = new Y.Map<unknown>();
      nested.set('id', id);
      nested.set('type', type);
      nested.set('x', Math.round(x));
      nested.set('y', Math.round(y));
      nested.set('width', width);
      nested.set('height', height);
      nested.set('color', chosenColor);

      // Store content as Y.Text for character-by-character offline merging!
      const ytext = new Y.Text();
      if (initialText) {
        ytext.insert(0, initialText);
      }
      nested.set('text', ytext);

      nested.set('zIndex', zIndex);
      nested.set('deleted', false);
      if (fromId) nested.set('fromId', fromId);
      if (toId) nested.set('toId', toId);

      // Apply extra properties
      if (extraProps.connectorType) nested.set('connectorType', extraProps.connectorType);
      if (extraProps.connectorStyle) nested.set('connectorStyle', extraProps.connectorStyle);
      if (extraProps.connectorLabel) nested.set('connectorLabel', extraProps.connectorLabel);
      if (extraProps.arrowStart !== undefined) nested.set('arrowStart', extraProps.arrowStart);
      if (extraProps.arrowEnd !== undefined) nested.set('arrowEnd', extraProps.arrowEnd);
      if (extraProps.rotation) nested.set('rotation', extraProps.rotation);
      if (extraProps.opacity !== undefined) nested.set('opacity', extraProps.opacity);
      if (extraProps.locked) nested.set('locked', extraProps.locked);
      if (extraProps.groupId) nested.set('groupId', extraProps.groupId);
      if (extraProps.borderStyle) nested.set('borderStyle', extraProps.borderStyle);
      if (extraProps.borderWidth) nested.set('borderWidth', extraProps.borderWidth);
      if (extraProps.borderColor) nested.set('borderColor', extraProps.borderColor);
      if (extraProps.fontSize) nested.set('fontSize', extraProps.fontSize);
      if (extraProps.fontFamily) nested.set('fontFamily', extraProps.fontFamily);
      if (extraProps.textAlign) nested.set('textAlign', extraProps.textAlign);
      if (extraProps.imageUrl) nested.set('imageUrl', extraProps.imageUrl);
      if (extraProps.imageCaption) nested.set('imageCaption', extraProps.imageCaption);
      if (extraProps.task) nested.set('task', JSON.stringify(extraProps.task));
      if (extraProps.workflowNode) nested.set('workflowNode', JSON.stringify(extraProps.workflowNode));

      this.elements.set(id, nested);
    }, this.localOrigin);

    this.logActivity('create', id, type, `Created ${type} "${initialText.slice(0, 30)}"`);
    return id;
  }

  public updateElement(id: string, updates: Partial<CanvasElement>): void {
    const nested = this.elements.get(id);
    if (!nested) return;

    const rawImageUrl = updates.imageUrl ?? (updates as { src?: unknown }).src;
    if (rawImageUrl !== undefined) {
      this.validateImageUrl(rawImageUrl, String(nested.get('type') || updates.type || 'image'));
    }

    this.ydoc.transact(() => {
      Object.entries(updates).forEach(([key, val]) => {
        if (key === 'text' && typeof val === 'string') {
          this.updateElementTextDiff(id, val);
        } else if (key === 'task' || key === 'workflowNode' || key === 'comments' || key === 'reactions') {
          nested.set(key, typeof val === 'object' ? JSON.stringify(val) : val);
        } else if (val !== undefined) {
          nested.set(key, val);
          if (['x', 'y', 'width', 'height', 'color', 'rotation', 'opacity'].includes(key)) {
            this.localScalarMutations.set(`${id}:${key}`, { val, at: Date.now() });
          }
        }
      });
    }, this.localOrigin);
  }

  public updateElementPosition(id: string, x: number, y: number): void {
    const nested = this.elements.get(id);
    if (!nested) return;

    const rx = Math.round(x);
    const ry = Math.round(y);
    this.localScalarMutations.set(`${id}:x`, { val: rx, at: Date.now() });
    this.localScalarMutations.set(`${id}:y`, { val: ry, at: Date.now() });

    this.ydoc.transact(() => {
      nested.set('x', rx);
      nested.set('y', ry);
    }, this.localOrigin);
  }

  public moveElements(ids: string[], dx: number, dy: number): void {
    if (ids.length === 0) return;
    this.ydoc.transact(() => {
      ids.forEach((id) => {
        const nested = this.elements.get(id);
        if (nested && !nested.get('locked') && !nested.get('deleted')) {
          const curX = Number(nested.get('x')) || 0;
          const curY = Number(nested.get('y')) || 0;
          const nx = Math.round(curX + dx);
          const ny = Math.round(curY + dy);
          nested.set('x', nx);
          nested.set('y', ny);
          this.localScalarMutations.set(`${id}:x`, { val: nx, at: Date.now() });
          this.localScalarMutations.set(`${id}:y`, { val: ny, at: Date.now() });
        }
      });
    }, this.localOrigin);
  }

  public updateElementsPositions(updates: Array<{ id: string; x: number; y: number }>): void {
    if (updates.length === 0) return;
    const now = Date.now();
    this.ydoc.transact(() => {
      for (const u of updates) {
        const nested = this.elements.get(u.id);
        if (nested && !nested.get('locked') && !nested.get('deleted')) {
          const rx = Math.round(u.x);
          const ry = Math.round(u.y);
          nested.set('x', rx);
          nested.set('y', ry);
          this.localScalarMutations.set(`${u.id}:x`, { val: rx, at: now });
          this.localScalarMutations.set(`${u.id}:y`, { val: ry, at: now });
        }
      }
    }, this.localOrigin);
  }

  // Character-by-character diff applied to Y.Text (never replaces whole text)
  public updateElementTextDiff(id: string, newText: string): void {
    const nested = this.elements.get(id);
    if (!nested) return;

    let ytext = nested.get('text');
    if (!(ytext instanceof Y.Text)) {
      const current = String(ytext || '');
      this.ydoc.transact(() => {
        const replacement = new Y.Text();
        replacement.insert(0, current);
        nested.set('text', replacement);
      }, this.localOrigin);
      ytext = nested.get('text');
    }

    const targetYText = ytext as Y.Text;
    const oldText = targetYText.toString();
    if (oldText === newText) return;

    let prefixLen = 0;
    while (
      prefixLen < oldText.length &&
      prefixLen < newText.length &&
      oldText[prefixLen] === newText[prefixLen]
    ) {
      prefixLen++;
    }

    let suffixLen = 0;
    while (
      suffixLen < (oldText.length - prefixLen) &&
      suffixLen < (newText.length - prefixLen) &&
      oldText[oldText.length - 1 - suffixLen] === newText[newText.length - 1 - suffixLen]
    ) {
      suffixLen++;
    }

    const deleteCount = oldText.length - prefixLen - suffixLen;
    const insertText = newText.slice(prefixLen, newText.length - suffixLen);

    this.ydoc.transact(() => {
      if (deleteCount > 0) {
        targetYText.delete(prefixLen, deleteCount);
      }
      if (insertText.length > 0) {
        targetYText.insert(prefixLen, insertText);
      }
    }, this.localOrigin);
  }

  public updateElementText(id: string, text: string): void {
    this.updateElementTextDiff(id, text);
  }

  public updateElementColor(id: string, color: string): void {
    const nested = this.elements.get(id);
    if (!nested) return;

    this.localScalarMutations.set(`${id}:color`, { val: color, at: Date.now() });

    this.ydoc.transact(() => {
      nested.set('color', color);
    }, this.localOrigin);
    this.logActivity('recolor', id, String(nested.get('type')), `Changed color to ${color}`);
  }

  // Locked Soft-Tombstone: set deleted = true (and mark dependent connectors deleted in SAME transaction)
  public deleteElement(id: string): void {
    this.deleteElements([id]);
  }

  public deleteElements(ids: string[]): void {
    if (ids.length === 0) return;
    const targetSet = new Set(ids);

    this.ydoc.transact(() => {
      targetSet.forEach((id) => {
        const target = this.elements.get(id);
        if (target) {
          target.set('deleted', true);
        }
      });

      this.elements.forEach((el) => {
        if (!el.get('deleted')) {
          const fromId = el.get('fromId') as string | undefined;
          const toId = el.get('toId') as string | undefined;
          if ((fromId && targetSet.has(fromId)) || (toId && targetSet.has(toId))) {
            el.set('deleted', true);
          }
        }
      });
    }, this.localOrigin);

    this.logActivity('delete', ids[0], 'element', `Deleted ${ids.length} element(s)`);
  }

  // Duplicate elements with offset
  public duplicateElements(ids: string[], offsetX = 30, offsetY = 30): string[] {
    const createdIds: string[] = [];
    const oldToNewMap = new Map<string, string>();

    this.ydoc.transact(() => {
      ids.forEach((id) => {
        const src = this.elements.get(id);
        if (!src || src.get('deleted')) return;

        const newId = 'el_' + Date.now() + '_' + nanoid(6);
        oldToNewMap.set(id, newId);
        createdIds.push(newId);

        const dup = new Y.Map<unknown>();
        dup.set('id', newId);
        dup.set('type', src.get('type'));
        dup.set('x', (Number(src.get('x')) || 0) + offsetX);
        dup.set('y', (Number(src.get('y')) || 0) + offsetY);
        dup.set('width', src.get('width'));
        dup.set('height', src.get('height'));
        dup.set('color', src.get('color'));

        const rawText = src.get('text');
        const textVal = rawText instanceof Y.Text ? rawText.toString() : String(rawText || '');
        const ytext = new Y.Text();
        ytext.insert(0, textVal);
        dup.set('text', ytext);

        dup.set('zIndex', this.elements.size + 1);
        dup.set('deleted', false);

        if (src.get('rotation')) dup.set('rotation', src.get('rotation'));
        if (src.get('opacity')) dup.set('opacity', src.get('opacity'));
        if (src.get('borderStyle')) dup.set('borderStyle', src.get('borderStyle'));
        if (src.get('borderColor')) dup.set('borderColor', src.get('borderColor'));
        const srcImageUrl = src.get('imageUrl');
        const safeDupUrl = sanitizeImageUrl(srcImageUrl);
        if (safeDupUrl) {
          dup.set('imageUrl', safeDupUrl);
        }

        this.elements.set(newId, dup);
      });

      // Duplicate connectors between copied nodes
      ids.forEach((id) => {
        const src = this.elements.get(id);
        if (src && src.get('type') === 'connector' && !src.get('deleted')) {
          const oldFrom = src.get('fromId') as string;
          const oldTo = src.get('toId') as string;
          const newFrom = oldToNewMap.get(oldFrom);
          const newTo = oldToNewMap.get(oldTo);
          if (newFrom && newTo) {
            const newConnId = 'el_' + Date.now() + '_' + nanoid(6);
            const connDup = new Y.Map<unknown>();
            connDup.set('id', newConnId);
            connDup.set('type', 'connector');
            connDup.set('fromId', newFrom);
            connDup.set('toId', newTo);
            connDup.set('color', src.get('color'));
            connDup.set('connectorType', src.get('connectorType') || 'straight');
            connDup.set('deleted', false);
            this.elements.set(newConnId, connDup);
            createdIds.push(newConnId);
          }
        }
      });
    }, this.localOrigin);

    return createdIds;
  }

  // Group / Ungroup
  public groupElements(ids: string[]): string {
    const groupId = 'group_' + nanoid(8);
    this.ydoc.transact(() => {
      ids.forEach((id) => {
        const el = this.elements.get(id);
        if (el && !el.get('deleted')) {
          el.set('groupId', groupId);
        }
      });
    }, this.localOrigin);
    this.logActivity('group', groupId, 'group', `Grouped ${ids.length} elements`);
    return groupId;
  }

  public ungroupElements(groupId: string): void {
    this.ydoc.transact(() => {
      this.elements.forEach((el) => {
        if (el.get('groupId') === groupId) {
          el.delete('groupId');
        }
      });
    }, this.localOrigin);
    this.logActivity('ungroup', groupId, 'group', `Ungrouped ${groupId}`);
  }

  // Layer ordering (Z-Index)
  public bringToFront(id: string): void {
    const target = this.elements.get(id);
    if (!target) return;
    let maxZ = 0;
    this.elements.forEach((el) => {
      if (!el.get('deleted')) {
        maxZ = Math.max(maxZ, Number(el.get('zIndex')) || 0);
      }
    });
    this.ydoc.transact(() => {
      target.set('zIndex', maxZ + 1);
    }, this.localOrigin);
  }

  public sendToBack(id: string): void {
    const target = this.elements.get(id);
    if (!target) return;
    let minZ = Infinity;
    this.elements.forEach((el) => {
      if (!el.get('deleted')) {
        minZ = Math.min(minZ, Number(el.get('zIndex')) || 0);
      }
    });
    this.ydoc.transact(() => {
      target.set('zIndex', Math.max(0, minZ - 1));
    }, this.localOrigin);
  }

  // Alignment Tools
  public alignElements(ids: string[], alignment: 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom'): void {
    const active = ids.map(id => this.elements.get(id)).filter(e => e && !e.get('deleted')) as Y.Map<unknown>[];
    if (active.length <= 1) return;

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    active.forEach(el => {
      const x = Number(el.get('x')) || 0;
      const y = Number(el.get('y')) || 0;
      const w = Number(el.get('width')) || 0;
      const h = Number(el.get('height')) || 0;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x + w);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y + h);
    });

    this.ydoc.transact(() => {
      active.forEach(el => {
        const w = Number(el.get('width')) || 0;
        const h = Number(el.get('height')) || 0;
        if (alignment === 'left') el.set('x', minX);
        else if (alignment === 'right') el.set('x', maxX - w);
        else if (alignment === 'center') el.set('x', Math.round((minX + maxX) / 2 - w / 2));
        else if (alignment === 'top') el.set('y', minY);
        else if (alignment === 'bottom') el.set('y', maxY - h);
        else if (alignment === 'middle') el.set('y', Math.round((minY + maxY) / 2 - h / 2));
      });
    }, this.localOrigin);
  }

  // Distribution Tools
  public distributeElements(ids: string[], direction: 'horizontal' | 'vertical'): void {
    const active = ids.map(id => this.elements.get(id)).filter(e => e && !e.get('deleted')) as Y.Map<unknown>[];
    if (active.length <= 2) return;

    if (direction === 'horizontal') {
      active.sort((a, b) => (Number(a.get('x')) || 0) - (Number(b.get('x')) || 0));
      const first = active[0];
      const last = active[active.length - 1];
      const startX = Number(first.get('x')) || 0;
      const endX = Number(last.get('x')) || 0;
      const step = (endX - startX) / (active.length - 1);

      this.ydoc.transact(() => {
        active.forEach((el, idx) => {
          el.set('x', Math.round(startX + idx * step));
        });
      }, this.localOrigin);
    } else {
      active.sort((a, b) => (Number(a.get('y')) || 0) - (Number(b.get('y')) || 0));
      const first = active[0];
      const last = active[active.length - 1];
      const startY = Number(first.get('y')) || 0;
      const endY = Number(last.get('y')) || 0;
      const step = (endY - startY) / (active.length - 1);

      this.ydoc.transact(() => {
        active.forEach((el, idx) => {
          el.set('y', Math.round(startY + idx * step));
        });
      }, this.localOrigin);
    }
  }

  // Comments System
  public addComment(elementId: string, text: string): void {
    const target = this.elements.get(elementId);
    if (!target) return;

    let comments: CommentItem[] = [];
    const raw = target.get('comments');
    if (raw) {
      try {
        comments = typeof raw === 'string' ? JSON.parse(raw) : (raw as CommentItem[]);
      } catch {
        comments = [];
      }
    }

    const newComment: CommentItem = {
      id: 'cmt_' + nanoid(6),
      elementId,
      authorName: this.userName,
      authorColor: this.userColor,
      text,
      timestamp: Date.now(),
      resolved: false,
      replies: []
    };

    comments.push(newComment);

    this.ydoc.transact(() => {
      target.set('comments', JSON.stringify(comments));
    }, this.localOrigin);

    this.logActivity('comment', elementId, 'comment', `Commented: "${text.slice(0, 30)}"`);
  }

  public replyComment(elementId: string, commentId: string, text: string): void {
    const target = this.elements.get(elementId);
    if (!target) return;

    let comments: CommentItem[] = [];
    const raw = target.get('comments');
    if (raw) {
      try {
        comments = typeof raw === 'string' ? JSON.parse(raw) : (raw as CommentItem[]);
      } catch {
        comments = [];
      }
    }

    const cmt = comments.find(c => c.id === commentId);
    if (cmt) {
      cmt.replies.push({
        id: 'rep_' + nanoid(6),
        authorName: this.userName,
        authorColor: this.userColor,
        text,
        timestamp: Date.now()
      });

      this.ydoc.transact(() => {
        target.set('comments', JSON.stringify(comments));
      }, this.localOrigin);
    }
  }

  public resolveComment(elementId: string, commentId: string, resolved: boolean): void {
    const target = this.elements.get(elementId);
    if (!target) return;

    let comments: CommentItem[] = [];
    const raw = target.get('comments');
    if (raw) {
      try {
        comments = typeof raw === 'string' ? JSON.parse(raw) : (raw as CommentItem[]);
      } catch {
        comments = [];
      }
    }

    const cmt = comments.find(c => c.id === commentId);
    if (cmt) {
      cmt.resolved = resolved;
      this.ydoc.transact(() => {
        target.set('comments', JSON.stringify(comments));
      }, this.localOrigin);
    }
  }

  // Emoji Reactions
  public toggleReaction(elementId: string, emoji: string): void {
    const target = this.elements.get(elementId);
    if (!target) return;

    let reactions: Record<string, string[]> = {};
    const raw = target.get('reactions');
    if (raw) {
      try {
        reactions = typeof raw === 'string' ? JSON.parse(raw) : (raw as Record<string, string[]>);
      } catch {
        reactions = {};
      }
    }

    if (!reactions[emoji]) reactions[emoji] = [];
    const idx = reactions[emoji].indexOf(this.userName);
    if (idx >= 0) {
      reactions[emoji].splice(idx, 1);
      if (reactions[emoji].length === 0) delete reactions[emoji];
    } else {
      reactions[emoji].push(this.userName);
    }

    this.ydoc.transact(() => {
      target.set('reactions', JSON.stringify(reactions));
    }, this.localOrigin);

    this.logActivity('reaction', elementId, 'reaction', `Reacted ${emoji}`);
  }

  // Task Assignment
  public setElementTask(elementId: string, task: TaskData): void {
    const target = this.elements.get(elementId);
    if (!target) return;

    this.ydoc.transact(() => {
      target.set('task', JSON.stringify(task));
    }, this.localOrigin);

    this.logActivity('task_assign', elementId, 'task', `Assigned task: ${task.title || 'Untitled'} (${task.priority})`);
  }

  // Real-Time Voting System
  public startVotingSession(title: string, maxVotesPerUser: number = 5, anonymous: boolean = false): void {
    this.ydoc.transact(() => {
      this.votingMap.set('id', 'vote_' + nanoid(6));
      this.votingMap.set('title', title);
      this.votingMap.set('active', true);
      this.votingMap.set('maxVotesPerUser', maxVotesPerUser);
      this.votingMap.set('anonymous', anonymous);
      this.votingMap.set('startedAt', Date.now());
      this.votingMap.set('endedAt', 0);
      this.votingMap.set('votes', JSON.stringify({}));
    }, this.localOrigin);

    this.logActivity('vote', '', 'voting', `Started voting session: "${title}"`);
  }

  public endVotingSession(): void {
    this.ydoc.transact(() => {
      this.votingMap.set('active', false);
      this.votingMap.set('endedAt', Date.now());
    }, this.localOrigin);

    this.logActivity('vote', '', 'voting', `Completed voting session`);
  }

  public castVote(elementId: string, delta: number = 1): boolean {
    const active = Boolean(this.votingMap.get('active'));
    if (!active) return false;

    const max = Number(this.votingMap.get('maxVotesPerUser')) || 5;
    let allVotes: Record<string, Record<string, number>> = {};
    const raw = this.votingMap.get('votes');
    if (raw) {
      try {
        allVotes = typeof raw === 'string' ? JSON.parse(raw) : (raw as any);
      } catch {
        allVotes = {};
      }
    }

    const userVotes = allVotes[this.localOrigin] || {};
    const currentTotal = Object.values(userVotes).reduce((a, b) => a + b, 0);

    if (delta > 0 && currentTotal >= max) return false;
    const curForEl = userVotes[elementId] || 0;
    const nextForEl = Math.max(0, curForEl + delta);

    if (nextForEl === 0) delete userVotes[elementId];
    else userVotes[elementId] = nextForEl;

    allVotes[this.localOrigin] = userVotes;

    this.ydoc.transact(() => {
      this.votingMap.set('votes', JSON.stringify(allVotes));

      // Also tally onto element.votes
      const target = this.elements.get(elementId);
      if (target) {
        let elVotes: Record<string, number> = {};
        const elRaw = target.get('votes');
        if (elRaw) {
          try {
            elVotes = typeof elRaw === 'string' ? JSON.parse(elRaw) : (elRaw as any);
          } catch {
            elVotes = {};
          }
        }
        if (nextForEl === 0) delete elVotes[this.userName];
        else elVotes[this.userName] = nextForEl;
        target.set('votes', JSON.stringify(elVotes));
      }
    }, this.localOrigin);

    return true;
  }

  public getVotingSession(): VotingSession | null {
    if (!this.votingMap.has('id')) return null;
    let votes = {};
    try {
      const raw = this.votingMap.get('votes');
      votes = typeof raw === 'string' ? JSON.parse(raw) : (raw || {});
    } catch {}

    return {
      id: String(this.votingMap.get('id')),
      title: String(this.votingMap.get('title') || 'Voting Session'),
      active: Boolean(this.votingMap.get('active')),
      maxVotesPerUser: Number(this.votingMap.get('maxVotesPerUser')) || 5,
      anonymous: Boolean(this.votingMap.get('anonymous')),
      startedAt: Number(this.votingMap.get('startedAt')) || Date.now(),
      endedAt: Number(this.votingMap.get('endedAt')) || undefined,
      votes
    };
  }

  // Collaborative Activity Timeline
  public logActivity(
    action: ActivityItem['action'],
    targetId: string = '',
    targetType: string = '',
    details: string = ''
  ): void {
    const item: ActivityItem = {
      id: 'act_' + nanoid(6),
      timestamp: Date.now(),
      userName: this.userName,
      userColor: this.userColor,
      action,
      targetId,
      targetType,
      details
    };

    this.ydoc.transact(() => {
      this.activityArray.push([JSON.stringify(item)]);
      // Cap at 200 items
      if (this.activityArray.length > 200) {
        this.activityArray.delete(0, 1);
      }
    }, this.localOrigin);
  }

  public getActivityLog(): ActivityItem[] {
    const list: ActivityItem[] = [];
    this.activityArray.forEach((raw) => {
      try {
        const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (parsed && parsed.id) list.push(parsed);
      } catch {}
    });
    return list.reverse(); // latest first
  }

  // Conflict Resolution: user clicks "Keep other value"
  public resolveConflict(elementId: string, keepOther: boolean): void {
    const conflict = this.activeConflicts.get(elementId);
    if (!conflict) return;

    if (keepOther) {
      const nested = this.elements.get(elementId);
      if (nested) {
        this.ydoc.transact(() => {
          nested.set(conflict.field, conflict.losing);
        }, ORIGINS.RESTORE);
      }
    }
    this.activeConflicts.delete(elementId);
    this.dirtyElementIds.add(elementId);
    this.notifyElementsChanged();
  }

  public getActiveConflicts(): Map<string, ConflictRecord> {
    return new Map(this.activeConflicts);
  }

  // Tier A3: Version Snapshots & Undoable Restore
  public createSnapshot(label?: string): SnapshotMeta {
    const snapId = 'snap_' + nanoid(6);
    const update = Y.encodeStateAsUpdate(this.ydoc);
    const meta: SnapshotMeta = {
      id: snapId,
      createdAt: Date.now(),
      label: label || `Snapshot #${this.snapshots.length + 1} (${new Date().toLocaleTimeString()})`,
      updateData: update
    };
    this.snapshots.push(meta);
    this.logActivity('snapshot_restore', snapId, 'snapshot', `Created snapshot "${meta.label}"`);
    return meta;
  }

  public getSnapshots(): SnapshotMeta[] {
    return [...this.snapshots];
  }

  public restoreSnapshot(snapId: string): boolean {
    const snap = this.snapshots.find((s) => s.id === snapId);
    if (!snap || !snap.updateData) return false;

    const tempDoc = new Y.Doc();
    Y.applyUpdate(tempDoc, snap.updateData);
    const snapElements = tempDoc.getMap<Y.Map<unknown>>('elements');

    this.ydoc.transact(() => {
      this.elements.forEach((el, id) => {
        if (!snapElements.has(id)) {
          el.set('deleted', true);
        }
      });

      snapElements.forEach((snapEl, id) => {
        let current = this.elements.get(id);
        if (!current) {
          current = new Y.Map<unknown>();
          this.elements.set(id, current);
        }
        current.set('id', snapEl.get('id'));
        current.set('type', snapEl.get('type') || 'sticky');
        current.set('x', snapEl.get('x') || 0);
        current.set('y', snapEl.get('y') || 0);
        current.set('width', snapEl.get('width') || 200);
        current.set('height', snapEl.get('height') || 140);
        current.set('color', snapEl.get('color') || '#fef08a');

        const rawText = snapEl.get('text');
        const textVal = rawText instanceof Y.Text ? rawText.toString() : String(rawText || '');
        const ytext = new Y.Text();
        ytext.insert(0, textVal);
        current.set('text', ytext);

        current.set('zIndex', snapEl.get('zIndex') || 1);
        current.set('deleted', Boolean(snapEl.get('deleted')));
        if (snapEl.get('fromId')) current.set('fromId', snapEl.get('fromId'));
        if (snapEl.get('toId')) current.set('toId', snapEl.get('toId'));
      });
    }, ORIGINS.RESTORE);

    tempDoc.destroy();
    this.logActivity('snapshot_restore', snapId, 'snapshot', `Restored snapshot "${snap.label}"`);
    return true;
  }

  // Tier A5: Markdown list export of notes
  public exportToMarkdown(): string {
    const list = Array.from(this.getAllElements().values())
      .filter((e) => !e.deleted)
      .sort((a, b) => a.y - b.y || a.x - b.x);

    let md = `# Collaborative Canvas Notes Export\n`;
    md += `*Room: ${this.roomName} | Exported: ${new Date().toLocaleString()}*\n\n`;

    const stickies = list.filter((e) => e.type === 'sticky' || e.type === 'text');
    const shapes = list.filter((e) => e.type === 'rectangle' || e.type === 'circle');
    const connectors = list.filter((e) => e.type === 'connector');

    md += `## Sticky Notes (${stickies.length})\n`;
    for (const note of stickies) {
      const taskMeta = note.task ? ` [Task: ${note.task.status} | Priority: ${note.task.priority}]` : '';
      md += `- **[${note.color}]** ${note.text.replace(/\n/g, ' ')}${taskMeta} *(at ${note.x}, ${note.y})*\n`;
    }

    if (shapes.length > 0) {
      md += `\n## Shapes & Workflow Nodes (${shapes.length})\n`;
      for (const shape of shapes) {
        md += `- **${shape.type.toUpperCase()}** [${shape.color}]: ${shape.text || '(empty)'} *(${shape.width}x${shape.height})*\n`;
      }
    }

    if (connectors.length > 0) {
      md += `\n## Connectors (${connectors.length})\n`;
      for (const conn of connectors) {
        md += `- Arrow from \`#${conn.fromId?.slice(0, 8)}\` ──► \`#${conn.toId?.slice(0, 8)}\`\n`;
      }
    }

    return md;
  }

  // 500-Object Benchmark Spawner inside a SINGLE transaction
  public spawnStressTest(count: number = 500, centerX: number = 0, centerY: number = 0): void {
    const types: ElementType[] = ['sticky', 'rectangle', 'circle'];
    const cols = Math.ceil(Math.sqrt(count));
    const spacingX = 260;
    const spacingY = 180;
    const startX = centerX - (cols * spacingX) / 2;
    const startY = centerY - (cols * spacingY) / 2;

    this.ydoc.transact(() => {
      let currentZ = this.elements.size + 1;
      for (let i = 0; i < count; i++) {
        const id = `stress_${Date.now()}_${i}`;
        const row = Math.floor(i / cols);
        const col = i % cols;
        const x = startX + col * spacingX;
        const y = startY + row * spacingY;
        const type = types[i % types.length];
        const color = PALETTE[i % PALETTE.length];

        const nested = new Y.Map<unknown>();
        nested.set('id', id);
        nested.set('type', type);
        nested.set('x', x);
        nested.set('y', y);
        nested.set('width', type === 'circle' ? 120 : 220);
        nested.set('height', type === 'circle' ? 120 : 140);
        nested.set('color', color);

        const ytext = new Y.Text();
        ytext.insert(0, `#${i + 1} (${type})`);
        nested.set('text', ytext);

        nested.set('zIndex', currentZ++);
        nested.set('deleted', false);

        this.elements.set(id, nested);
      }
    }, this.localOrigin);
  }

  public clearAll(): void {
    this.ydoc.transact(() => {
      this.elements.forEach((el) => {
        el.set('deleted', true);
      });
    }, this.localOrigin);
  }

  // --- Undo / Redo Discipline (Tracked Origin Only) ---
  public undo(): void {
    if (this.undoManager.canUndo()) {
      this.isPerformingUndoRedo = true;
      try {
        this.undoManager.undo();
      } finally {
        this.isPerformingUndoRedo = false;
      }
    }
  }

  public redo(): void {
    if (this.undoManager.canRedo()) {
      this.isPerformingUndoRedo = true;
      try {
        this.undoManager.redo();
      } finally {
        this.isPerformingUndoRedo = false;
      }
    }
  }

  public stopCapturing(): void {
    this.undoManager.stopCapturing();
  }

  // --- Getters & Subscriptions ---
  private projectElement(nested: Y.Map<unknown>, id: string, now: number): CanvasElement | null {
    const isDeleted = Boolean(nested.get('deleted'));
    if (isDeleted) return null;

    const rawText = nested.get('text');
    const textStr = rawText instanceof Y.Text ? rawText.toString() : String(rawText || '');
    const conflict = this.activeConflicts.get(id);
    const flashUntil = this.flashedElements.get(id);

    let task: TaskData | undefined;
    const rawTask = nested.get('task');
    if (rawTask) {
      try {
        task = typeof rawTask === 'string' ? JSON.parse(rawTask) : (rawTask as TaskData);
      } catch {}
    }

    let comments: CommentItem[] | undefined;
    const rawComments = nested.get('comments');
    if (rawComments) {
      try {
        comments = typeof rawComments === 'string' ? JSON.parse(rawComments) : (rawComments as CommentItem[]);
      } catch {}
    }

    let reactions: Record<string, string[]> | undefined;
    const rawReactions = nested.get('reactions');
    if (rawReactions) {
      try {
        reactions = typeof rawReactions === 'string' ? JSON.parse(rawReactions) : (rawReactions as Record<string, string[]>);
      } catch {}
    }

    let votes: Record<string, number> | undefined;
    const rawVotes = nested.get('votes');
    if (rawVotes) {
      try {
        votes = typeof rawVotes === 'string' ? JSON.parse(rawVotes) : (rawVotes as Record<string, number>);
      } catch {}
    }

    return {
      id,
      type: (nested.get('type') as ElementType) || 'sticky',
      x: Number(nested.get('x')) || 0,
      y: Number(nested.get('y')) || 0,
      width: Number(nested.get('width')) || 200,
      height: Number(nested.get('height')) || 140,
      color: String(nested.get('color') || '#fef08a'),
      text: textStr,
      zIndex: Number(nested.get('zIndex')) || 0,
      deleted: isDeleted,
      fromId: nested.get('fromId') ? String(nested.get('fromId')) : undefined,
      toId: nested.get('toId') ? String(nested.get('toId')) : undefined,
      connectorType: nested.get('connectorType') as any,
      connectorStyle: nested.get('connectorStyle') as any,
      connectorLabel: nested.get('connectorLabel') ? String(nested.get('connectorLabel')) : undefined,
      arrowStart: nested.has('arrowStart') ? Boolean(nested.get('arrowStart')) : undefined,
      arrowEnd: nested.has('arrowEnd') ? Boolean(nested.get('arrowEnd')) : undefined,
      rotation: nested.has('rotation') ? Number(nested.get('rotation')) : undefined,
      opacity: nested.has('opacity') ? Number(nested.get('opacity')) : undefined,
      locked: nested.has('locked') ? Boolean(nested.get('locked')) : undefined,
      hidden: nested.has('hidden') ? Boolean(nested.get('hidden')) : undefined,
      groupId: nested.get('groupId') ? String(nested.get('groupId')) : undefined,
      borderStyle: nested.get('borderStyle') as any,
      borderWidth: nested.has('borderWidth') ? Number(nested.get('borderWidth')) : undefined,
      borderColor: nested.get('borderColor') ? String(nested.get('borderColor')) : undefined,
      fontSize: nested.has('fontSize') ? Number(nested.get('fontSize')) : undefined,
      fontFamily: nested.get('fontFamily') ? String(nested.get('fontFamily')) : undefined,
      textAlign: nested.get('textAlign') as any,
      imageUrl: nested.get('imageUrl') ? String(nested.get('imageUrl')) : undefined,
      imageCaption: nested.get('imageCaption') ? String(nested.get('imageCaption')) : undefined,
      task,
      comments,
      reactions,
      votes,
      conflict,
      flashUntil: flashUntil && flashUntil > now ? flashUntil : undefined
    };
  }

  private syncDirtyElements(): void {
    const now = Date.now();
    if (this.fullRebuildNeeded) {
      this.cachedElements.clear();
      this.elements.forEach((nested, id) => {
        const projected = this.projectElement(nested, id, now);
        if (projected) this.cachedElements.set(id, projected);
      });
      this.dirtyElementIds.clear();
      this.removedElementIds.clear();
      this.fullRebuildNeeded = false;
      this.pendingNotifyFullRebuild = true;
      this.pendingNotifyChangedIds.clear();
      this.pendingNotifyRemovedIds.clear();
      return;
    }

    this.removedElementIds.forEach((id) => {
      if (this.cachedElements.delete(id)) {
        this.pendingNotifyRemovedIds.add(id);
        this.pendingNotifyChangedIds.delete(id);
      }
    });
    this.removedElementIds.clear();

    this.dirtyElementIds.forEach((id) => {
      const nested = this.elements.get(id);
      if (!nested) {
        if (this.cachedElements.delete(id)) {
          this.pendingNotifyRemovedIds.add(id);
          this.pendingNotifyChangedIds.delete(id);
        }
        return;
      }
      const projected = this.projectElement(nested, id, now);
      if (!projected) {
        if (this.cachedElements.delete(id)) {
          this.pendingNotifyRemovedIds.add(id);
          this.pendingNotifyChangedIds.delete(id);
        }
      } else {
        this.cachedElements.set(id, projected);
        this.pendingNotifyChangedIds.add(id);
        this.pendingNotifyRemovedIds.delete(id);
      }
    });
    this.dirtyElementIds.clear();
  }

  public getAllElements(): Map<string, CanvasElement> {
    this.syncDirtyElements();
    return this.cachedElements;
  }

  public getSyncDebugState(): SyncDebugState {
    return {
      pendingChanges: this.pendingChanges,
      lastSyncAt: this.lastSyncAt,
      mergeLog: [...this.mergeLog],
      noopUpdatesIgnored: this.noopUpdatesIgnored,
      webrtcActive: this.isWebrtcActive,
      indexedDbSynced: this.isSynced
    };
  }

  public onElementsChange(
    cb: (elements: Map<string, CanvasElement>, changedIds?: Set<string>, removedIds?: Set<string>) => void
  ): () => void {
    this.elementListeners.add(cb);
    cb(this.getAllElements());
    return () => this.elementListeners.delete(cb);
  }

  public onStatusChange(cb: (status: ConnectionStatus) => void): () => void {
    this.statusListeners.add(cb);
    cb(this.connectionStatus);
    return () => this.statusListeners.delete(cb);
  }

  public onAwarenessChange(cb: (peers: Map<number, UserPresence>) => void): () => void {
    this.awarenessListeners.add(cb);
    if (this.peersMap.size > 0) {
      cb(new Map(this.peersMap));
    }
    return () => this.awarenessListeners.delete(cb);
  }

  public onSyncDebugChange(cb: (state: SyncDebugState) => void): () => void {
    this.syncDebugListeners.add(cb);
    cb(this.getSyncDebugState());
    return () => this.syncDebugListeners.delete(cb);
  }

  public onActivityLogChange(cb: (activities: ActivityItem[]) => void): () => void {
    this.activityListeners.add(cb);
    cb(this.getActivityLog());
    return () => this.activityListeners.delete(cb);
  }

  public onVotingSessionChange(cb: (session: VotingSession | null) => void): () => void {
    this.votingListeners.add(cb);
    cb(this.getVotingSession());
    return () => this.votingListeners.delete(cb);
  }

  private scheduleElementsNotification(): void {
    if (this.notifyRafScheduled) return;
    this.notifyRafScheduled = true;
    const run = () => {
      this.notifyRafScheduled = false;
      this.notifyElementsChanged();
    };
    const canRaf =
      typeof requestAnimationFrame === 'function' &&
      (typeof document === 'undefined' || !document.hidden);
    if (canRaf) {
      requestAnimationFrame(run);
    } else if (typeof setTimeout === 'function') {
      setTimeout(run, 16);
    } else {
      queueMicrotask(run);
    }
  }

  private scheduleAwarenessNotification(): void {
    if (this.awarenessRafScheduled || this.awarenessListeners.size === 0) return;
    this.awarenessRafScheduled = true;
    const run = () => {
      this.awarenessRafScheduled = false;
      this.awarenessListeners.forEach((cb) => cb(this.peersMap));
    };
    const canRaf =
      typeof requestAnimationFrame === 'function' &&
      (typeof document === 'undefined' || !document.hidden);
    if (canRaf) {
      requestAnimationFrame(run);
    } else if (typeof setTimeout === 'function') {
      setTimeout(run, 16);
    } else {
      queueMicrotask(run);
    }
  }

  private scheduleActivityNotification(): void {
    if (this.activityListeners.size === 0) return;
    const now = Date.now();
    if (now - this.lastActivityNotifyAt >= 250) {
      this.lastActivityNotifyAt = now;
      this.notifyActivityChanged();
    } else if (!this.activityNotifyTimer) {
      this.activityNotifyTimer = setTimeout(() => {
        this.activityNotifyTimer = null;
        this.lastActivityNotifyAt = Date.now();
        this.notifyActivityChanged();
      }, 250);
    }
  }

  private notifyElementsChanged(): void {
    this.syncDirtyElements();
    if (
      !this.pendingNotifyFullRebuild &&
      this.pendingNotifyChangedIds.size === 0 &&
      this.pendingNotifyRemovedIds.size === 0
    ) {
      return;
    }
    const cIds = this.pendingNotifyFullRebuild ? undefined : new Set(this.pendingNotifyChangedIds);
    const rIds = this.pendingNotifyFullRebuild ? undefined : new Set(this.pendingNotifyRemovedIds);
    this.pendingNotifyFullRebuild = false;
    this.pendingNotifyChangedIds.clear();
    this.pendingNotifyRemovedIds.clear();
    this.elementListeners.forEach((cb) => cb(this.cachedElements, cIds, rIds));
  }

  private notifyStatusChanged(): void {
    this.statusListeners.forEach((cb) => cb(this.connectionStatus));
  }

  private notifySyncDebug(): void {
    if (this.syncDebugListeners.size === 0) return;
    const state = this.getSyncDebugState();
    this.syncDebugListeners.forEach((cb) => cb(state));
  }

  private notifyActivityChanged(): void {
    if (this.activityListeners.size === 0) return;
    const list = this.getActivityLog();
    this.activityListeners.forEach((cb) => cb(list));
  }

  private notifyVotingChanged(): void {
    if (this.votingListeners.size === 0) return;
    const session = this.getVotingSession();
    this.votingListeners.forEach((cb) => cb(session));
  }

  public onRoomDeleted(cb: (roomName: string) => void): () => void {
    this.roomDeletedListeners.add(cb);
    return () => this.roomDeletedListeners.delete(cb);
  }

  private async handleRemoteRoomDeleted(): Promise<void> {
    if (this.wsProvider) {
      this.wsProvider.shouldConnect = false;
      try {
        this.wsProvider.disconnect();
      } catch {}
    }
    this.connectionStatus = 'offline';
    this.notifyStatusChanged();
    this.notifySyncDebug();

    if (this.idbPersistence) {
      try {
        await this.idbPersistence.destroy();
      } catch {}
      this.idbPersistence = null;
    }

    if (typeof indexedDB !== 'undefined') {
      await new Promise<void>((resolve) => {
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          resolve();
        };
        try {
          const req = indexedDB.deleteDatabase(this.roomName);
          req.onsuccess = () => done();
          req.onerror = () => done();
          req.onblocked = () => done();
          setTimeout(done, 400);
        } catch {
          done();
        }
      });
    }

    this.roomDeletedListeners.forEach((cb) => cb(this.roomName));
  }

  public onAccessRevoked(cb: (roomName: string, reason?: string) => void): () => void {
    this.accessRevokedListeners.add(cb);
    return () => this.accessRevokedListeners.delete(cb);
  }

  private handleRemoteAccessRevoked(reason: string): void {
    if (this.wsProvider) {
      this.wsProvider.shouldConnect = false;
      try {
        this.wsProvider.disconnect();
      } catch {}
    }
    this.connectionStatus = 'offline';
    this.notifyStatusChanged();
    this.notifySyncDebug();
    this.accessRevokedListeners.forEach((cb) => cb(this.roomName, reason));
  }

  public destroy(): void {
    this.destroyed = true;
    if (this.chaosTimer) clearInterval(this.chaosTimer);
    if (this.pendingCursorTimer) clearTimeout(this.pendingCursorTimer);
    if (this.activityNotifyTimer) clearTimeout(this.activityNotifyTimer);
    this.wsProvider?.destroy();
    this.webrtcProvider?.destroy();
    this.idbPersistence?.destroy();
    this.ydoc.destroy();
  }
}
