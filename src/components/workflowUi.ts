import * as React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { DeadLetterItem } from '../types/canvas';
import { WorkflowEngine, WorkflowRunResult } from '../workflow/engine';
import { WorkflowGenerator } from '../workflow/generator';
import { AIAssistant } from '../ai/assistant';
import { TEMPLATES_GALLERY } from '../templates/gallery';
import { escapeHtml } from '../utils/sanitize';
import { WorkflowMenubarRow, toolbarBridge } from './TopToolbars';

export interface WorkflowUiCallbacks {
  onRunSimulation: (mode: 'dry-run' | 'live') => void;
  onToggleChaos: (enabled: boolean) => void;
  onReplayDlq: (dlqId: string) => Promise<boolean>;
  onGenerateTemplate: (templateKey: string) => void;
  onGenerateAiPrompt: (prompt: string, previewFirst: boolean) => void;
}

export class WorkflowUi {
  private engine: WorkflowEngine;
  private aiAssistant: AIAssistant | null = null;
  private callbacks: WorkflowUiCallbacks;
  private isDlqOpen: boolean = false;
  private isAiModalOpen: boolean = false;
  private isTemplatesModalOpen: boolean = false;
  private execBarRoot: Root | null = null;
  private lastDlqTriggerEl: HTMLElement | null = null;
  private lastModalTriggerEl: HTMLElement | null = null;
  private boundKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      if (this.isAiModalOpen) {
        this.toggleAiModal(false);
      } else if (this.isTemplatesModalOpen) {
        this.toggleTemplatesModal(false);
      } else if (this.isDlqOpen) {
        this.toggleDlq(false);
      }
      return;
    }
    if (e.key !== 'Tab') return;
    const activeModalId = this.isAiModalOpen
      ? 'aiWorkflowModal'
      : this.isTemplatesModalOpen
        ? 'templatesGalleryModal'
        : null;
    if (!activeModalId) return;
    const modal = document.getElementById(activeModalId);
    if (!modal) return;
    const focusables = Array.from(
      modal.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'
      )
    );
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  constructor(
    engine: WorkflowEngine,
    _generator: WorkflowGenerator,
    callbacks: WorkflowUiCallbacks,
    aiAssistant?: AIAssistant
  ) {
    this.engine = engine;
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
    toolbarBridge.setState({
      lastExecutionResult: result,
      liveRunActive: result.mode === 'live'
    });
  }

  public updateDlqBadge(): void {
    const list = this.engine.getDeadLetters();
    const unresolvedCount = list.filter((d) => !d.replayed).length;
    toolbarBridge.setState({ dlqCount: unresolvedCount });

    if (this.isDlqOpen) {
      this.renderDlqItems();
    }
  }

  public updateChaosButton(enabled: boolean): void {
    toolbarBridge.setState({ chaosEnabled: enabled });
  }

  public destroy(): void {
    window.removeEventListener('keydown', this.boundKeyDown);
    if (this.execBarRoot) {
      this.execBarRoot.unmount();
      this.execBarRoot = null;
    }
    toolbarBridge.setState({
      workflowCallbacks: null,
      lastExecutionResult: null,
      chaosEnabled: this.engine.isChaosEnabled()
    });
    document.getElementById('workflowExecutionBar')?.remove();
    document.getElementById('dlqDrawer')?.remove();
    document.getElementById('aiWorkflowModal')?.remove();
    document.getElementById('templatesGalleryModal')?.remove();
  }

  private render(): void {
    const workspace = document.getElementById('splitWorkspace');
    if (!workspace) return;

    let execBar = document.getElementById('workflowExecutionBar');
    if (!execBar) {
      execBar = document.createElement('div');
      execBar.id = 'workflowExecutionBar';
      execBar.className = 'workflow-execution-bar';
      workspace.parentElement?.insertBefore(execBar, workspace);
    }

    toolbarBridge.setState({
      chaosEnabled: this.engine.isChaosEnabled(),
      workflowCallbacks: {
        onRunSimulation: (mode) => this.callbacks.onRunSimulation(mode),
        onToggleChaos: () => {
          const active = this.engine.toggleChaos();
          this.updateChaosButton(active);
          this.callbacks.onToggleChaos(active);
          return active;
        },
        onOpenTemplates: () => this.toggleTemplatesModal(true),
        onOpenBuilder: () => this.toggleAiModal(true),
        onOpenDlq: () => this.toggleDlq(true)
      }
    });

    if (!this.execBarRoot) {
      this.execBarRoot = createRoot(execBar);
    }
    this.execBarRoot.render(React.createElement(WorkflowMenubarRow));

    // Dead-Letter Inbox Drawer
    let dlqDrawer = document.getElementById('dlqDrawer');
    if (!dlqDrawer) {
      dlqDrawer = document.createElement('aside');
      dlqDrawer.id = 'dlqDrawer';
      dlqDrawer.className = 'dlq-drawer';
      dlqDrawer.setAttribute('aria-label', 'Dead-Letter Inbox Drawer');
      dlqDrawer.setAttribute('aria-hidden', 'true');
      dlqDrawer.setAttribute('inert', '');
      document.body.appendChild(dlqDrawer);
    }

    dlqDrawer.innerHTML = `
      <div class="dlq-drawer-header">
        <div class="dlq-header-title">
          <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" fill="none" stroke-width="2">
            <polyline points="22 12 16 12 14 15 10 15 8 12 2 12"></polyline>
            <path d="M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"></path>
          </svg>
          <h2>Dead-Letter Inbox</h2>
        </div>
        <div class="dlq-header-actions">
          <button type="button" id="btnClearDlq" class="btn-text-sm" title="Clear all dead-letter items">Clear All</button>
          <button type="button" id="btnCloseDlq" class="btn-close-drawer" aria-label="Close dead-letter inbox">&times;</button>
        </div>
      </div>
      <div class="dlq-drawer-body" id="dlqItemsContainer"></div>
    `;

    // Heuristic Workflow Builder Modal
    let aiModal = document.getElementById('aiWorkflowModal');
    if (!aiModal) {
      aiModal = document.createElement('div');
      aiModal.id = 'aiWorkflowModal';
      aiModal.className = 'ai-modal-overlay';
      aiModal.setAttribute('role', 'presentation');
      aiModal.style.display = 'none';
      document.body.appendChild(aiModal);
    }

    aiModal.innerHTML = `
      <div class="ai-modal-card" role="dialog" aria-modal="true" aria-labelledby="aiWorkflowModalTitle">
        <div class="ai-modal-header">
          <div class="ai-title">
            <h2 id="aiWorkflowModalTitle">Rule-Based Workflow Builder</h2>
          </div>
          <button type="button" id="btnCloseAiModal" class="btn-close-drawer" aria-label="Close workflow builder modal">&times;</button>
        </div>
        <div class="ai-modal-body">
          <p class="ai-subtitle">Describe steps to generate a heuristic DAG template of connected nodes on your canvas:</p>
          <label for="aiPromptInput" class="sr-only">Workflow step prompt</label>
          <textarea id="aiPromptInput" class="ai-prompt-area" rows="3" aria-label="Workflow step prompt" placeholder="e.g. Customer onboarding pipeline with validation and Slack webhook"></textarea>

          <div class="ai-modal-options mt-2">
            <label class="checkbox-label">
              <input type="checkbox" id="chkAiPreview" checked />
              <span>Preview &amp; Confirm before inserting onto canvas</span>
            </label>
          </div>

          <div class="ai-presets-group mt-3">
            <span class="preset-label">Quick Prompts:</span>
            <button type="button" class="preset-chip" data-prompt="Customer onboarding pipeline with welcome email and Slack announcement">Customer Onboarding</button>
            <button type="button" class="preset-chip" data-prompt="Online food delivery workflow with courier dispatch and GPS tracking">Food Delivery</button>
            <button type="button" class="preset-chip" data-prompt="Incident alert escalation with PagerDuty SMS and Jira ticket">Datadog Incident Alert</button>
            <button type="button" class="preset-chip" data-prompt="Payment processing with invoice PDF generation and tax receipt">Payment &amp; Receipts</button>
          </div>

          <div id="aiPreviewContainer" class="ai-preview-box" role="status" aria-live="polite" style="display:none;"></div>

          <div class="ai-modal-footer mt-3">
            <button type="button" id="btnSubmitAiGenerate" class="btn-primary w-100">Generate Connected Workflow</button>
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
      tplModal.setAttribute('role', 'presentation');
      tplModal.style.display = 'none';
      document.body.appendChild(tplModal);
    }

    this.renderTemplatesModalContent(tplModal);
  }

  private renderTemplatesModalContent(container: HTMLElement): void {
    const list = Object.entries(TEMPLATES_GALLERY);
    container.innerHTML = `
      <div class="ai-modal-card templates-card" role="dialog" aria-modal="true" aria-labelledby="templatesGalleryTitle">
        <div class="ai-modal-header">
          <div class="ai-title">
            <h2 id="templatesGalleryTitle">Studio Templates Gallery (${list.length})</h2>
          </div>
          <button type="button" id="btnCloseTemplatesModal" class="btn-close-drawer" aria-label="Close templates gallery">&times;</button>
        </div>
        <div class="ai-modal-body">
          <p class="ai-subtitle">Insert pre-built diagram and workflow templates non-destructively onto your canvas:</p>
          <div class="templates-grid">
            ${list
              .map(([key, tpl]) => {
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
              })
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

  private setupListeners(): void {
    window.addEventListener('keydown', this.boundKeyDown);
    document.getElementById('btnCloseDlq')?.addEventListener('click', () => {
      this.toggleDlq(false);
    });

    document.getElementById('btnClearDlq')?.addEventListener('click', () => {
      this.engine.clearDlq();
      this.updateDlqBadge();
    });

    document.getElementById('btnCloseAiModal')?.addEventListener('click', () => {
      this.toggleAiModal(false);
    });

    document.querySelectorAll('.preset-chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        const prompt = btn.getAttribute('data-prompt') || '';
        const txt = document.getElementById('aiPromptInput') as HTMLTextAreaElement | null;
        if (txt) txt.value = prompt;
      });
    });

    document.getElementById('btnSubmitAiGenerate')?.addEventListener('click', async () => {
      const promptEl = document.getElementById('aiPromptInput') as HTMLTextAreaElement | null;
      const text = promptEl ? promptEl.value.trim() : '';
      const previewChk = document.getElementById('chkAiPreview') as HTMLInputElement | null;
      const shouldPreview = previewChk ? previewChk.checked : true;

      if (shouldPreview && this.aiAssistant) {
        const previewContainer = document.getElementById('aiPreviewContainer');
        if (previewContainer) {
          previewContainer.style.display = 'block';
          previewContainer.innerHTML = '<em>Generating heuristic workflow preview...</em>';
          const tpl = await this.aiAssistant.generateWorkflowFromAI(text || 'Customer Onboarding');
          previewContainer.innerHTML = `
            <strong>Preview: ${escapeHtml(tpl.title)}</strong>
            <p>${escapeHtml(tpl.description)}</p>
            <ul>${tpl.nodes.map((n) => `<li>${escapeHtml(n.title)}</li>`).join('')}</ul>
            <button id="btnConfirmAiInsert" class="btn-success-sm mt-2">Confirm &amp; Place on Canvas</button>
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

  public toggleDlq(open: boolean): void {
    if (open && !this.isDlqOpen && document.activeElement instanceof HTMLElement) {
      this.lastDlqTriggerEl = document.activeElement;
    }
    this.isDlqOpen = open;
    const drawer = document.getElementById('dlqDrawer');
    if (drawer) {
      drawer.classList.toggle('open', open);
      drawer.setAttribute('aria-hidden', String(!open));
      drawer.toggleAttribute('inert', !open);
      if (open) {
        this.renderDlqItems();
        drawer.querySelector<HTMLElement>('#btnCloseDlq')?.focus();
      } else {
        this.lastDlqTriggerEl?.focus();
        this.lastDlqTriggerEl = null;
      }
    }
  }

  public toggleAiModal(open: boolean): void {
    if (open && !this.isAiModalOpen && document.activeElement instanceof HTMLElement) {
      this.lastModalTriggerEl = document.activeElement;
    }
    this.isAiModalOpen = open;
    const modal = document.getElementById('aiWorkflowModal');
    if (modal) {
      modal.style.display = open ? 'flex' : 'none';
      if (open) {
        const input = document.getElementById('aiPromptInput') as HTMLTextAreaElement | null;
        if (input) input.focus();
      } else {
        this.lastModalTriggerEl?.focus();
        this.lastModalTriggerEl = null;
      }
    }
  }

  public toggleTemplatesModal(open: boolean): void {
    if (open && !this.isTemplatesModalOpen && document.activeElement instanceof HTMLElement) {
      this.lastModalTriggerEl = document.activeElement;
    }
    this.isTemplatesModalOpen = open;
    const modal = document.getElementById('templatesGalleryModal');
    if (modal) {
      modal.style.display = open ? 'flex' : 'none';
      if (open) {
        modal.querySelector<HTMLElement>('#btnCloseTemplatesModal')?.focus();
      } else {
        this.lastModalTriggerEl?.focus();
        this.lastModalTriggerEl = null;
      }
    }
  }

  private renderDlqItems(): void {
    const container = document.getElementById('dlqItemsContainer');
    if (!container) return;

    const list: DeadLetterItem[] = this.engine.getDeadLetters();
    if (list.length === 0) {
      container.innerHTML = `
        <div class="dlq-empty-state">
          <svg viewBox="0 0 24 24" width="32" height="32" stroke="currentColor" fill="none" stroke-width="1.5">
            <polyline points="20 6 9 17 4 12"></polyline>
          </svg>
          <p>Inbox is clear. No failed executions.</p>
        </div>
      `;
      return;
    }

    container.innerHTML = list
      .map((item) => {
        const safeId = escapeHtml(item.id);
        return `
        <div class="dlq-card ${item.replayed ? 'replayed' : 'active-error'}">
          <div class="dlq-card-header">
            <span class="dlq-status-badge ${item.replayed ? 'badge-resolved' : 'badge-failed'}">
              ${item.replayed ? 'Replayed' : 'Failed step'}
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
            <div style="display:flex;align-items:center;gap:6px;">
              <button class="btn-text-sm btn-dismiss-dlq" data-dlq-id="${safeId}" title="Dismiss dead-letter entry">Dismiss</button>
              <button class="btn-replay-step" data-dlq-id="${safeId}" ${item.replayed ? 'disabled' : ''}>
                ${item.replayed ? 'Replay completed' : 'Replay step'}
              </button>
            </div>
          </div>
        </div>
      `;
      })
      .join('');

    container.querySelectorAll('.btn-replay-step').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const dlqId = btn.getAttribute('data-dlq-id');
        if (dlqId) {
          btn.textContent = 'Replaying...';
          await this.callbacks.onReplayDlq(dlqId);
          this.updateDlqBadge();
        }
      });
    });

    container.querySelectorAll('.btn-dismiss-dlq').forEach((btn) => {
      btn.addEventListener('click', () => {
        const dlqId = btn.getAttribute('data-dlq-id');
        if (dlqId && this.engine.dismissDeadLetter(dlqId)) {
          this.updateDlqBadge();
        }
      });
    });
  }
}
