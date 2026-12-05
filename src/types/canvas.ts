export type ElementType =
  | 'sticky'
  | 'rectangle'
  | 'circle'
  | 'text'
  | 'connector'
  | 'image'
  | 'group'
  | 'frame';

export type ConnectorType = 'straight' | 'elbow' | 'curved';
export type ConnectorStyle = 'solid' | 'dashed' | 'dotted';
export type ConnectionPoint = 'top' | 'right' | 'bottom' | 'left' | 'auto';

export interface ConflictRecord {
  elementId: string;
  field: string;
  winning: unknown;
  losing: unknown;
  at: number;
}

export type TaskPriority = 'low' | 'medium' | 'high' | 'urgent';
export type TaskStatus = 'backlog' | 'todo' | 'in_progress' | 'review' | 'completed';

export interface TaskData {
  assignee?: string;
  assigneeColor?: string;
  title?: string;
  description?: string;
  priority: TaskPriority;
  status: TaskStatus;
  dueDate?: string;
  completed: boolean;
  tags?: string[];
  dependencies?: string[];
}

export interface CommentReply {
  id: string;
  authorName: string;
  authorColor: string;
  text: string;
  timestamp: number;
}

export interface CommentItem {
  id: string;
  elementId: string;
  authorName: string;
  authorColor: string;
  text: string;
  timestamp: number;
  resolved: boolean;
  replies: CommentReply[];
}

export type WorkflowNodeType =
  | 'trigger'
  | 'condition'
  | 'http'
  | 'delay'
  | 'transform'
  | 'notification'
  | 'email'
  | 'database'
  | 'ai'
  | 'manual_approval'
  | 'branch'
  | 'merge'
  | 'loop'
  | 'webhook';

export interface WorkflowNodeConfig {
  nodeType: WorkflowNodeType;
  label?: string;
  url?: string;
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  headers?: Record<string, string>;
  bodyTemplate?: string;
  conditionExpression?: string;
  delayMs?: number;
  channel?: 'slack' | 'discord' | 'email' | 'webhook';
  targetRecipient?: string;
  aiPrompt?: string;
  approvalRequired?: boolean;
  retryPolicy?: {
    maxRetries: number;
    backoffMs: number;
    exponential: boolean;
  };
}

export interface CanvasElement {
  id: string;
  type: ElementType;
  x: number;
  y: number;
  width: number;
  height: number;
  color: string;
  text: string; // Projected string derived from nested Y.Text
  zIndex: number;
  deleted: boolean;

  // Connectors
  fromId?: string;
  toId?: string;
  connectorType?: ConnectorType;
  connectorStyle?: ConnectorStyle;
  connectorLabel?: string;
  arrowStart?: boolean;
  arrowEnd?: boolean;
  connectionPointFrom?: ConnectionPoint;
  connectionPointTo?: ConnectionPoint;

  // Advanced Object Properties
  rotation?: number; // In degrees
  opacity?: number; // 0 to 1
  locked?: boolean;
  hidden?: boolean;
  groupId?: string; // If element belongs to a group
  borderStyle?: 'solid' | 'dashed' | 'none';
  borderWidth?: number;
  borderColor?: string;
  fontSize?: number;
  fontFamily?: string;
  textAlign?: 'left' | 'center' | 'right';

  // Media
  imageUrl?: string;
  imageCaption?: string;

  // Task & Project Management
  task?: TaskData;

  // Collaborative Interactions
  comments?: CommentItem[];
  reactions?: Record<string, string[]>; // emoji -> array of userNames
  votes?: Record<string, number>; // userId -> count

  // Workflow Automation
  workflowNode?: WorkflowNodeConfig;

  // Conflict & Visual Flash
  conflict?: ConflictRecord;
  flashUntil?: number; // Visual flash indicator for remote merges
}

export type ConnectionStatus = 'connecting' | 'connected' | 'reconnecting' | 'offline';

export interface DeadLetterItem {
  id: string;
  runId: string;
  nodeId: string;
  nodeName: string;
  error: string;
  payload: Record<string, unknown>;
  timestamp: number;
  replayed: boolean;
  retryCount?: number;
  lastRetryAt?: number;
  idempotencyKey?: string;
  replayResult?: 'success' | 'failed';
}

export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export type ChaosMode = 'none' | 'offline' | 'latency' | 'flaky';

export interface MergeEntry {
  id: string;
  timestamp: number;
  elementId: string;
  field: string;
  remoteOrigin: string;
}

export interface SyncDebugState {
  pendingChanges: number;
  lastSyncAt: number | null;
  mergeLog: MergeEntry[];
  noopUpdatesIgnored: number;
  webrtcActive?: boolean;
  indexedDbSynced?: boolean;
  serverBackupCount?: number;
  lastBackupAt?: number | null;
}

export interface SnapshotMeta {
  id: string;
  createdAt: number;
  label: string;
  updateData?: Uint8Array;
}

export interface TelemetrySnapshot {
  fps: number;
  frameTimeMs: number;
  totalObjects: number; // Excludes deleted === true
  visibleObjects: number;
  culledObjects: number;
  syncLatencyMs: number | null;
  webrtcConnected?: boolean;
  recoveryTimeMs?: number;
}

export type UserRole = 'owner' | 'editor' | 'viewer';

export interface UserPresence {
  name: string;
  color: string;
  role?: UserRole;
  cursor: { x: number; y: number } | null;
  selectedIds?: string[];
  lastActive?: number;
}

export interface VotingSession {
  id: string;
  title: string;
  active: boolean;
  maxVotesPerUser: number;
  anonymous: boolean;
  startedAt: number;
  endedAt?: number;
  votes: Record<string, Record<string, number>>; // userId -> (elementId -> count)
}

export interface ActivityItem {
  id: string;
  timestamp: number;
  userName: string;
  userColor: string;
  action:
    | 'create'
    | 'edit'
    | 'move'
    | 'delete'
    | 'recolor'
    | 'comment'
    | 'reaction'
    | 'vote'
    | 'task_assign'
    | 'task_status'
    | 'group'
    | 'ungroup'
    | 'workflow_run'
    | 'snapshot_restore';
  targetId?: string;
  targetType?: string;
  details: string;
}

export interface AppNotification {
  id: string;
  timestamp: number;
  title: string;
  message: string;
  type: 'mention' | 'task' | 'comment' | 'vote' | 'workflow' | 'system';
  read: boolean;
  linkElementId?: string;
}

export interface PresentationFrame {
  id: string;
  title: string;
  bounds: { x: number; y: number; width: number; height: number };
  order: number;
  notes?: string;
}

// Tracked & System Origins
export const ORIGINS = {
  PROVIDER: 'provider_sync',
  LOCAL: 'client_local',
  AI: 'ai_assistant',
  RESTORE: 'snapshot_restore'
} as const;

export interface CanvasController {
  init(container: HTMLElement): Promise<void>;
  upsertElement(el: CanvasElement): void;
  removeElement(id: string): void;
  setCamera(x: number, y: number, zoom: number): void;
  getCamera(): { x: number; y: number; zoom: number };
  worldToScreen(wx: number, wy: number): { x: number; y: number };
  screenToWorld(sx: number, sy: number): { x: number; y: number };
  onRequestEdit(cb: (id: string) => void): () => void;
  onCameraChange(cb: () => void): () => void;
  setCullingEnabled(enabled: boolean): void;
  exportToPNG?(): Promise<string>;
  fitToContent?(): void;
  destroy(): void;
}
