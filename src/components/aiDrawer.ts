import type { CRDTStore } from '../store/crdt';
import type { AIAssistant, BoardSummaryResult, DuplicateGroup } from '../ai/assistant';
import type { TaskData } from '../types/canvas';
import { ExportImportManager } from '../utils/exportImport';
import { escapeHtml } from '../utils/sanitize';

export interface AiDrawerCallbacks {
  onShowToast: (msg: string, type?: 'info' | 'success' | 'danger') => void;
  onFocusCamera?: (x: number, y: number) => void;
}

export class AiDrawer {
  private store: CRDTStore;
  private assistant: AIAssistant;
  private callbacks: AiDrawerCallbacks;
  private isOpen: boolean = false;

  private currentSummary: BoardSummaryResult | null = null;
  private detectedDuplicates: DuplicateGroup[] = [];
  private extractedTasks: TaskData[] = [];

  constructor(store: CRDTStore, assistant: AIAssistant, callbacks: AiDrawerCallbacks) {
    this.store = store;
    this.assistant = assistant;
    this.callbacks = callbacks;
    this.render();
  }

  public toggle(open?: boolean): boolean {
    this.isOpen = open !== undefined ? open : !this.isOpen;
    const drawer = document.getElementById('aiAssistantDrawer');
    if (drawer) {
      drawer.classList.toggle('open', this.isOpen);
    }
    return this.isOpen;
  }

  private render(): void {
    let drawer = document.getElementById('aiAssistantDrawer');
    if (!drawer) {
      drawer = document.createElement('div');
      drawer.id = 'aiAssistantDrawer';
      drawer.className = 'ai-drawer';
      document.body.appendChild(drawer);
    }

    drawer.innerHTML = `
      <div class="drawer-header">
        <div class="drawer-title">
          <span class="ai-sparkle">✨</span>
          <h3>AI Canvas Intelligence</h3>
        </div>
        <button id="btnCloseAiDrawer" class="btn-close-drawer">&times;</button>
      </div>

      <div class="drawer-body">
        <!-- Tab Navigation -->
        <div class="ai-tabs-nav">
          <button class="ai-tab-btn active" data-tab="summarizer">Summarizer</button>
          <button class="ai-tab-btn" data-tab="mindmap">Mind Map</button>
          <button class="ai-tab-btn" data-tab="clustering">Cluster</button>
          <button class="ai-tab-btn" data-tab="duplicates">Duplicates</button>
          <button class="ai-tab-btn" data-tab="tasks">Tasks</button>
        </div>

        <!-- Tab 1: Board Summarizer -->
        <div id="aiTabSummarizer" class="ai-tab-content active">
          <div class="ai-action-card">
            <h4>Executive Board Summarizer</h4>
            <p class="text-muted">Analyzes canvas content, key discussion threads, decisions, risks, and next steps.</p>
            <div class="btn-group mt-3">
              <button id="btnAiSummarizeFull" class="btn-primary">Summarize Entire Board</button>
            </div>
          </div>
          <div id="aiSummaryOutput" class="ai-output-container mt-3" style="display:none;"></div>
        </div>

        <!-- Tab 2: Mind Map Generator -->
        <div id="aiTabMindmap" class="ai-tab-content">
          <div class="ai-action-card">
            <h4>Generate Mind Map</h4>
            <p class="text-muted">Enter any topic or problem to generate a structured mind map with auto-positioned connectors.</p>
            <div class="form-group mt-2">
              <input type="text" id="txtMindmapTopic" class="input-form" placeholder="e.g. AI-Powered Healthcare Application" value="Distributed Offline-First Architecture" />
            </div>
            <button id="btnAiGenerateMindmap" class="btn-primary w-100 mt-3">Generate Mind Map on Canvas</button>
          </div>
        </div>

        <!-- Tab 3: Semantic Clustering -->
        <div id="aiTabClustering" class="ai-tab-content">
          <div class="ai-action-card">
            <h4>Smart Semantic Clustering</h4>
            <p class="text-muted">Analyzes sticky notes, detects semantic similarity, assigns categories, and color-codes clusters on canvas.</p>
            <button id="btnAiClusterNotes" class="btn-primary w-100 mt-3">Auto-Cluster Sticky Notes</button>
          </div>
          <div id="aiClusterOutput" class="ai-output-container mt-3" style="display:none;"></div>
        </div>

        <!-- Tab 4: Duplicate Detection -->
        <div id="aiTabDuplicates" class="ai-tab-content">
          <div class="ai-action-card">
            <h4>AI Duplicate Detection</h4>
            <p class="text-muted">Scans for repeated or near-duplicate ideas. Shows similarity scores with merge suggestions.</p>
            <button id="btnAiScanDuplicates" class="btn-primary w-100 mt-3">Scan for Duplicate Notes</button>
          </div>
          <div id="aiDuplicatesOutput" class="ai-output-container mt-3" style="display:none;"></div>
        </div>

        <!-- Tab 5: Action Item Extractor -->
        <div id="aiTabTasks" class="ai-tab-content">
          <div class="ai-action-card">
            <h4>Extract Action Items</h4>
            <p class="text-muted">Pulls actionable tasks from sticky notes. Review and approve before applying to canvas.</p>
            <button id="btnAiExtractTasks" class="btn-primary w-100 mt-3">Extract Tasks from Board</button>
          </div>
          <div id="aiTasksOutput" class="ai-output-container mt-3" style="display:none;"></div>
        </div>
      </div>
    `;

    this.bindEvents(drawer);
  }

  private bindEvents(drawer: HTMLElement): void {
    drawer.querySelector('#btnCloseAiDrawer')?.addEventListener('click', () => {
      this.toggle(false);
    });

    // Tab switching
    drawer.querySelectorAll('.ai-tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        drawer.querySelectorAll('.ai-tab-btn').forEach((b) => b.classList.remove('active'));
        drawer.querySelectorAll('.ai-tab-content').forEach((c) => c.classList.remove('active'));

        btn.classList.add('active');
        const tab = btn.getAttribute('data-tab');
        const target = drawer.querySelector(`#aiTab${tab?.charAt(0).toUpperCase()}${tab?.slice(1)}`);
        if (target) target.classList.add('active');
      });
    });

    // Tab 1: Summarize
    drawer.querySelector('#btnAiSummarizeFull')?.addEventListener('click', async () => {
      const output = drawer.querySelector('#aiSummaryOutput') as HTMLElement;
      if (output) {
        output.style.display = 'block';
        output.innerHTML = '<em>Analyzing board notes and relations...</em>';
        const summary = await this.assistant.summarizeBoard(false);
        this.currentSummary = summary;
        this.renderSummary(output, summary);
      }
    });

    // Tab 2: Mind Map
    drawer.querySelector('#btnAiGenerateMindmap')?.addEventListener('click', () => {
      const input = drawer.querySelector('#txtMindmapTopic') as HTMLInputElement;
      const topic = input ? input.value.trim() : 'Project Roadmap';
      const created = this.assistant.generateMindMap(topic || 'Project Roadmap');
      this.callbacks.onShowToast(`Generated mind map with ${created.length} nodes & connectors!`, 'success');
      this.toggle(false);
    });

    // Tab 3: Clustering
    drawer.querySelector('#btnAiClusterNotes')?.addEventListener('click', () => {
      const clusters = this.assistant.clusterStickyNotes();
      const output = drawer.querySelector('#aiClusterOutput') as HTMLElement;
      if (output) {
        output.style.display = 'block';
        if (clusters.length === 0) {
          output.innerHTML = '<p class="text-muted">Not enough sticky notes to cluster (add 2+ notes).</p>';
        } else {
          output.innerHTML = `
            <h5>Formed ${clusters.length} Semantic Clusters:</h5>
            ${clusters
              .map(
                (c) => `
              <div class="cluster-summary-badge" style="border-left: 4px solid ${escapeHtml(c.color)}">
                <strong>${escapeHtml(c.name)}</strong>: ${c.elementIds.length} notes
              </div>
            `
              )
              .join('')}
          `;
          this.callbacks.onShowToast('Sticky notes organized into semantic clusters on canvas!', 'success');
        }
      }
    });

    // Tab 4: Duplicates
    drawer.querySelector('#btnAiScanDuplicates')?.addEventListener('click', () => {
      const duplicates = this.assistant.detectDuplicates();
      this.detectedDuplicates = duplicates;
      const output = drawer.querySelector('#aiDuplicatesOutput') as HTMLElement;
      if (output) {
        output.style.display = 'block';
        if (duplicates.length === 0) {
          output.innerHTML = '<p class="text-success py-2">✓ Zero duplicates detected. All board notes are unique!</p>';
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
                this.callbacks.onShowToast('Combined duplicate notes into merged note!', 'success');
                b.closest('.duplicate-card')?.remove();
              }
            });
          });
        }
      }
    });

    // Tab 5: Action Items
    drawer.querySelector('#btnAiExtractTasks')?.addEventListener('click', () => {
      const tasks = this.assistant.extractActionItems();
      this.extractedTasks = tasks;
      const output = drawer.querySelector('#aiTasksOutput') as HTMLElement;
      if (output) {
        output.style.display = 'block';
        if (tasks.length === 0) {
          output.innerHTML = '<p class="text-muted">No explicit task keywords found in board notes.</p>';
        } else {
          output.innerHTML = `
            <h5>Extracted Tasks (${tasks.length}) — Pending Approval:</h5>
            ${tasks
              .map(
                (t) => `
              <div class="task-approval-card">
                <strong>${escapeHtml(t.title || '')}</strong>
                <div class="task-meta-line">
                  <span>Priority: ${escapeHtml(t.priority)}</span> &bull; <span>Assignee: ${escapeHtml(t.assignee || 'Unassigned')}</span>
                </div>
              </div>
            `
              )
              .join('')}
            <button id="btnApproveAllTasks" class="btn-primary w-100 mt-2">Approve & Apply to Canvas</button>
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
            this.callbacks.onShowToast(`Approved and assigned ${this.extractedTasks.length} tasks!`, 'success');
            output.innerHTML = '<p class="text-success py-2">✓ All tasks approved and active on canvas!</p>';
          });
        }
      }
    });
  }

  private renderSummary(container: HTMLElement, summary: BoardSummaryResult): void {
    container.innerHTML = `
      <div class="summary-results-card">
        <h5>Executive Summary</h5>
        <p class="summary-lead">${escapeHtml(summary.executiveSummary)}</p>

        <h6 class="mt-3">Key Decisions</h6>
        <ul>${summary.keyDecisions.map((d) => `<li>${escapeHtml(d)}</li>`).join('')}</ul>

        <h6 class="mt-3">Action Items</h6>
        <ul>${summary.actionItems.map((a) => `<li><strong>${escapeHtml(a.title)}</strong> (${escapeHtml(a.owner || 'Unassigned')}) [${escapeHtml(a.priority)}]</li>`).join('')}</ul>

        <h6 class="mt-3">Identified Risks</h6>
        <ul>${summary.risksAndBlockers.map((r) => `<li>${escapeHtml(r)}</li>`).join('')}</ul>

        <h6 class="mt-3">Recommended Next Steps</h6>
        <ul>${summary.recommendedNextSteps.map((s) => `<li>${escapeHtml(s)}</li>`).join('')}</ul>

        <div class="summary-export-actions mt-3">
          <button id="btnExportSummaryMd" class="btn-action-sm">Export Markdown</button>
          <button id="btnPrintSummary" class="btn-action-sm">Print / PDF</button>
        </div>
      </div>
    `;

    container.querySelector('#btnExportSummaryMd')?.addEventListener('click', () => {
      let md = `# Executive Board Summary\n\n${summary.executiveSummary}\n\n`;
      md += `## Key Decisions\n${summary.keyDecisions.map((d) => `- ${d}`).join('\n')}\n\n`;
      md += `## Action Items\n${summary.actionItems.map((a) => `- **${a.title}** (${a.owner}) [${a.priority}]`).join('\n')}\n\n`;
      md += `## Risks\n${summary.risksAndBlockers.map((r) => `- ${r}`).join('\n')}\n\n`;
      md += `## Next Steps\n${summary.recommendedNextSteps.map((s) => `- ${s}`).join('\n')}\n`;

      ExportImportManager.triggerDownload(md, `board_summary_${Date.now()}.md`, 'text/markdown');
      this.callbacks.onShowToast('Summary exported to Markdown', 'success');
    });

    container.querySelector('#btnPrintSummary')?.addEventListener('click', () => {
      window.print();
    });
  }
}
