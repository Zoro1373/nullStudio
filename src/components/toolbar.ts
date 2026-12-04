import type { ElementType } from '../types/canvas';

export interface ToolbarCallbacks {
  onToolSelect: (tool: 'select' | 'sticky' | 'rectangle' | 'circle' | 'text' | 'connector' | 'pan' | 'frame') => void;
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
  onResetView: () => void;
  onToggleDebugger?: () => void;
  onFitContent?: () => void;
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
}

export class CollaborativeToolbar {
  private container: HTMLElement;
  private currentTool: 'select' | 'sticky' | 'rectangle' | 'circle' | 'text' | 'connector' | 'pan' | 'frame' = 'select';
  private currentColor: string = '#fef08a';
  private callbacks: ToolbarCallbacks;
  private isDualMode: boolean = false;
  private isDarkTheme: boolean = true;
  private isSnapGridActive: boolean = false;

  constructor(container: HTMLElement, callbacks: ToolbarCallbacks) {
    this.container = container;
    this.callbacks = callbacks;
    this.render();
  }

  public setTool(tool: 'select' | 'sticky' | 'rectangle' | 'circle' | 'text' | 'connector' | 'pan' | 'frame'): void {
    this.currentTool = tool;
    this.container.querySelectorAll('.tool-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-tool') === tool);
    });
  }

  public setColor(color: string): void {
    this.currentColor = color;
    this.container.querySelectorAll('.color-dot').forEach((dot) => {
      dot.classList.toggle('active', dot.getAttribute('data-color') === color);
    });
  }

  public setDualMode(active: boolean): void {
    this.isDualMode = active;
    const btn = document.getElementById('btnDualClientToggle');
    if (btn) {
      btn.classList.toggle('btn-accent-active', active);
      btn.innerHTML = active
        ? `<svg viewBox="0 0 24 24" width="15" height="15" stroke="currentColor" fill="none" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"></rect><line x1="12" y1="3" x2="12" y2="21"></line></svg> Single View`
        : `<svg viewBox="0 0 24 24" width="15" height="15" stroke="currentColor" fill="none" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"></rect><line x1="12" y1="3" x2="12" y2="21"></line></svg> In-Page Simulation`;
    }
  }

  public updateSelectionState(hasSelection: boolean, selectionCount: number): void {
    const contextualBar = document.getElementById('contextualSelectionBar');
    if (contextualBar) {
      contextualBar.style.display = hasSelection ? 'flex' : 'none';
      const countEl = document.getElementById('selectionCountTag');
      if (countEl) countEl.textContent = `${selectionCount} selected`;
    }
  }

  private render(): void {
    this.container.innerHTML = `
      <div class="toolbar-wrapper">
        <!-- Logo & Branding (Collab Canva 2.0) -->
        <div class="brand-section">
          <div class="brand-logo" title="Collab Canva 2.0 — Real-Time Architectural Canvas">
            <img src="/icon.svg" alt="Collab Canva 2.0" class="brand-crest-img" width="24" height="24" />
            <span class="brand-text coc-display">Collab <span class="accent-gold">Canva</span></span>
            <span class="brand-ver-pill">2.0</span>
          </div>
          <span class="badge-offline-first" id="brandPersistenceBadge" title="Offline-First IndexedDB Persistent">Synced</span>
          <span class="app-title-editable" id="docTitle" contenteditable="true" title="Click to rename board">Clan War Room</span>
        </div>

        <!-- Center Tools & Direct Actions -->
        <div class="tools-center-section">
          <!-- Creation Tools Group -->
          <div class="tools-group">
            <button class="tool-btn active" data-tool="select" title="Select & Marquee Box (V)">
              <svg viewBox="0 0 24 24" width="15" height="15" stroke="currentColor" fill="none" stroke-width="2"><path d="M3 3l7 18 3-7 7-3L3 3z"></path></svg>
              <span>Select</span>
            </button>

            <button class="tool-btn" data-tool="sticky" title="Add Sticky Note (N)">
              <svg viewBox="0 0 24 24" width="15" height="15" stroke="currentColor" fill="none" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline></svg>
              <span>Sticky</span>
            </button>

            <button class="tool-btn" data-tool="rectangle" title="Add Box / Rectangle (R)">
              <svg viewBox="0 0 24 24" width="15" height="15" stroke="currentColor" fill="none" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect></svg>
              <span>Box</span>
            </button>

            <button class="tool-btn" data-tool="circle" title="Add Circle (C)">
              <svg viewBox="0 0 24 24" width="15" height="15" stroke="currentColor" fill="none" stroke-width="2"><circle cx="12" cy="12" r="10"></circle></svg>
              <span>Circle</span>
            </button>

            <button class="tool-btn" data-tool="text" title="Plain Text Heading (T)">
              <svg viewBox="0 0 24 24" width="15" height="15" stroke="currentColor" fill="none" stroke-width="2"><polyline points="4 7 4 4 20 4 20 7"></polyline><line x1="9" y1="20" x2="15" y2="20"></line><line x1="12" y1="4" x2="12" y2="20"></line></svg>
              <span>Text</span>
            </button>

            <button class="tool-btn" data-tool="connector" title="Connector Arrow (L)">
              <svg viewBox="0 0 24 24" width="15" height="15" stroke="currentColor" fill="none" stroke-width="2"><line x1="5" y1="12" x2="19" y2="12"></line><polyline points="12 5 19 12 12 19"></polyline></svg>
              <span>Connect</span>
            </button>

            <button class="tool-btn" data-tool="frame" title="Presentation Slide Frame (F)">
              <svg viewBox="0 0 24 24" width="15" height="15" stroke="currentColor" fill="none" stroke-width="2"><rect x="2" y="3" width="20" height="14" rx="2"></rect><line x1="8" y1="21" x2="16" y2="21"></line><line x1="12" y1="17" x2="12" y2="21"></line></svg>
              <span>Frame</span>
            </button>

            <button class="tool-btn" data-tool="pan" title="Pan Hand Tool (H / Space)">
              <svg viewBox="0 0 24 24" width="15" height="15" stroke="currentColor" fill="none" stroke-width="2"><path d="M18 11V6a2 2 0 0 0-4 0v5"></path><path d="M14 10V4a2 2 0 0 0-4 0v6"></path><path d="M10 10.5V6a2 2 0 0 0-4 0v8"></path><path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.83L7 15"></path></svg>
              <span>Pan</span>
            </button>
          </div>

          <!-- Color Palette -->
          <div class="color-palette-group">
            <span class="palette-dot color-dot active" data-color="#fef08a" style="background:#fef08a;" title="Yellow"></span>
            <span class="palette-dot color-dot" data-color="#bbf7d0" style="background:#bbf7d0;" title="Green"></span>
            <span class="palette-dot color-dot" data-color="#fbcfe8" style="background:#fbcfe8;" title="Pink"></span>
            <span class="palette-dot color-dot" data-color="#bfdbfe" style="background:#bfdbfe;" title="Blue"></span>
            <span class="palette-dot color-dot" data-color="#fed7aa" style="background:#fed7aa;" title="Orange"></span>
            <span class="palette-dot color-dot" data-color="#ddd6fe" style="background:#ddd6fe;" title="Purple"></span>
          </div>

          <!-- History & Editing Actions -->
          <div class="history-group">
            <button id="btnUndo" class="btn-action btn-icon-only" title="User-Isolated Undo (Ctrl+Z)">
              <svg viewBox="0 0 24 24" width="15" height="15" stroke="currentColor" fill="none" stroke-width="2"><path d="M3 7v6h6"></path><path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"></path></svg>
            </button>

            <button id="btnRedo" class="btn-action btn-icon-only" title="Redo (Ctrl+Y)">
              <svg viewBox="0 0 24 24" width="15" height="15" stroke="currentColor" fill="none" stroke-width="2"><path d="M21 7v6h-6"></path><path d="M3 17a9 9 0 0 1 9-9 9 9 0 0 1 6 2.3l3 2.7"></path></svg>
            </button>

            <button id="btnDeleteSelected" class="btn-action btn-icon-only text-danger" title="Delete Selected (Del)">
              <svg viewBox="0 0 24 24" width="15" height="15" stroke="currentColor" fill="none" stroke-width="2"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
            </button>

            <button id="btnClearBoard" class="btn-action text-danger" title="Clear Entire Canvas (Ctrl+Z to undo)">
              <svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" fill="none" stroke-width="2"><path d="M3 6h18"></path><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path><line x1="10" y1="11" x2="10" y2="17"></line><line x1="14" y1="11" x2="14" y2="17"></line></svg>
              <span>Clear</span>
            </button>
          </div>
        </div>

        <!-- Right Collaboration & Actions -->
        <div class="actions-group actions-right-section">
          <!-- AI Assistant (hidden while mocked AI backend is disabled) -->
          <button id="btnToggleAiAssistant" class="btn-action btn-ai-sparkle hidden-feature" style="display:none;" hidden title="AI Assistant: Summarize, Mindmap, Cluster, Deduplicate">
            <svg viewBox="0 0 24 24" width="15" height="15" stroke="currentColor" fill="none" stroke-width="2"><path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"></path></svg>
            <span>AI Assist</span>
          </button>

          <!-- Layers -->
          <button id="btnToggleLayers" class="btn-action" title="Layers Panel">
            <svg viewBox="0 0 24 24" width="15" height="15" stroke="currentColor" fill="none" stroke-width="2"><polygon points="12 2 2 7 12 12 22 7 12 2"></polygon><polyline points="2 17 12 22 22 17"></polyline><polyline points="2 12 12 17 22 12"></polyline></svg>
            <span>Layers</span>
          </button>

          <!-- Team Collaboration Dropdown -->
          <div class="team-dropdown-wrapper">
            <button id="btnTeamMenu" class="btn-action" title="Team Collaboration (Comments, Votes, Tasks, Timeline)">
              <svg viewBox="0 0 24 24" width="15" height="15" stroke="currentColor" fill="none" stroke-width="2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path><circle cx="9" cy="7" r="4"></circle><path d="M23 21v-2a4 4 0 0 0-3-3.87"></path><path d="M16 3.13a4 4 0 0 1 0 7.75"></path></svg>
              <span>Team ▾</span>
              <span id="navVotingBadge" class="nav-badge-pulse" style="display:none;"></span>
            </button>
            <div id="teamDropdownMenu" class="team-menu-card" style="display:none;">
              <button class="team-menu-item" id="btnToggleComments">
                <svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" fill="none" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path></svg>
                <span>Comments & Threads</span>
              </button>
              <button class="team-menu-item" id="btnToggleVoting">
                <svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" fill="none" stroke-width="2"><path d="M18 10V6a2 2 0 0 0-2-2H8a2 2 0 0 0-2 2v4"></path><rect x="4" y="10" width="16" height="10" rx="2"></rect></svg>
                <span>Voting Sessions</span>
              </button>
              <button class="team-menu-item" id="btnToggleTasks">
                <svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" fill="none" stroke-width="2"><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"></path><rect x="8" y="2" width="8" height="4" rx="1" ry="1"></rect></svg>
                <span>Task Backlog</span>
              </button>
              <button class="team-menu-item" id="btnToggleTimeline">
                <svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" fill="none" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>
                <span>Activity Timeline</span>
              </button>
            </div>
          </div>

          <!-- Present -->
          <button id="btnStartPresentation" class="btn-action btn-pres" title="Launch Presentation Mode">
            <svg viewBox="0 0 24 24" width="15" height="15" stroke="currentColor" fill="none" stroke-width="2"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>
            <span>Present</span>
          </button>

          <!-- Utility & Export Dropdown -->
          <div class="export-dropdown-wrapper">
            <button id="btnExportMenu" class="btn-action" title="Export / Import Canvas">
              <svg viewBox="0 0 24 24" width="15" height="15" stroke="currentColor" fill="none" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>
              <span>Export ▾</span>
            </button>
            <div id="exportDropdownMenu" class="export-menu-card" style="display:none;">
              <button class="export-menu-item" id="menuExportPNG">📷 High-Res PNG</button>
              <button class="export-menu-item" id="menuExportSVG">📐 Vector SVG</button>
              <button class="export-menu-item" id="menuExportPDF">📄 Printable PDF</button>
              <button class="export-menu-item" id="menuExportMD">📝 Markdown Notes</button>
              <button class="export-menu-item" id="menuExportJSON">📦 Board JSON</button>
              <button class="export-menu-item" id="menuExportCSV">📊 Tasks CSV</button>
              <div class="export-menu-divider"></div>
              <button class="export-menu-item" id="menuImportJSON">📥 Import JSON Board</button>
              <div class="export-menu-divider"></div>
              <button class="export-menu-item text-danger" id="menuClearBoard">🗑️ Clear Canvas</button>
            </div>
          </div>

          <!-- Share -->
          <button id="btnShareApp" class="btn-action" title="Copy shareable board URL">
            <svg viewBox="0 0 24 24" width="15" height="15" stroke="currentColor" fill="none" stroke-width="2"><circle cx="18" cy="5" r="3"></circle><circle cx="6" cy="12" r="3"></circle><circle cx="18" cy="19" r="3"></circle><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"></line><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"></line></svg>
            <span>Share</span>
          </button>
        </div>
      </div>

      <!-- Contextual Selection Toolbar (Floating when objects selected) -->
      <div id="contextualSelectionBar" class="contextual-selection-bar" style="display:none;">
        <span id="selectionCountTag" class="selection-count-pill">1 selected</span>
        <div class="contextual-divider"></div>

        <button id="ctxBtnDuplicate" class="btn-ctx" title="Duplicate (Ctrl+D)">Duplicate</button>
        <button id="ctxBtnGroup" class="btn-ctx" title="Group (Ctrl+G)">Group</button>
        <button id="ctxBtnUngroup" class="btn-ctx" title="Ungroup (Ctrl+Shift+G)">Ungroup</button>

        <div class="contextual-divider"></div>
        <button id="ctxBtnAlignLeft" class="btn-ctx" title="Align Left">Left</button>
        <button id="ctxBtnAlignCenter" class="btn-ctx" title="Align Center">Center</button>
        <button id="ctxBtnAlignRight" class="btn-ctx" title="Align Right">Right</button>
        <button id="ctxBtnDistributeH" class="btn-ctx" title="Distribute Horizontally">Distribute H</button>

        <div class="contextual-divider"></div>
        <button id="ctxBtnBringFront" class="btn-ctx" title="Bring to Front">↑ Front</button>
        <button id="ctxBtnSendBack" class="btn-ctx" title="Send to Back">↓ Back</button>
        <button id="ctxBtnLock" class="btn-ctx" title="Lock Selection">🔒 Lock</button>
        <button id="ctxBtnComment" class="btn-ctx" title="Add Comment">💬 Comment</button>
        <button id="ctxBtnTask" class="btn-ctx" title="Assign Task">📌 Task</button>
      </div>
    `;

    this.bindEvents();
  }

  private bindEvents(): void {
    // Tool buttons
    this.container.querySelectorAll('.tool-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tool = btn.getAttribute('data-tool') as any;
        this.setTool(tool);
        this.callbacks.onToolSelect(tool);
        if (['sticky', 'rectangle', 'circle', 'text', 'frame'].includes(tool)) {
          this.callbacks.onAddElement(tool, this.currentColor);
        }
      });
    });

    // Color palette dots
    this.container.querySelectorAll('.color-dot').forEach((dot) => {
      dot.addEventListener('click', () => {
        const color = dot.getAttribute('data-color')!;
        this.setColor(color);
        this.callbacks.onColorChange(color);
      });
    });

    // Action buttons
    document.getElementById('btnUndo')?.addEventListener('click', () => this.callbacks.onUndo());
    document.getElementById('btnRedo')?.addEventListener('click', () => this.callbacks.onRedo());
    document.getElementById('btnDeleteSelected')?.addEventListener('click', () => this.callbacks.onDeleteSelected());

    const handleClearCanvas = () => {
      if (confirm('Are you sure you want to clear the entire canvas? (You can press Ctrl+Z immediately to undo)')) {
        this.callbacks.onClearBoard();
      }
    };
    document.getElementById('btnClearBoard')?.addEventListener('click', handleClearCanvas);
    document.getElementById('menuClearBoard')?.addEventListener('click', handleClearCanvas);

    document.getElementById('btnShareApp')?.addEventListener('click', () => this.callbacks.onShare?.());
    document.getElementById('btnInstallApp')?.addEventListener('click', () => this.callbacks.onInstallApp?.());

    // Collaboration Drawer Triggers
    document.getElementById('btnToggleLayers')?.addEventListener('click', () => this.callbacks.onToggleLayers?.());
    document.getElementById('btnToggleAiAssistant')?.addEventListener('click', () => this.callbacks.onToggleAi?.());
    document.getElementById('btnToggleComments')?.addEventListener('click', () => this.callbacks.onToggleComments?.());
    document.getElementById('btnToggleVoting')?.addEventListener('click', () => this.callbacks.onToggleVoting?.());
    document.getElementById('btnToggleTasks')?.addEventListener('click', () => this.callbacks.onToggleTasks?.());
    document.getElementById('btnToggleTimeline')?.addEventListener('click', () => this.callbacks.onToggleTimeline?.());
    document.getElementById('btnStartPresentation')?.addEventListener('click', () => this.callbacks.onStartPresentation?.());

    // Export Dropdown menu
    const exportBtn = document.getElementById('btnExportMenu');
    const exportMenu = document.getElementById('exportDropdownMenu');
    exportBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      if (exportMenu) {
        exportMenu.style.display = exportMenu.style.display === 'none' ? 'block' : 'none';
      }
    });

    // Team Dropdown menu
    const teamBtn = document.getElementById('btnTeamMenu');
    const teamMenu = document.getElementById('teamDropdownMenu');
    teamBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      if (teamMenu) {
        teamMenu.style.display = teamMenu.style.display === 'none' ? 'flex' : 'none';
      }
    });

    // Global document click listener for dropdowns & delegated workflow-bar buttons
    document.addEventListener('click', (e) => {
      if (teamMenu) teamMenu.style.display = 'none';
      if (exportMenu) exportMenu.style.display = 'none';

      const target = (e.target as HTMLElement).closest('button');
      if (!target) return;
      if (target.id === 'btnSpawnStress') {
        this.callbacks.onSpawn500(500);
      } else if (target.id === 'btnSimulate1000Workers') {
        this.callbacks.onSimulate1000Workers?.();
      } else if (target.id === 'btnDualClientToggle') {
        this.callbacks.onToggleDualClient();
      } else if (target.id === 'btnSyncDebugger') {
        this.callbacks.onToggleDebugger?.();
      } else if (target.id === 'btnToggleSnapGrid') {
        this.isSnapGridActive = this.callbacks.onToggleSnapGrid ? this.callbacks.onToggleSnapGrid() : !this.isSnapGridActive;
        target.classList.toggle('btn-accent-active', this.isSnapGridActive);
      }
    });

    document.getElementById('menuExportPNG')?.addEventListener('click', () => this.callbacks.onExportPNG?.());
    document.getElementById('menuExportSVG')?.addEventListener('click', () => this.callbacks.onExportSVG?.());
    document.getElementById('menuExportPDF')?.addEventListener('click', () => this.callbacks.onExportPDF?.());
    document.getElementById('menuExportMD')?.addEventListener('click', () => this.callbacks.onExportMarkdown?.());
    document.getElementById('menuExportJSON')?.addEventListener('click', () => this.callbacks.onExportJSON?.());
    document.getElementById('menuExportCSV')?.addEventListener('click', () => this.callbacks.onExportCSV?.());
    document.getElementById('menuImportJSON')?.addEventListener('click', () => this.callbacks.onImportJSON?.());

    // Contextual selection actions
    document.getElementById('ctxBtnDuplicate')?.addEventListener('click', () => this.callbacks.onDuplicateSelected?.());
    document.getElementById('ctxBtnGroup')?.addEventListener('click', () => this.callbacks.onGroupSelected?.());
    document.getElementById('ctxBtnUngroup')?.addEventListener('click', () => this.callbacks.onUngroupSelected?.());
    document.getElementById('ctxBtnAlignLeft')?.addEventListener('click', () => this.callbacks.onAlign?.('left'));
    document.getElementById('ctxBtnAlignCenter')?.addEventListener('click', () => this.callbacks.onAlign?.('center'));
    document.getElementById('ctxBtnAlignRight')?.addEventListener('click', () => this.callbacks.onAlign?.('right'));
    document.getElementById('ctxBtnDistributeH')?.addEventListener('click', () => this.callbacks.onDistribute?.('horizontal'));
    document.getElementById('ctxBtnBringFront')?.addEventListener('click', () => this.callbacks.onBringToFront?.());
    document.getElementById('ctxBtnSendBack')?.addEventListener('click', () => this.callbacks.onSendToBack?.());
    document.getElementById('ctxBtnLock')?.addEventListener('click', () => this.callbacks.onLockToggle?.());
    document.getElementById('ctxBtnComment')?.addEventListener('click', () => this.callbacks.onToggleComments?.());
    document.getElementById('ctxBtnTask')?.addEventListener('click', () => this.callbacks.onToggleTasks?.());
  }
}
