import * as React from 'react';
import { motion, AnimatePresence, MotionConfig, useReducedMotion } from 'motion/react';
import {
  ArrowRight,
  ChevronDown,
  ChevronLeft,
  Circle,
  CirclePlus,
  ClipboardList,
  Clock,
  Columns2,
  Download,
  File,
  Grid2x2,
  Hand,
  Inbox,
  Layers,
  LayoutGrid,
  MessageSquare,
  Monitor,
  MousePointer2,
  Play,
  Redo2,
  RefreshCw,
  Share2,
  Square,
  Trash2,
  Type,
  Undo2,
  Upload,
  Users,
  Vote,
  Zap
} from 'lucide-react';
import {
  Menubar,
  MenubarContent,
  MenubarItem,
  MenubarMenu,
  MenubarSeparator,
  MenubarTrigger
} from './ui/menubar';
import { ScrollableToolbar } from './ui/scrollable-toolbar';
import {
  ToolGroupBox,
  ToolSlotButton,
  ToolbarButton,
  ToolbarGroup,
  useToolbarTooltip
} from './ui/toolbar-primitives';
import type { ConnectionStatus, ElementType } from '../types/canvas';
import type { WorkflowRunResult } from '../workflow/engine';
import { getTheme, onThemeChange } from '../utils/theme';
import { sanitizeCssColor } from '../utils/sanitize';
import { showConfirm } from './studioModal';
import { cn } from '../lib/utils';

export type CanvasTool =
  | 'select'
  | 'sticky'
  | 'rectangle'
  | 'circle'
  | 'text'
  | 'connector'
  | 'pan'
  | 'frame';

export interface PrimaryToolbarCallbacks {
  onToolSelect: (tool: CanvasTool) => void;
  onAddElement: (type: ElementType, color: string) => void;
  onColorChange: (color: string) => void;
  onUndo: () => void;
  onRedo: () => void;
  onDeleteSelected: () => void;
  onDuplicateSelected?: () => void;
  onGroupSelected?: () => void;
  onUngroupSelected?: () => void;
  onAlign?: (alignment: 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom') => void;
  onDistribute?: (direction: 'horizontal' | 'vertical') => void;
  onBringToFront?: () => void;
  onSendToBack?: () => void;
  onLockToggle?: () => void;
  onToggleSnapGrid?: () => boolean;
  onToggleLayers?: () => void;
  onToggleAi?: () => void;
  onToggleComments?: () => void;
  onToggleVoting?: () => void;
  onToggleTasks?: () => void;
  onToggleTimeline?: () => void;
  onToggleNotifications?: () => void;
  onStartPresentation?: () => void;
  onSpawn500: (count: number) => void;
  onSimulate1000Workers?: () => void;
  onClearBoard: () => void;
  onToggleDualClient: () => void;
  onResetView?: () => void;
  onToggleDebugger?: () => void;
  onFitContent?: () => void;
  onZoomIn?: () => void;
  onZoomOut?: () => void;
  onZoomReset?: () => void;
  onToggleMinimap?: () => void;
  onExportPNG?: () => void;
  onExportSVG?: () => void;
  onExportPDF?: () => void;
  onExportMarkdown?: () => void;
  onExportJSON?: () => void;
  onExportCSV?: () => void;
  onImportJSON?: () => void;
  onTakeSnapshot?: () => void;
  onShare?: () => void;
  onInstallApp?: () => void;
  onToggleTheme?: () => void;
  onBackToDashboard?: () => void;
}

export interface WorkflowRowCallbacks {
  onRunSimulation: (mode: 'dry-run' | 'live') => void;
  onToggleChaos: () => boolean;
  onOpenTemplates: () => void;
  onOpenBuilder: () => void;
  onOpenDlq: () => void;
}

const SWATCHES: Array<{ color: string; label: string }> = [
  { color: '#fef08a', label: 'Yellow' },
  { color: '#bbf7d0', label: 'Green' },
  { color: '#fbcfe8', label: 'Pink' },
  { color: '#bfdbfe', label: 'Blue' },
  { color: '#fed7aa', label: 'Orange' },
  { color: '#ddd6fe', label: 'Purple' }
];

const TOOL_ITEMS: Array<{
  id: CanvasTool;
  tooltip: string;
  icon: React.ReactNode;
}> = [
  { id: 'select', tooltip: 'Select & Marquee Box (V)', icon: <MousePointer2 size={16} strokeWidth={1.75} className="shrink-0" /> },
  { id: 'sticky', tooltip: 'Add Sticky Note (N)', icon: <File size={16} strokeWidth={1.75} className="shrink-0" /> },
  { id: 'rectangle', tooltip: 'Add Box / Rectangle (R)', icon: <Square size={16} strokeWidth={1.75} className="shrink-0" /> },
  { id: 'circle', tooltip: 'Add Circle (C)', icon: <Circle size={16} strokeWidth={1.75} className="shrink-0" /> },
  { id: 'text', tooltip: 'Plain Text Heading (T)', icon: <Type size={16} strokeWidth={1.75} className="shrink-0" /> },
  { id: 'connector', tooltip: 'Connector Arrow (L)', icon: <ArrowRight size={16} strokeWidth={1.75} className="shrink-0" /> },
  { id: 'frame', tooltip: 'Presentation Slide Frame (F)', icon: <Monitor size={16} strokeWidth={1.75} className="shrink-0" /> },
  { id: 'pan', tooltip: 'Pan Hand Tool (H / Space)', icon: <Hand size={16} strokeWidth={1.75} className="shrink-0" /> }
];

export interface SharedToolbarState {
  currentTool: CanvasTool;
  currentColor: string;
  dualMode: boolean;
  snapGridActive: boolean;
  hasSelection: boolean;
  selectionCount: number;
  zoom: number;
  boardTitle: string;
  syncStatus: ConnectionStatus;
  localUser: { name: string; color: string };
  peers: Array<{ name: string; color: string }>;
  exportBusy: boolean;
  exportBusyLabel: string;
  dlqCount: number;
  chaosEnabled: boolean;
  liveRunActive: boolean;
  lastExecutionResult: WorkflowRunResult | null;
  primaryCallbacks: PrimaryToolbarCallbacks | null;
  workflowCallbacks: WorkflowRowCallbacks | null;
}

class ToolbarBridgeStore {
  private state: SharedToolbarState = {
    currentTool: 'select',
    currentColor: '#fef08a',
    dualMode: false,
    snapGridActive: false,
    hasSelection: false,
    selectionCount: 0,
    zoom: 1,
    boardTitle: 'Architecture Board',
    syncStatus: 'connecting',
    localUser: { name: 'Alice (Client A)', color: '#3b82f6' },
    peers: [],
    exportBusy: false,
    exportBusyLabel: 'Exporting...',
    dlqCount: 0,
    chaosEnabled: false,
    liveRunActive: true,
    lastExecutionResult: null,
    primaryCallbacks: null,
    workflowCallbacks: null
  };

  private listeners = new Set<() => void>();

  public getState = (): SharedToolbarState => this.state;

  public subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  public setState(partial: Partial<SharedToolbarState>): void {
    this.state = { ...this.state, ...partial };
    this.listeners.forEach((fn) => fn());
  }
}

export const toolbarBridge = new ToolbarBridgeStore();

function useSharedToolbarState(): SharedToolbarState {
  return React.useSyncExternalStore(toolbarBridge.subscribe, toolbarBridge.getState);
}

function useStudioTheme(): 'dark' | 'light' {
  const [theme, setTheme] = React.useState<'dark' | 'light'>(() => getTheme());
  React.useEffect(() => onThemeChange((t) => setTheme(t)), []);
  return theme;
}

function ThemeHalfCircleIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      width={16}
      height={16}
      stroke="currentColor"
      fill="none"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="shrink-0"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M12 3v18" />
      <path d="M12 8l5-3" />
      <path d="M12 12l6-3" />
      <path d="M12 16l5-3" />
    </svg>
  );
}

function SwatchButton({
  color,
  label,
  selected,
  onSelect
}: {
  color: string;
  label: string;
  selected: boolean;
  onSelect: () => void;
}) {
  const reducedMotion = useReducedMotion();
  const { show, hide, tooltipEl } = useToolbarTooltip(label);

  return (
    <>
      <motion.button
        type="button"
        data-color={color}
        aria-label={`${label} color`}
        aria-pressed={selected}
        whileHover={reducedMotion ? undefined : { scale: 1.18 }}
        whileTap={reducedMotion ? undefined : { scale: 0.92 }}
        onMouseEnter={(e) => show(e.currentTarget)}
        onMouseLeave={hide}
        onFocus={(e) => show(e.currentTarget)}
        onBlur={hide}
        onClick={onSelect}
        className="ns-tb-swatch"
        style={{ backgroundColor: color }}
      >
        {selected ? (
          <motion.span
            layoutId="swatch-ring"
            transition={
              reducedMotion
                ? { duration: 0 }
                : { type: 'spring', stiffness: 520, damping: 34 }
            }
            aria-hidden="true"
            className="ns-tb-swatch-ring"
          />
        ) : null}
      </motion.button>
      {tooltipEl}
    </>
  );
}

export function PrimaryMenubarRow() {
  const state = useSharedToolbarState();
  const theme = useStudioTheme();
  const cb = state.primaryCallbacks;

  const badgeTooltip = useToolbarTooltip('Offline-first IndexedDB persistent');
  const teamTooltip = useToolbarTooltip('Team Collaboration (Comments, Votes, Tasks, Timeline)');
  const exportTooltip = useToolbarTooltip('Export / Import Canvas');

  const handleClear = async () => {
    if (!cb) return;
    const ok = await showConfirm({
      title: 'Clear Canvas',
      message: 'Are you sure you want to clear the entire canvas? (You can press Ctrl+Z immediately to undo.)',
      confirmLabel: 'Clear Canvas',
      cancelLabel: 'Cancel',
      tone: 'danger'
    });
    if (ok) {
      cb.onClearBoard();
    }
  };

  const pinnedLeft = (
    <ToolbarGroup groupId="row1-brand">
      <ToolbarButton
        itemId="back"
        id="btnBackToDashboard"
        iconOnly
        icon={<ChevronLeft size={16} strokeWidth={1.75} className="shrink-0" />}
        tooltip="Back to dashboard"
        aria-label="Back to dashboard"
        onClick={() => cb?.onBackToDashboard?.()}
      />
      <div className="ns-tb-brand">
        <img src="/icon.svg" alt="" aria-hidden="true" width={22} height={22} className="shrink-0" />
        <span className="ns-tb-brand-text">
          Null<span className="ns-tb-brand-accent">Studio</span>
        </span>
      </div>
    </ToolbarGroup>
  );

  return (
    <MotionConfig reducedMotion="user">
      <ScrollableToolbar pinnedLeft={pinnedLeft} ariaLabel="Canvas primary toolbar">
        {/* IndexedDB Persistent badge + Board Name */}
        <div className="ns-tb-group">
          <span
            id="brandPersistenceBadge"
            className="ns-tb-badge-synced"
            role="status"
            aria-live="polite"
            onMouseEnter={(e) => badgeTooltip.show(e.currentTarget)}
            onMouseLeave={badgeTooltip.hide}
          >
            IndexedDB Persistent
          </span>
          {badgeTooltip.tooltipEl}

          <span
            id="docTitle"
            role="textbox"
            tabIndex={0}
            contentEditable
            suppressContentEditableWarning
            aria-label="Board name"
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                (e.currentTarget as HTMLElement).blur();
              }
            }}
            className="ns-tb-title-input"
          >
            {state.boardTitle}
          </span>
        </div>

        {/* Drawing Tool Group (8 icon buttons inside one shared dark container) */}
        <ToolGroupBox groupId="row1-tools">
          {TOOL_ITEMS.map((tool) => {
            const isActive = state.currentTool === tool.id;
            return (
              <ToolSlotButton
                key={tool.id}
                itemId={tool.id}
                data-tool={tool.id}
                active={isActive}
                aria-pressed={isActive}
                aria-label={tool.tooltip}
                tooltip={tool.tooltip}
                icon={tool.icon}
                onClick={() => {
                  toolbarBridge.setState({ currentTool: tool.id });
                  cb?.onToolSelect(tool.id);
                  if (['sticky', 'rectangle', 'circle', 'text', 'frame'].includes(tool.id)) {
                    cb?.onAddElement(tool.id as ElementType, state.currentColor);
                  }
                }}
              />
            );
          })}
        </ToolGroupBox>

        {/* Six Colour Swatches */}
        <div
          className="ns-tb-swatch-box"
          role="group"
          aria-label="Element color palette"
        >
          {SWATCHES.map((swatch) => (
            <SwatchButton
              key={swatch.color}
              color={swatch.color}
              label={swatch.label}
              selected={state.currentColor === swatch.color}
              onSelect={() => {
                toolbarBridge.setState({ currentColor: swatch.color });
                cb?.onColorChange(swatch.color);
              }}
            />
          ))}
        </div>

        {/* History & Clear Group */}
        <ToolbarGroup groupId="row1-history">
          <ToolbarButton
            itemId="undo"
            id="btnUndo"
            iconOnly
            rotateOnHover="ccw"
            icon={<Undo2 size={16} strokeWidth={1.75} className="shrink-0" />}
            tooltip="User-Isolated Undo (Ctrl+Z)"
            aria-label="Undo"
            onClick={() => cb?.onUndo()}
          />
          <ToolbarButton
            itemId="redo"
            id="btnRedo"
            iconOnly
            rotateOnHover="cw"
            icon={<Redo2 size={16} strokeWidth={1.75} className="shrink-0" />}
            tooltip="Redo (Ctrl+Y)"
            aria-label="Redo"
            onClick={() => cb?.onRedo()}
          />
          <ToolbarButton
            itemId="delete"
            id="btnDeleteSelected"
            iconOnly
            variant="danger"
            icon={<Trash2 size={16} strokeWidth={1.75} className="shrink-0" />}
            tooltip="Delete Selected (Del)"
            aria-label="Delete selected"
            onClick={() => cb?.onDeleteSelected()}
          />
          <ToolbarButton
            itemId="clear"
            id="btnClearBoard"
            variant="danger"
            icon={<Trash2 size={16} strokeWidth={1.75} className="shrink-0" />}
            label="Clear"
            tooltip="Clear Entire Canvas (Ctrl+Z to undo)"
            onClick={handleClear}
          />
        </ToolbarGroup>

        {/* Synthesize, Layers, Team, Present, Export, Theme, Share */}
        <ToolbarGroup groupId="row1-collab">
          <ToolbarButton
            itemId="synthesize"
            id="btnToggleAiAssistant"
            icon={<CirclePlus size={16} strokeWidth={1.75} className="shrink-0" />}
            label="Synthesize"
            tooltip="Canvas Synthesis: Rule-based summarize, mind map, cluster, duplicate scan"
            onClick={() => cb?.onToggleAi?.()}
          />
          <ToolbarButton
            itemId="layers"
            id="btnToggleLayers"
            icon={<Layers size={16} strokeWidth={1.75} className="shrink-0" />}
            label="Layers"
            tooltip="Layers Panel"
            onClick={() => cb?.onToggleLayers?.()}
          />

          <Menubar>
            <MenubarMenu>
              <MenubarTrigger
                id="btnTeamMenu"
                onMouseEnter={(e) => teamTooltip.show(e.currentTarget)}
                onMouseLeave={teamTooltip.hide}
                onFocus={(e) => teamTooltip.show(e.currentTarget)}
                onBlur={teamTooltip.hide}
              >
                <Users size={16} strokeWidth={1.75} className="shrink-0" />
                <span>Team</span>
                <ChevronDown size={14} strokeWidth={1.75} className="shrink-0 opacity-75" />
                <span
                  id="navVotingBadge"
                  className="nav-badge-active"
                  role="status"
                  aria-live="polite"
                  style={{ display: 'none' }}
                />
              </MenubarTrigger>
              <MenubarContent align="end">
                <MenubarItem id="btnToggleComments" onSelect={() => cb?.onToggleComments?.()}>
                  <MessageSquare size={15} strokeWidth={1.75} className="shrink-0" />
                  <span>Comments &amp; Threads</span>
                </MenubarItem>
                <MenubarItem id="btnToggleVoting" onSelect={() => cb?.onToggleVoting?.()}>
                  <Vote size={15} strokeWidth={1.75} className="shrink-0" />
                  <span>Voting Sessions</span>
                </MenubarItem>
                <MenubarItem id="btnToggleTasks" onSelect={() => cb?.onToggleTasks?.()}>
                  <ClipboardList size={15} strokeWidth={1.75} className="shrink-0" />
                  <span>Task Backlog</span>
                </MenubarItem>
                <MenubarItem id="btnToggleTimeline" onSelect={() => cb?.onToggleTimeline?.()}>
                  <Clock size={15} strokeWidth={1.75} className="shrink-0" />
                  <span>Activity Timeline</span>
                </MenubarItem>
              </MenubarContent>
            </MenubarMenu>
          </Menubar>
          {teamTooltip.tooltipEl}

          <ToolbarButton
            itemId="present"
            id="btnStartPresentation"
            icon={<Play size={16} strokeWidth={1.75} fill="none" className="shrink-0" />}
            label="Present"
            tooltip="Launch Presentation Mode"
            onClick={() => cb?.onStartPresentation?.()}
          />

          <Menubar>
            <MenubarMenu>
              <MenubarTrigger
                id="btnExportMenu"
                disabled={state.exportBusy}
                onMouseEnter={(e) => exportTooltip.show(e.currentTarget)}
                onMouseLeave={exportTooltip.hide}
                onFocus={(e) => exportTooltip.show(e.currentTarget)}
                onBlur={exportTooltip.hide}
              >
                <Download size={16} strokeWidth={1.75} className="shrink-0" />
                <span>{state.exportBusy ? state.exportBusyLabel : 'Export'}</span>
                <ChevronDown size={14} strokeWidth={1.75} className="shrink-0 opacity-75" />
              </MenubarTrigger>
              <MenubarContent align="end">
                <MenubarItem id="menuExportPNG" onSelect={() => cb?.onExportPNG?.()}>
                  High-Res PNG
                </MenubarItem>
                <MenubarItem id="menuExportSVG" onSelect={() => cb?.onExportSVG?.()}>
                  Vector SVG
                </MenubarItem>
                <MenubarItem id="menuExportPDF" onSelect={() => cb?.onExportPDF?.()}>
                  Printable PDF
                </MenubarItem>
                <MenubarItem id="menuExportMD" onSelect={() => cb?.onExportMarkdown?.()}>
                  Markdown Notes
                </MenubarItem>
                <MenubarItem id="menuExportJSON" onSelect={() => cb?.onExportJSON?.()}>
                  Board JSON
                </MenubarItem>
                <MenubarItem id="menuExportCSV" onSelect={() => cb?.onExportCSV?.()}>
                  Tasks CSV
                </MenubarItem>
                <MenubarSeparator />
                <MenubarItem id="menuImportJSON" onSelect={() => cb?.onImportJSON?.()}>
                  <Upload size={15} strokeWidth={1.75} className="shrink-0" />
                  <span>Import JSON Board</span>
                </MenubarItem>
                <MenubarSeparator />
                <MenubarItem
                  id="menuClearBoard"
                  variant="destructive"
                  onSelect={handleClear}
                >
                  <Trash2 size={15} strokeWidth={1.75} className="shrink-0" />
                  <span>Clear Canvas</span>
                </MenubarItem>
              </MenubarContent>
            </MenubarMenu>
          </Menubar>
          {exportTooltip.tooltipEl}

          <ToolbarButton
            itemId="theme"
            id="btnToggleTheme"
            iconOnly
            icon={<ThemeHalfCircleIcon />}
            tooltip="Toggle theme"
            aria-label="Toggle theme"
            aria-pressed={theme === 'light'}
            onClick={() => cb?.onToggleTheme?.()}
          />

          <div id="headerPresenceGroup" className="header-presence-group">
            <div id="headerPresenceAvatars" className="header-avatar-stack" role="img" title="Active collaborators in this room" aria-label={`${1 + state.peers.length} active collaborator${1 + state.peers.length === 1 ? '' : 's'} in this room`}>
              {[state.localUser, ...state.peers].slice(0, 4).map((u, idx) => (
                <span
                  key={`${u.name}-${idx}`}
                  className="header-avatar-chip"
                  style={{ background: sanitizeCssColor(u.color, '#2563eb') }}
                  title={u.name}
                  aria-hidden="true"
                >
                  {(u.name || 'U').trim().charAt(0).toUpperCase()}
                </span>
              ))}
              {1 + state.peers.length > 4 ? (
                <span
                  className="header-avatar-overflow"
                  title={`${1 + state.peers.length} total active collaborators`}
                >
                  +{1 + state.peers.length - 4}
                </span>
              ) : null}
            </div>
            <button
              type="button"
              id="headerSyncStatus"
              className={cn(
                'header-sync-pill',
                state.syncStatus === 'connected'
                  ? 'sync-connected'
                  : state.syncStatus === 'connecting'
                    ? 'sync-connecting'
                    : state.syncStatus === 'reconnecting'
                      ? 'sync-reconnecting'
                      : 'sync-offline'
              )}
              title="Open CRDT Sync & Conflict Debugger"
              aria-label={`Sync status: ${
                state.syncStatus === 'connected'
                  ? 'Live Sync'
                  : state.syncStatus === 'connecting'
                    ? 'Connecting'
                    : state.syncStatus === 'reconnecting'
                      ? 'Reconnecting'
                      : 'Offline Local'
              }. Open sync debugger`}
              onClick={() => cb?.onToggleDebugger?.()}
            >
              <span className="header-sync-dot" aria-hidden="true" />
              <span id="headerSyncStatusText" role="status" aria-live="polite">
                {state.syncStatus === 'connected'
                  ? 'Live Sync'
                  : state.syncStatus === 'connecting'
                    ? 'Connecting'
                    : state.syncStatus === 'reconnecting'
                      ? 'Reconnecting'
                      : 'Offline Local'}
              </span>
            </button>
          </div>

          <ToolbarButton
            itemId="share"
            id="btnShareApp"
            variant="primary"
            icon={<Share2 size={16} strokeWidth={1.75} className="shrink-0" />}
            label="Share"
            tooltip="Copy shareable board URL"
            onClick={() => cb?.onShare?.()}
          />
        </ToolbarGroup>
      </ScrollableToolbar>
    </MotionConfig>
  );
}

export function WorkflowMenubarRow() {
  const state = useSharedToolbarState();
  const reducedMotion = useReducedMotion();
  const wf = state.workflowCallbacks;
  const primary = state.primaryCallbacks;
  const [syncSpins, setSyncSpins] = React.useState(0);

  const res = state.lastExecutionResult;

  return (
    <MotionConfig reducedMotion="user">
      <ScrollableToolbar
        ariaLabel="Workflow and simulation toolbar"
        fadeBg="var(--ns-bar-sub-bg)"
        innerClassName="w-full justify-between"
      >
        {/* Left: Dry-Run, Live Run, Chaos */}
        <div className="flex items-center" style={{ gap: '8px' }}>
          <ToolbarGroup groupId="row2-left">
            <ToolbarButton
              itemId="dry-run"
              id="btnRunDryRun"
              icon={<Play size={15} strokeWidth={1.75} fill="currentColor" className="shrink-0" />}
              label="Dry-Run"
              tooltip="Simulate workflow without external side effects"
              onClick={() => {
                wf?.onRunSimulation('dry-run');
              }}
            />
            <ToolbarButton
              itemId="live-run"
              id="btnRunLive"
              variant="primary"
              aria-pressed={state.liveRunActive}
              icon={<Zap size={16} strokeWidth={1.75} className="shrink-0" />}
              label="Live Run"
              tooltip="Run live execution across canvas nodes with real backend dispatches"
              onClick={() => {
                toolbarBridge.setState({ liveRunActive: true });
                wf?.onRunSimulation('live');
              }}
            />
            <ToolbarButton
              itemId="chaos"
              id="btnToggleChaos"
              variant={state.chaosEnabled ? 'danger-active' : 'default'}
              aria-pressed={state.chaosEnabled}
              label={state.chaosEnabled ? 'Chaos: ON' : 'Chaos: OFF'}
              tooltip="Inject transient timeouts/rate limits to test failure recovery"
              onClick={() => {
                if (wf) {
                  const enabled = wf.onToggleChaos();
                  toolbarBridge.setState({ chaosEnabled: enabled });
                }
              }}
            />
          </ToolbarGroup>

          {res ? (
            <div
              id="execMonitorStatus"
              role={res.success ? 'status' : 'alert'}
              aria-live={res.success ? 'polite' : 'assertive'}
              className={cn('ns-tb-exec-status', res.success ? 'is-ok' : 'is-err')}
            >
              {res.success ? 'Passed' : 'Failed'} • {res.mode}: {res.stepsCompleted}/{res.totalSteps} steps ({res.durationMs}ms)
            </div>
          ) : (
            <div id="execMonitorStatus" style={{ display: 'none' }} />
          )}
        </div>

        {/* Centre: Templates, Builder, DLQ Inbox with solid red badge */}
        <ToolbarGroup groupId="row2-center">
          <ToolbarButton
            itemId="templates"
            id="btnOpenTemplatesModal"
            icon={<LayoutGrid size={16} strokeWidth={1.75} className="shrink-0" />}
            label="Templates"
            tooltip="Open templates gallery"
            onClick={() => wf?.onOpenTemplates()}
          />
          <ToolbarButton
            itemId="builder"
            id="btnOpenAiModal"
            icon={<CirclePlus size={16} strokeWidth={1.75} className="shrink-0" />}
            label="Builder"
            tooltip="Rule-based workflow builder"
            onClick={() => wf?.onOpenBuilder()}
          />
          <ToolbarButton
            itemId="dlq"
            id="btnOpenDlq"
            variant={state.dlqCount > 0 ? 'danger-active' : 'default'}
            icon={<Inbox size={16} strokeWidth={1.75} className="shrink-0" />}
            label="DLQ Inbox"
            tooltip="Dead-letter inbox: inspect errors and replay failed steps"
            onClick={() => wf?.onOpenDlq()}
            badge={
              <AnimatePresence mode="popLayout" initial={false}>
                <motion.span
                  key={state.dlqCount}
                  id="dlqBadgeCount"
                  initial={reducedMotion ? false : { scale: 0.65, opacity: 0.7 }}
                  animate={{ scale: 1, opacity: 1 }}
                  transition={{ type: 'spring', stiffness: 520, damping: 24 }}
                  className="ns-tb-dlq-badge"
                >
                  {state.dlqCount}
                </motion.span>
              </AnimatePresence>
            }
          />
        </ToolbarGroup>

        {/* Right: Grid, +500 Objects, 1000 Workers, Dual View, Sync */}
        <ToolbarGroup groupId="row2-right">
          <ToolbarButton
            itemId="grid"
            id="btnToggleSnapGrid"
            variant={state.snapGridActive ? 'active-soft' : 'default'}
            aria-pressed={state.snapGridActive}
            icon={<Grid2x2 size={16} strokeWidth={1.75} className="shrink-0" />}
            label="Grid"
            tooltip="Toggle Snap to Grid (20px)"
            onClick={() => {
              const next = primary?.onToggleSnapGrid
                ? primary.onToggleSnapGrid()
                : !state.snapGridActive;
              toolbarBridge.setState({ snapGridActive: next });
            }}
          />
          <ToolbarButton
            itemId="spawn500"
            id="btnSpawnStress"
            label="+500 Objects"
            tooltip="Spawn 500 objects inside a single Yjs transaction"
            onClick={() => primary?.onSpawn500(500)}
          />
          <ToolbarButton
            itemId="workers1000"
            id="btnSimulate1000Workers"
            label="1000 Workers"
            tooltip="Simulate 1,000 concurrent active people working at 60 FPS"
            onClick={() => primary?.onSimulate1000Workers?.()}
          />
          <ToolbarButton
            itemId="dual"
            id="btnDualClientToggle"
            variant={state.dualMode ? 'active-soft' : 'default'}
            aria-pressed={state.dualMode}
            icon={<Columns2 size={16} strokeWidth={1.75} className="shrink-0" />}
            label={state.dualMode ? 'Single View' : 'Dual View'}
            tooltip="In-Page Simulation for demo testing"
            onClick={() => primary?.onToggleDualClient()}
          />
          <ToolbarButton
            itemId="sync"
            id="btnSyncDebugger"
            spinCount={syncSpins}
            icon={<RefreshCw size={16} strokeWidth={1.75} className="shrink-0" />}
            label="Sync"
            tooltip="Open CRDT Sync & Conflict Debugger"
            onClick={() => {
              setSyncSpins((c) => c + 1);
              primary?.onToggleDebugger?.();
            }}
          />
        </ToolbarGroup>
      </ScrollableToolbar>
    </MotionConfig>
  );
}
