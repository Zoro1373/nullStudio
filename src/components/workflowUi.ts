import type { DeadLetterItem } from '../types/canvas';
import { WorkflowEngine, WorkflowRunResult } from '../workflow/engine';
import { WorkflowGenerator, WorkflowTemplate } from '../workflow/generator';
import { AIAssistant } from '../ai/assistant';
import { TEMPLATES_GALLERY } from '../templates/gallery';
import { escapeHtml } from '../utils/sanitize';

export interface WorkflowUiCallbacks {
  onRunSimulation: (mode: 'dry-run' | 'live') => void;
  onToggleChaos: (enabled: boolean) => void;
  onReplayDlq: (dlqId: string) => Promise<boolean>;
  onGenerateTemplate: (templateKey: string) => void;
  onGenerateAiPrompt: (prompt: string, previewFirst: boolean) => void;
}

export class WorkflowUi {
  private engine: WorkflowEngine;
  private generator: WorkflowGenerator;
  private aiAssistant: AIAssistant | null = null;
  private callbacks: WorkflowUiCallbacks;
  private isDlqOpen: boolean = false;
  private isAiModalOpen: boolean = false;
  private isTemplatesModalOpen: boolean = false;
  private lastExecutionResult: WorkflowRunResult | null = null;

  constructor(
    engine: WorkflowEngine,
    generator: WorkflowGenerator,
    callbacks: WorkflowUiCallbacks,
    aiAssistant?: AIAssistant
  ) {
    this.engine = engine;
    this.generator = generator;
    this.callbacks = callbacks;
    this.aiAssistant = aiAssistant || null;
    this.render();
    this.setupListeners();
    this.updateDlqBadge();
  }

  public setAiAssistant(ai: AIAssistant): void {
    this.aiAssistant = ai;
  }

  public setExecutionResult(result: WorkflowRunResult): void {
    this.lastExecutionResult = result;
    this.renderExecutionMonitor();
  }

  public updateDlqBadge(): void {
    const list = this.engine.getDeadLetters();
    const unresolvedCount = list.filter((d) => !d.replayed).length;
    const badge = document.getElementById('dlqBadgeCount');
    const dlqBtn = document.getElementById('btnOpenDlq');

    if (badge) badge.textContent = `${unresolvedCount}`;
    if (dlqBtn) {
      dlqBtn.classList.toggle('has-errors', unresolvedCount > 0);
    }

    if (this.isDlqOpen) {
      this.renderDlqItems();
    }
  }

  public updateChaosButton(enabled: boolean): void {
    const btn = document.getElementById('btnToggleChaos');
    if (btn) {
      btn.textContent = enabled ? '💥 Chaos: ON' : '💥 Chaos: OFF';
      btn.classList.toggle('active', enabled);
    }
  }

  private render(): void {
    const workspace = document.getElementById('splitWorkspace');
    if (!workspace) return;

    let execBar = document.getElementById('workflowExecutionBar');
    if (!execBar) {
      execBar = document.createElement('div');
      execBar.id = 'workflowExecutionBar';
      execBar.className = 'workflow-execution-bar collapsed';
      execBar.setAttribute('aria-hidden', 'true');
      workspace.parentElement?.insertBefore(execBar, workspace);
    }

    execBar.innerHTML = `
      <div class="exec-bar-left">
        <button id="btnRunDryRun" class="btn-exec btn-dry-run hidden-feature" style="display:none;" hidden title="Simulate workflow without external side effects">
          <svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>
          <span>Dry-Run</span>
        </button>
        <button id="btnRunLive" class="btn-exec btn-live hidden-feature" style="display:none;" hidden title="Run live execution across canvas nodes with real backend dispatches">
          <svg viewBox="0 0 24 24" width="13" height="13" stroke="currentColor" fill="none" stroke-width="2"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon></svg>
          <span>Live Run</span>
        </button>
        <button id="btnToggleChaos" class="btn-exec btn-chaos hidden-feature" style="display:none;" hidden title="Inject transient timeouts/rate limits to test failure recovery">
          <span>💥 Chaos: OFF</span>
        </button>
        <div id="execMonitorStatus" class="exec-status-pill" style="display:none;"></div>
      </div>
      <div class="exec-bar-center">
        <button id="btnOpenTemplatesModal" class="btn-exec btn-templates" title="Open 13+ Studio Templates Gallery">
          <svg viewBox="0 0 24 24" width="13" height="13" stroke="currentColor" fill="none" stroke-width="2"><rect x="3" y="3" width="7" height="7"></rect><rect x="14" y="3" width="7" height="7"></rect><rect x="14" y="14" width="7" height="7"></rect><rect x="3" y="14" width="7" height="7"></rect></svg>
          <span>Templates Gallery</span>
        </button>
        <button id="btnOpenAiModal" class="btn-exec btn-ai hidden-feature" style="display:none;" hidden title="AI natural language workflow builder">
          <svg viewBox="0 0 24 24" width="13" height="13" stroke="currentColor" fill="none" stroke-width="2"><path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"></path></svg>
          <span>AI Generator</span>
        </button>
        <button id="btnOpenDlq" class="btn-exec btn-dlq hidden-feature" style="display:none;" hidden title="Dead-Letter Inbox: Inspect errors and replay failed steps">
          <svg viewBox="0 0 24 24" width="13" height="13" stroke="currentColor" fill="none" stroke-width="2"><polyline points="22 12 16 12 14 15 10 15 8 12 2 12"></polyline><path d="M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"></path></svg>
          <span>DLQ Inbox</span> <span id="dlqBadgeCount" class="dlq-count-badge">0</span>
        </button>
      </div>
      <div class="exec-bar-right">
        <button id="btnToggleSnapGrid" class="btn-exec-tool" title="Toggle Snap to Grid (20px)">
          <svg viewBox="0 0 24 24" width="13" height="13" stroke="currentColor" fill="none" stroke-width="2"><rect x="3" y="3" width="7" height="7"></rect><rect x="14" y="3" width="7" height="7"></rect><rect x="14" y="14" width="7" height="7"></rect><rect x="3" y="14" width="7" height="7"></rect></svg>
          <span>Grid</span>
        </button>
        <button id="btnSpawnStress" class="btn-exec-tool btn-spawner" title="Spawn 500 objects inside a single Yjs transaction">
          <span>⚡ 500</span>
        </button>
        <button id="btnSimulate1000Workers" class="btn-exec-tool btn-spawner" title="Simulate 1,000 concurrent active people working at 60 FPS">
          <span>👥 1000 Workers</span>
        </button>
        <button id="btnDualClientToggle" class="btn-exec-tool btn-dual-sub" title="In-Page Simulation for demo testing">
          <svg viewBox="0 0 24 24" width="13" height="13" stroke="currentColor" fill="none" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"></rect><line x1="12" y1="3" x2="12" y2="21"></line></svg>
          <span>Dual View</span>
        </button>
        <button id="btnSyncDebugger" class="btn-exec-tool" title="Open CRDT Sync & Conflict Debugger">
          <svg viewBox="0 0 24 24" width="13" height="13" stroke="currentColor" fill="none" stroke-width="2"><path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67"></path></svg>
          <span>Sync</span>
        </button>
      </div>
    `;

    // Dead-Letter Inbox Drawer
    let dlqDrawer = document.getElementById('dlqDrawer');
    if (!dlqDrawer) {
      dlqDrawer = document.createElement('div');
      dlqDrawer.id = 'dlqDrawer';
      dlqDrawer.className = 'dlq-drawer';
      document.body.appendChild(dlqDrawer);
    }

    dlqDrawer.innerHTML = `
      <div class="dlq-drawer-header">
        <div class="dlq-header-title">
          <svg viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" fill="none" stroke-width="2">
            <polyline points="22 12 16 12 14 15 10 15 8 12 2 12"></polyline>
            <path d="M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"></path>
          </svg>
          <h3>Dead-Letter Inbox</h3>
        </div>
        <div class="dlq-header-actions">
          <button id="btnClearDlq" class="btn-text-sm" title="Clear resolved items">Clear All</button>
          <button id="btnCloseDlq" class="btn-close-drawer">&times;</button>
        </div>
      </div>
      <div class="dlq-drawer-body" id="dlqItemsContainer"></div>
    `;

    // AI Generator Modal
    let aiModal = document.getElementById('aiWorkflowModal');
    if (!aiModal) {
      aiModal = document.createElement('div');
      aiModal.id = 'aiWorkflowModal';
      aiModal.className = 'ai-modal-overlay';
      aiModal.style.display = 'none';
      document.body.appendChild(aiModal);
    }

    aiModal.innerHTML = `
      <div class="ai-modal-card">
        <div class="ai-modal-header">
          <div class="ai-title">
            <span class="ai-sparkle">✨</span>
            <h3>Natural-Language Workflow Builder</h3>
          </div>
          <button id="btnCloseAiModal" class="btn-close-drawer">&times;</button>
        </div>
        <div class="ai-modal-body">
          <p class="ai-subtitle">Describe any business or DevOps automation to generate connected visual nodes on your canvas:</p>
          <textarea id="aiPromptInput" class="ai-prompt-area" rows="3" placeholder="e.g. When an order is placed, check inventory, authorize payment via Stripe, and send Slack alert..."></textarea>
          
          <div class="ai-modal-options mt-2">
            <label class="checkbox-label">
              <input type="checkbox" id="chkAiPreview" checked />
              <span>Preview & Confirm before inserting onto canvas</span>
            </label>
          </div>

          <div class="ai-presets-group mt-3">
            <span class="preset-label">Quick Prompts:</span>
            <button class="preset-chip" data-prompt="Customer onboarding pipeline with welcome email and Slack announcement">🚀 Customer Onboarding</button>
            <button class="preset-chip" data-prompt="Online food delivery workflow with courier dispatch and GPS tracking">🍕 Food Delivery</button>
            <button class="preset-chip" data-prompt="Incident alert escalation with PagerDuty SMS and Jira ticket">🚨 Datadog Incident Alert</button>
            <button class="preset-chip" data-prompt="Payment processing with invoice PDF generation and tax receipt">💳 Payment & Receipts</button>
          </div>

          <div id="aiPreviewContainer" class="ai-preview-box" style="display:none;"></div>

          <div class="ai-modal-footer mt-3">
            <button id="btnSubmitAiGenerate" class="btn-primary w-100">Generate Connected Workflow</button>
          </div>
        </div>
      </div>
    `;

    // Templates Gallery Modal
    let tplModal = document.getElementById('templatesGalleryModal');
    if (!tplModal) {
      tplModal = document.createElement('div');
      tplModal.id = 'templatesGalleryModal';
      tplModal.className = 'ai-modal-overlay';
      tplModal.style.display = 'none';
      document.body.appendChild(tplModal);
    }

    this.renderTemplatesModalContent(tplModal);
  }

  private renderTemplatesModalContent(container: HTMLElement): void {
    const list = Object.entries(TEMPLATES_GALLERY);
    container.innerHTML = `
      <div class="ai-modal-card templates-card">
        <div class="ai-modal-header">
          <div class="ai-title">
            <span class="ai-sparkle">🎨</span>
            <h3>Studio Templates Gallery (${list.length})</h3>
          </div>
          <button id="btnCloseTemplatesModal" class="btn-close-drawer">&times;</button>
        </div>
        <div class="ai-modal-body">
          <p class="ai-subtitle">Insert pre-built diagram and workflow templates non-destructively onto your canvas:</p>
          <div class="templates-grid">
            ${list
              .map(
                ([key, tpl]) => {
                  const safeKey = escapeHtml(key);
                  return `
              <div class="template-grid-item" data-template-key="${safeKey}">
                <div class="template-card-header">
                  <span class="template-category-badge">${escapeHtml(tpl.category || 'General')}</span>
                  <span class="template-nodes-count">${tpl.nodes.length} nodes</span>
                </div>
                <h4 class="template-title">${escapeHtml(tpl.title)}</h4>
                <p class="template-desc">${escapeHtml(tpl.description)}</p>
                <button class="btn-insert-template" data-template-key="${safeKey}">Insert Template</button>
              </div>
            `;
                }
              )
              .join('')}
          </div>
        </div>
      </div>
    `;

    container.querySelector('#btnCloseTemplatesModal')?.addEventListener('click', () => {
      this.toggleTemplatesModal(false);
    });

    container.querySelectorAll('.btn-insert-template').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.getAttribute('data-template-key');
        if (key) {
          this.callbacks.onGenerateTemplate(key);
          this.toggleTemplatesModal(false);
        }
      });
    });
  }

  private renderExecutionMonitor(): void {
    const statusEl = document.getElementById('execMonitorStatus');
    if (!statusEl || !this.lastExecutionResult) return;

    const res = this.lastExecutionResult;
    statusEl.style.display = 'inline-flex';
    statusEl.className = `exec-status-pill ${res.success ? 'status-success' : 'status-failed'}`;
    statusEl.innerHTML = `
      <span>${res.success ? '✓' : '⚠'} ${res.mode.toUpperCase()}: ${res.stepsCompleted}/${res.totalSteps} steps (${res.durationMs}ms)</span>
    `;
  }

  private setupListeners(): void {
    document.getElementById('btnRunDryRun')?.addEventListener('click', () => {
      this.callbacks.onRunSimulation('dry-run');
    });

    document.getElementById('btnRunLive')?.addEventListener('click', () => {
      this.callbacks.onRunSimulation('live');
    });

    document.getElementById('btnToggleChaos')?.addEventListener('click', () => {
      const active = this.engine.toggleChaos();
      this.updateChaosButton(active);
      this.callbacks.onToggleChaos(active);
    });

    document.getElementById('btnOpenDlq')?.addEventListener('click', () => {
      this.toggleDlq(true);
    });

    document.getElementById('btnCloseDlq')?.addEventListener('click', () => {
      this.toggleDlq(false);
    });

    document.getElementById('btnClearDlq')?.addEventListener('click', () => {
      this.engine.clearDlq();
      this.updateDlqBadge();
    });

    document.getElementById('btnOpenAiModal')?.addEventListener('click', () => {
      this.toggleAiModal(true);
    });

    document.getElementById('btnCloseAiModal')?.addEventListener('click', () => {
      this.toggleAiModal(false);
    });

    document.getElementById('btnOpenTemplatesModal')?.addEventListener('click', () => {
      this.toggleTemplatesModal(true);
    });

    // Preset Prompt chips
    document.querySelectorAll('.preset-chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        const prompt = btn.getAttribute('data-prompt') || '';
        const txt = document.getElementById('aiPromptInput') as HTMLTextAreaElement;
        if (txt) txt.value = prompt;
      });
    });

    document.getElementById('btnSubmitAiGenerate')?.addEventListener('click', async () => {
      const promptEl = document.getElementById('aiPromptInput') as HTMLTextAreaElement;
      const text = promptEl ? promptEl.value.trim() : '';
      const previewChk = document.getElementById('chkAiPreview') as HTMLInputElement;
      const shouldPreview = previewChk ? previewChk.checked : true;

      if (shouldPreview && this.aiAssistant) {
        const previewContainer = document.getElementById('aiPreviewContainer');
        if (previewContainer) {
          previewContainer.style.display = 'block';
          previewContainer.innerHTML = '<em>Generating AI workflow preview...</em>';
          const tpl = await this.aiAssistant.generateWorkflowFromAI(text || 'Customer Onboarding');
          previewContainer.innerHTML = `
            <strong>Preview: ${escapeHtml(tpl.title)}</strong>
            <p>${escapeHtml(tpl.description)}</p>
            <ul>${tpl.nodes.map((n) => `<li>${escapeHtml(n.title)}</li>`).join('')}</ul>
            <button id="btnConfirmAiInsert" class="btn-success-sm mt-2">Confirm & Place on Canvas</button>
          `;
          document.getElementById('btnConfirmAiInsert')?.addEventListener('click', () => {
            this.callbacks.onGenerateAiPrompt(text || 'Customer Onboarding', false);
            this.toggleAiModal(false);
          });
          return;
        }
      }

      this.callbacks.onGenerateAiPrompt(text || 'Customer Onboarding', false);
      this.toggleAiModal(false);
    });
  }

  private toggleDlq(open: boolean): void {
    this.isDlqOpen = open;
    const drawer = document.getElementById('dlqDrawer');
    if (drawer) {
      drawer.classList.toggle('open', open);
      if (open) this.renderDlqItems();
    }
  }

  private toggleAiModal(open: boolean): void {
    this.isAiModalOpen = open;
    const modal = document.getElementById('aiWorkflowModal');
    if (modal) {
      modal.style.display = open ? 'flex' : 'none';
      if (open) {
        const input = document.getElementById('aiPromptInput') as HTMLTextAreaElement;
        if (input) input.focus();
      }
    }
  }

  private toggleTemplatesModal(open: boolean): void {
    this.isTemplatesModalOpen = open;
    const modal = document.getElementById('templatesGalleryModal');
    if (modal) {
      modal.style.display = open ? 'flex' : 'none';
    }
  }

  private renderDlqItems(): void {
    const container = document.getElementById('dlqItemsContainer');
    if (!container) return;

    const list = this.engine.getDeadLetters();
    if (list.length === 0) {
      container.innerHTML = `
        <div class="dlq-empty-state">
          <svg viewBox="0 0 24 24" width="32" height="32" stroke="currentColor" fill="none" stroke-width="1.5">
            <polyline points="20 6 9 17 4 12"></polyline>
          </svg>
          <p>Inbox is clear! No failed executions.</p>
        </div>
      `;
      return;
    }

    container.innerHTML = list
      .map(
        (item) => `
        <div class="dlq-card ${item.replayed ? 'replayed' : 'active-error'}">
          <div class="dlq-card-header">
            <span class="dlq-status-badge ${item.replayed ? 'badge-resolved' : 'badge-failed'}">
              ${item.replayed ? '✓ Replayed' : '⚠ Failed Step'}
            </span>
            <span class="dlq-timestamp">${new Date(item.timestamp).toLocaleTimeString()}</span>
          </div>
          <div class="dlq-card-title">${escapeHtml(item.nodeName)}</div>
          <div class="dlq-error-box">
            <code>${escapeHtml(item.error)}</code>
          </div>
          <div class="dlq-payload-box">
            <span class="dlq-payload-label">Idempotency Key: ${escapeHtml(item.idempotencyKey || item.runId)}</span>
            <pre>${escapeHtml(JSON.stringify(item.payload, null, 2) ?? '')}</pre>
          </div>
          <div class="dlq-card-footer">
            <span class="text-dim">Retries: ${item.retryCount || 0}</span>
            <button class="btn-replay-step" data-dlq-id="${escapeHtml(item.id)}" ${item.replayed ? 'disabled' : ''}>
              ${item.replayed ? 'Replay Completed' : '↺ Replay Step (Live Action)'}
            </button>
          </div>
        </div>
      `
      )
      .join('');

    container.querySelectorAll('.btn-replay-step').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const dlqId = btn.getAttribute('data-dlq-id');
        if (dlqId) {
          btn.textContent = 'Replaying...';
          const ok = await this.callbacks.onReplayDlq(dlqId);
          this.updateDlqBadge();
        }
      });
    });
  }
}
