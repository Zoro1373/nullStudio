import type { CRDTStore } from '../store/crdt';
import type { AIAssistant, BoardSummaryResult, DuplicateGroup } from '../ai/assistant';
import type { TaskData } from '../types/canvas';
import { ExportImportManager } from '../utils/exportImport';
import { escapeHtml, sanitizeCssColor } from '../utils/sanitize';

export interface AiDrawerCallbacks {
  onShowToast: (msg: string, type?: 'info' | 'success' | 'danger') => void;
  onFocusCamera?: (x: number, y: number) => void;
  onGenerateWorkflow?: (prompt: string) => void;
}

export class AiDrawer {
  private store: CRDTStore;
  private assistant: AIAssistant;
  private callbacks: AiDrawerCallbacks;
  private isOpen: boolean = false;
  private lastTriggerEl: HTMLElement | null = null;
  private boundKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && this.isOpen) {
      this.toggle(false);
    }
  };

  private detectedDuplicates: DuplicateGroup[] = [];
  private extractedTasks: TaskData[] = [];

  constructor(store: CRDTStore, assistant: AIAssistant, callbacks: AiDrawerCallbacks) {
    this.store = store;
    this.assistant = assistant;
    this.callbacks = callbacks;
    this.render();
    window.addEventListener('keydown', this.boundKeyDown);
  }

  public toggle(open?: boolean): boolean {
    const nextOpen = open !== undefined ? open : !this.isOpen;
    if (nextOpen && !this.isOpen && document.activeElement instanceof HTMLElement) {
      this.lastTriggerEl = document.activeElement;
    }
    this.isOpen = nextOpen;
    const drawer = document.getElementById('aiAssistantDrawer');
    if (drawer) {
      drawer.classList.toggle('open', this.isOpen);
      drawer.setAttribute('aria-hidden', String(!this.isOpen));
      drawer.toggleAttribute('inert', !this.isOpen);
      if (this.isOpen) {
        drawer.querySelector<HTMLElement>('.ai-tab-btn.active, #btnCloseAiDrawer')?.focus();
      } else {
        this.lastTriggerEl?.focus();
        this.lastTriggerEl = null;
      }
    }
    return this.isOpen;
  }

  private render(): void {
    let drawer = document.getElementById('aiAssistantDrawer');
    if (!drawer) {
      drawer = document.createElement('aside');
      drawer.id = 'aiAssistantDrawer';
      drawer.className = 'ai-drawer';
      drawer.setAttribute('aria-label', 'Canvas Synthesis Drawer');
      drawer.setAttribute('aria-hidden', 'true');
      drawer.setAttribute('inert', '');
      document.body.appendChild(drawer);
    }

    drawer.innerHTML = `
      <div class="drawer-header">
        <div class="drawer-title">
          <h2 id="aiDrawerHeading">Canvas Synthesis (Heuristic)</h2>
        </div>
        <button type="button" id="btnCloseAiDrawer" class="btn-close-drawer" aria-label="Close synthesis drawer">&times;</button>
      </div>

      <div class="drawer-body">
        <div class="ai-tabs-nav" role="tablist" aria-label="Synthesis tools">
          <button type="button" id="tabBtnSummarizer" role="tab" aria-selected="true" aria-controls="aiTabSummarizer" class="ai-tab-btn active" data-tab="summarizer">Summarizer</button>
          <button type="button" id="tabBtnMindmap" role="tab" aria-selected="false" aria-controls="aiTabMindmap" class="ai-tab-btn" data-tab="mindmap">Mind Map</button>
          <button type="button" id="tabBtnClustering" role="tab" aria-selected="false" aria-controls="aiTabClustering" class="ai-tab-btn" data-tab="clustering">Cluster</button>
          <button type="button" id="tabBtnDuplicates" role="tab" aria-selected="false" aria-controls="aiTabDuplicates" class="ai-tab-btn" data-tab="duplicates">Duplicates</button>
          <button type="button" id="tabBtnTasks" role="tab" aria-selected="false" aria-controls="aiTabTasks" class="ai-tab-btn" data-tab="tasks">Tasks</button>
          <button type="button" id="tabBtnWorkflow" role="tab" aria-selected="false" aria-controls="aiTabWorkflow" class="ai-tab-btn" data-tab="workflow">Workflow</button>
        </div>

        <div id="aiTabSummarizer" role="tabpanel" aria-labelledby="tabBtnSummarizer" class="ai-tab-content active">
          <div class="ai-action-card">
            <h3>Rule-Based Board Summarizer</h3>
            <p class="text-muted">Inspects canvas nodes via server heuristics to produce structured highlights and tasks.</p>
            <div class="btn-group mt-3">
              <button type="button" id="btnAiSummarizeFull" class="btn-primary">Summarize Entire Board</button>
            </div>
          </div>
          <div id="aiSummaryOutput" class="ai-output-container mt-3" role="status" aria-live="polite" style="display:none;"></div>
        </div>

        <div id="aiTabMindmap" role="tabpanel" aria-labelledby="tabBtnMindmap" class="ai-tab-content">
          <div class="ai-action-card">
            <h3>Generate Mind Map</h3>
            <p class="text-muted">Enter a topic to place a radial branch layout with connected nodes on your canvas.</p>
            <div class="form-group mt-2">
              <label for="txtMindmapTopic" class="sr-only">Mind map topic</label>
              <input type="text" id="txtMindmapTopic" class="input-form" placeholder="Topic" aria-label="Mind map topic" value="Distributed Offline-First Architecture" />
            </div>
            <button type="button" id="btnAiGenerateMindmap" class="btn-primary w-100 mt-3">Generate Mind Map on Canvas</button>
          </div>
        </div>

        <div id="aiTabClustering" role="tabpanel" aria-labelledby="tabBtnClustering" class="ai-tab-content">
          <div class="ai-action-card">
            <h3>Heuristic Note Clustering</h3>
            <p class="text-muted">Groups sticky notes into color-coded columns via keyword &amp; server heuristics.</p>
            <button type="button" id="btnAiClusterNotes" class="btn-primary w-100 mt-3">Auto-Cluster Sticky Notes</button>
          </div>
          <div id="aiClusterOutput" class="ai-output-container mt-3" role="status" aria-live="polite" style="display:none;"></div>
        </div>

        <div id="aiTabDuplicates" role="tabpanel" aria-labelledby="tabBtnDuplicates" class="ai-tab-content">
          <div class="ai-action-card">
            <h3>Heuristic Duplicate Detection</h3>
            <p class="text-muted">Uses word-overlap similarity scoring to find near-duplicate notes with merge options.</p>
            <button type="button" id="btnAiScanDuplicates" class="btn-primary w-100 mt-3">Scan for Duplicate Notes</button>
          </div>
          <div id="aiDuplicatesOutput" class="ai-output-container mt-3" role="status" aria-live="polite" style="display:none;"></div>
        </div>

        <div id="aiTabTasks" role="tabpanel" aria-labelledby="tabBtnTasks" class="ai-tab-content">
          <div class="ai-action-card">
            <h3>Rule-Based Action Extractor</h3>
            <p class="text-muted">Detects action-verb keywords in sticky notes for review and approval onto canvas items.</p>
            <button type="button" id="btnAiExtractTasks" class="btn-primary w-100 mt-3">Extract Tasks from Board</button>
          </div>
          <div id="aiTasksOutput" class="ai-output-container mt-3" role="status" aria-live="polite" style="display:none;"></div>
        </div>

        <div id="aiTabWorkflow" role="tabpanel" aria-labelledby="tabBtnWorkflow" class="ai-tab-content">
          <div class="ai-action-card">
            <h3>Rule-Based Workflow Generator</h3>
            <p class="text-muted">Matches prompt keywords against server workflow patterns to place a connected DAG pipeline.</p>
            <div class="form-group mt-2">
              <label for="txtAiDrawerWorkflowPrompt" class="sr-only">Workflow description prompt</label>
              <textarea id="txtAiDrawerWorkflowPrompt" class="input-form" rows="3" aria-label="Workflow description prompt" placeholder="e.g. On webhook trigger, validate payload, and notify Slack"></textarea>
            </div>
            <button type="button" id="btnAiDrawerGenWorkflow" class="btn-primary w-100 mt-3">Generate Workflow on Canvas</button>
          </div>
        </div>
      </div>
    `;

    this.bindEvents(drawer);
  }

  private bindEvents(drawer: HTMLElement): void {
    drawer.querySelector('#btnCloseAiDrawer')?.addEventListener('click', () => {
      this.toggle(false);
    });

    drawer.querySelectorAll('.ai-tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        drawer.querySelectorAll('.ai-tab-btn').forEach((b) => {
          b.classList.remove('active');
          b.setAttribute('aria-selected', 'false');
        });
        drawer.querySelectorAll('.ai-tab-content').forEach((c) => c.classList.remove('active'));

        btn.classList.add('active');
        btn.setAttribute('aria-selected', 'true');
        const tab = btn.getAttribute('data-tab');
        const target = drawer.querySelector(`#aiTab${tab?.charAt(0).toUpperCase()}${tab?.slice(1)}`);
        if (target) target.classList.add('active');
      });
    });

    drawer.querySelector('#btnAiSummarizeFull')?.addEventListener('click', async () => {
      const output = drawer.querySelector('#aiSummaryOutput') as HTMLElement | null;
      if (output) {
        output.style.display = 'block';
        output.innerHTML = '<em>Analyzing board notes via server heuristic...</em>';
        const summary = await this.assistant.summarizeBoard(false);
        this.renderSummary(output, summary);
      }
    });

    drawer.querySelector('#btnAiGenerateMindmap')?.addEventListener('click', () => {
      const input = drawer.querySelector('#txtMindmapTopic') as HTMLInputElement | null;
      const topic = input ? input.value.trim() : 'Project Roadmap';
      const created = this.assistant.generateMindMap(topic || 'Project Roadmap');
      this.callbacks.onShowToast(`Generated mind map with ${created.length} nodes & connectors`, 'success');
      this.toggle(false);
    });

    drawer.querySelector('#btnAiDrawerGenWorkflow')?.addEventListener('click', () => {
      const input = drawer.querySelector('#txtAiDrawerWorkflowPrompt') as HTMLTextAreaElement | null;
      const prompt = input?.value.trim() || 'Webhook trigger -> Validate -> Notify team';
      this.callbacks.onGenerateWorkflow?.(prompt);
      this.toggle(false);
    });

    drawer.querySelector('#btnAiClusterNotes')?.addEventListener('click', async () => {
      const output = drawer.querySelector('#aiClusterOutput') as HTMLElement | null;
      if (output) {
        output.style.display = 'block';
        output.innerHTML = '<em>Clustering sticky notes...</em>';
        const clusters = await this.assistant.clusterStickyNotesAsync();
        if (clusters.length === 0) {
          output.innerHTML = '<p class="text-muted">Not enough sticky notes to cluster (add 2+ notes).</p>';
        } else {
          output.innerHTML = `
            <h5>Formed ${clusters.length} Semantic Clusters:</h5>
            ${clusters
              .map(
                (c) => `
              <div class="cluster-summary-badge" style="border-left: 4px solid ${escapeHtml(sanitizeCssColor(c.color, '#3b82f6'))}">
                <strong>${escapeHtml(c.name)}</strong>: ${c.elementIds.length} notes
              </div>
            `
              )
              .join('')}
          `;
          this.callbacks.onShowToast('Sticky notes organized into clusters', 'success');
        }
      }
    });

    drawer.querySelector('#btnAiScanDuplicates')?.addEventListener('click', () => {
      const duplicates = this.assistant.detectDuplicates();
      this.detectedDuplicates = duplicates;
      const output = drawer.querySelector('#aiDuplicatesOutput') as HTMLElement | null;
      if (output) {
        output.style.display = 'block';
        if (duplicates.length === 0) {
          output.innerHTML = '<p class="text-success py-2">Zero duplicates detected. All board notes are unique.</p>';
        } else {
          output.innerHTML = `
            <h5>Found ${duplicates.length} Near-Duplicate Notes:</h5>
            ${duplicates
              .map(
                (d, idx) => `
              <div class="duplicate-card">
                <div class="duplicate-score">Similarity: ${d.similarityScore}%</div>
                <div class="duplicate-pair">
                  <div><strong>Note A:</strong> ${escapeHtml(d.originalText)}</div>
                  <div class="mt-1"><strong>Note B:</strong> ${escapeHtml(d.duplicateText)}</div>
                </div>
                <div class="duplicate-actions mt-2">
                  <button class="btn-merge-duplicate" data-dup-index="${idx}">Combine Notes</button>
                </div>
              </div>
            `
              )
              .join('')}
          `;

          output.querySelectorAll('.btn-merge-duplicate').forEach((b) => {
            b.addEventListener('click', () => {
              const idx = parseInt(b.getAttribute('data-dup-index') || '0', 10);
              const dup = this.detectedDuplicates[idx];
              if (dup) {
                this.store.updateElementText(dup.originalId, dup.suggestedMerge);
                this.store.deleteElement(dup.duplicateId);
                this.callbacks.onShowToast('Combined duplicate notes into merged note', 'success');
                b.closest('.duplicate-card')?.remove();
              }
            });
          });
        }
      }
    });

    drawer.querySelector('#btnAiExtractTasks')?.addEventListener('click', () => {
      const tasks = this.assistant.extractActionItems();
      this.extractedTasks = tasks;
      const output = drawer.querySelector('#aiTasksOutput') as HTMLElement | null;
      if (output) {
        output.style.display = 'block';
        if (tasks.length === 0) {
          output.innerHTML = '<p class="text-muted">No explicit task keywords found in board notes.</p>';
        } else {
          output.innerHTML = `
            <h5>Extracted tasks (${tasks.length})</h5>
            ${tasks
              .map(
                (t) => `
              <div class="task-approval-card">
                <strong>${escapeHtml(t.title || 'Untitled Task')}</strong>
                <div class="task-meta-line">
                  <span>Priority: ${escapeHtml(t.priority)}</span> &bull; <span>Assignee: ${escapeHtml(t.assignee || 'Unassigned')}</span>
                </div>
              </div>
            `
              )
              .join('')}
            <button id="btnApproveAllTasks" class="btn-primary w-100 mt-2">Approve &amp; Apply to Canvas</button>
          `;

          output.querySelector('#btnApproveAllTasks')?.addEventListener('click', () => {
            const elements = Array.from(this.store.getAllElements().values()).filter(
              (e) => !e.deleted && e.type === 'sticky'
            );
            this.extractedTasks.forEach((t, i) => {
              if (elements[i]) {
                this.store.setElementTask(elements[i].id, t);
              }
            });
            this.callbacks.onShowToast(`Approved and assigned ${this.extractedTasks.length} tasks`, 'success');
            output.innerHTML = '<p class="text-success py-2">All tasks approved and active on canvas.</p>';
          });
        }
      }
    });
  }

  private renderSummary(container: HTMLElement, summary: BoardSummaryResult): void {
    const decisions = summary.keyDecisions || [];
    const actions = summary.actionItems || [];
    const risks = summary.risksAndBlockers || [];
    const nextSteps = summary.recommendedNextSteps || [];

    container.innerHTML = `
      <div class="summary-results-card">
        <h5>Executive Summary</h5>
        <p class="summary-lead">${escapeHtml(summary.executiveSummary)}</p>

        <h6 class="mt-3">Key Decisions</h6>
        <ul>${decisions.map((d) => `<li>${escapeHtml(d)}</li>`).join('')}</ul>

        <h6 class="mt-3">Action Items</h6>
        <ul>${actions.map((a) => `<li><strong>${escapeHtml(a.title)}</strong> (${escapeHtml(a.owner || 'Unassigned')}) [${escapeHtml(a.priority)}]</li>`).join('')}</ul>

        <h6 class="mt-3">Identified Risks</h6>
        <ul>${risks.map((r) => `<li>${escapeHtml(r)}</li>`).join('')}</ul>

        <h6 class="mt-3">Recommended Next Steps</h6>
        <ul>${nextSteps.map((s) => `<li>${escapeHtml(s)}</li>`).join('')}</ul>

        <div class="summary-export-actions mt-3">
          <button id="btnExportSummaryMd" class="btn-action-sm">Export Markdown</button>
          <button id="btnPrintSummary" class="btn-action-sm">Print / PDF</button>
        </div>
      </div>
    `;

    container.querySelector('#btnExportSummaryMd')?.addEventListener('click', () => {
      let md = `# Executive Board Summary\n\n${summary.executiveSummary}\n\n`;
      md += `## Key Decisions\n${decisions.map((d) => `- ${d}`).join('\n')}\n\n`;
      md += `## Action Items\n${actions.map((a) => `- **${a.title}** (${a.owner || 'Unassigned'}) [${a.priority}]`).join('\n')}\n\n`;
      md += `## Risks\n${risks.map((r) => `- ${r}`).join('\n')}\n\n`;
      md += `## Next Steps\n${nextSteps.map((s) => `- ${s}`).join('\n')}\n`;

      ExportImportManager.triggerDownload(md, `board_summary_${Date.now()}.md`, 'text/markdown');
      this.callbacks.onShowToast('Summary exported to Markdown', 'success');
    });

    container.querySelector('#btnPrintSummary')?.addEventListener('click', () => {
      window.print();
    });
  }
}
