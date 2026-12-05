import type { CRDTStore } from '../store/crdt';
import type {
  CommentItem,
  TaskData,
  VotingSession,
  ActivityItem,
  AppNotification
} from '../types/canvas';
import { escapeHtml, sanitizeCssColor } from '../utils/sanitize';

export interface CollaborationUiCallbacks {
  onSelectElement?: (id: string) => void;
  onFocusCamera?: (x: number, y: number) => void;
}

function parseTaskPriority(value: string | undefined): TaskData['priority'] {
  if (value === 'low' || value === 'medium' || value === 'high' || value === 'urgent') {
    return value;
  }
  return 'medium';
}

function parseTaskStatus(value: string | undefined): TaskData['status'] {
  if (value === 'backlog' || value === 'todo' || value === 'in_progress' || value === 'review' || value === 'completed') {
    return value;
  }
  return 'todo';
}

export class CollaborationUi {
  private store: CRDTStore;

  // Active side drawer: 'none' | 'comments' | 'voting' | 'tasks' | 'timeline' | 'notifications'
  private activePanel: 'none' | 'comments' | 'voting' | 'tasks' | 'timeline' | 'notifications' = 'none';
  private activeElementId: string | null = null;
  private notifications: AppNotification[] = [];
  private lastTriggerEl: HTMLElement | null = null;
  private boundKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && this.activePanel !== 'none') {
      this.closePanel();
    }
  };

  constructor(store: CRDTStore, _callbacks: CollaborationUiCallbacks = {}) {
    this.store = store;
    this.initNotifications();
    this.renderContainers();
    this.setupSubscriptions();
    window.addEventListener('keydown', this.boundKeyDown);
  }

  private initNotifications(): void {
    this.notifications = [
      {
        id: 'notif_welcome',
        timestamp: Date.now() - 60000,
        title: 'Welcome to CollabCanvas 2.0',
        message: 'Real-time offline-first workspace ready. Offline edits merge deterministically.',
        type: 'system',
        read: false
      }
    ];
  }

  public setActiveElement(id: string | null): void {
    this.activeElementId = id;
    if (this.activePanel === 'comments' || this.activePanel === 'tasks') {
      this.renderPanelContent();
    }
  }

  public togglePanel(panel: 'comments' | 'voting' | 'tasks' | 'timeline' | 'notifications'): void {
    if (this.activePanel === panel) {
      this.closePanel();
    } else {
      if (this.activePanel === 'none' && document.activeElement instanceof HTMLElement) {
        this.lastTriggerEl = document.activeElement;
      }
      this.activePanel = panel;
      const drawer = document.getElementById('collabDrawer');
      if (drawer) {
        drawer.classList.add('open');
        drawer.setAttribute('aria-hidden', 'false');
        drawer.toggleAttribute('inert', false);
        this.renderPanelContent();
        drawer.querySelector<HTMLElement>('#btnCloseCollabDrawer')?.focus();
      }
    }
  }

  public closePanel(): void {
    this.activePanel = 'none';
    const drawer = document.getElementById('collabDrawer');
    if (drawer) {
      drawer.classList.remove('open');
      drawer.setAttribute('aria-hidden', 'true');
      drawer.toggleAttribute('inert', true);
    }
    this.lastTriggerEl?.focus();
    this.lastTriggerEl = null;
  }

  public getUnreadNotificationCount(): number {
    return this.notifications.filter((n) => !n.read).length;
  }

  private renderContainers(): void {
    let drawer = document.getElementById('collabDrawer');
    if (!drawer) {
      drawer = document.createElement('aside');
      drawer.id = 'collabDrawer';
      drawer.className = 'collab-drawer';
      drawer.setAttribute('aria-label', 'Collaboration Drawer');
      drawer.setAttribute('aria-hidden', 'true');
      drawer.setAttribute('inert', '');
      document.body.appendChild(drawer);
    }
  }

  private setupSubscriptions(): void {
    this.store.onActivityLogChange(() => {
      if (this.activePanel === 'timeline') this.renderPanelContent();
    });

    this.store.onVotingSessionChange((session) => {
      this.updateVotingHeaderBadge(session);
      if (this.activePanel === 'voting') this.renderPanelContent();
    });

    this.store.onElementsChange(() => {
      if (this.activePanel === 'comments' || this.activePanel === 'tasks') {
        this.renderPanelContent();
      }
    });
  }

  public updateVotingHeaderBadge(session: VotingSession | null): void {
    const badge = document.getElementById('navVotingBadge');
    if (badge) {
      if (session && session.active) {
        badge.style.display = 'inline-flex';
        badge.textContent = 'Active Vote';
      } else {
        badge.style.display = 'none';
      }
    }
  }

  private renderPanelContent(): void {
    const drawer = document.getElementById('collabDrawer');
    if (!drawer) return;

    if (this.activePanel === 'comments') this.renderCommentsPanel(drawer);
    else if (this.activePanel === 'voting') this.renderVotingPanel(drawer);
    else if (this.activePanel === 'tasks') this.renderTasksPanel(drawer);
    else if (this.activePanel === 'timeline') this.renderTimelinePanel(drawer);
    else if (this.activePanel === 'notifications') this.renderNotificationsPanel(drawer);
  }

  // 1. OBJECT-LEVEL COMMENTS PANEL
  private renderCommentsPanel(container: HTMLElement): void {
    const el = this.activeElementId ? this.store.getAllElements().get(this.activeElementId) : null;
    const comments: CommentItem[] = el?.comments || [];

    container.innerHTML = `
      <div class="drawer-header">
        <div class="drawer-title">
          <span class="drawer-icon" aria-hidden="true">💬</span>
          <h2>Object Comments</h2>
        </div>
        <button type="button" id="btnCloseCollabDrawer" class="btn-close-drawer" aria-label="Close comments drawer">&times;</button>
      </div>
      <div class="drawer-body">
        ${
          !el
            ? `
          <div class="empty-state-card">
            <p>Select an object on the canvas to view or add discussion comments.</p>
          </div>
        `
            : `
          <div class="element-preview-banner" style="border-left: 4px solid ${escapeHtml(sanitizeCssColor(el.color, '#fef08a'))};">
            <strong>${escapeHtml(el.type.toUpperCase())}:</strong> ${escapeHtml(el.text ? el.text.slice(0, 60) : '(empty)')}
          </div>

          <div class="comments-stream">
            ${
              comments.length === 0
                ? '<p class="text-muted text-center py-4">No comments on this object yet. Start the discussion!</p>'
                : comments
                    .map(
                      (c) => `
                <div class="comment-card ${c.resolved ? 'resolved' : ''}">
                  <div class="comment-header">
                    <div class="comment-author">
                      <span class="author-dot" style="background:${escapeHtml(sanitizeCssColor(c.authorColor, '#3b82f6'))}"></span>
                      <strong>${escapeHtml(c.authorName)}</strong>
                    </div>
                    <div class="comment-meta">
                      <span class="comment-time">${new Date(c.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                      <button class="btn-resolve-toggle" data-comment-id="${escapeHtml(c.id)}">
                        ${c.resolved ? '✓ Resolved' : 'Mark Resolved'}
                      </button>
                    </div>
                  </div>
                  <div class="comment-text">${escapeHtml(c.text)}</div>
                  
                  <!-- Replies -->
                  ${
                    c.replies && c.replies.length > 0
                      ? `
                    <div class="comment-replies">
                      ${c.replies
                        .map(
                          (r) => `
                        <div class="reply-item">
                          <span class="author-dot" style="background:${escapeHtml(sanitizeCssColor(r.authorColor, '#3b82f6'))}"></span>
                          <strong>${escapeHtml(r.authorName)}:</strong> <span>${escapeHtml(r.text)}</span>
                        </div>
                      `
                        )
                        .join('')}
                    </div>
                  `
                      : ''
                  }

                  <!-- Reply input -->
                  <div class="reply-input-box">
                    <input type="text" class="input-reply" placeholder="Reply to ${escapeHtml(c.authorName)}..." aria-label="Reply to ${escapeHtml(c.authorName)}" data-reply-to="${escapeHtml(c.id)}" />
                    <button type="button" class="btn-send-reply" data-comment-id="${escapeHtml(c.id)}">Reply</button>
                  </div>
                </div>
              `
                    )
                    .join('')
            }
          </div>

          <div class="new-comment-section">
            <label for="txtNewComment" class="sr-only">New comment</label>
            <textarea id="txtNewComment" class="comment-textarea" placeholder="Add a comment... (Type @ to mention)" aria-label="Add a new comment"></textarea>
            <button type="button" id="btnSubmitComment" class="btn-primary w-100 mt-2">Post Comment</button>
          </div>
        `
        }
      </div>
    `;

    document.getElementById('btnCloseCollabDrawer')?.addEventListener('click', () => this.closePanel());

    document.getElementById('btnSubmitComment')?.addEventListener('click', () => {
      const txt = document.getElementById('txtNewComment') as HTMLTextAreaElement;
      if (txt && txt.value.trim() && this.activeElementId) {
        this.store.addComment(this.activeElementId, txt.value.trim());
        txt.value = '';
        this.renderPanelContent();
      }
    });

    container.querySelectorAll('.btn-resolve-toggle').forEach((btn) => {
      btn.addEventListener('click', () => {
        const cId = btn.getAttribute('data-comment-id');
        if (cId && this.activeElementId) {
          const isResolved = btn.textContent?.includes('Resolved');
          this.store.resolveComment(this.activeElementId, cId, !isResolved);
          this.renderPanelContent();
        }
      });
    });

    container.querySelectorAll('.btn-send-reply').forEach((btn) => {
      btn.addEventListener('click', () => {
        const cId = btn.getAttribute('data-comment-id');
        const input = btn
          .closest('.reply-input-box')
          ?.querySelector<HTMLInputElement>('input.input-reply');
        if (input && input.value.trim() && this.activeElementId && cId) {
          this.store.replyComment(this.activeElementId, cId, input.value.trim());
          input.value = '';
          this.renderPanelContent();
        }
      });
    });
  }

  // 2. REAL-TIME VOTING SYSTEM PANEL
  private renderVotingPanel(container: HTMLElement): void {
    const session = this.store.getVotingSession();
    const elements = Array.from(this.store.getAllElements().values()).filter(
      (e) => !e.deleted && e.type !== 'connector'
    );

    // Compute leaderboard rankings
    const rankings = elements
      .map((el) => {
        const votesObj = el.votes || {};
        const count = Object.values(votesObj).reduce((a, b) => a + b, 0);
        return { el, count };
      })
      .filter((r) => r.count > 0)
      .sort((a, b) => b.count - a.count);

    container.innerHTML = `
      <div class="drawer-header">
        <div class="drawer-title">
          <span class="drawer-icon" aria-hidden="true">🗳️</span>
          <h2>Team Voting System</h2>
        </div>
        <button type="button" id="btnCloseCollabDrawer" class="btn-close-drawer" aria-label="Close voting drawer">&times;</button>
      </div>
      <div class="drawer-body">
        ${
          !session || !session.active
            ? `
          <div class="voting-setup-card">
            <h3>Start a New Voting Session</h3>
            <p class="text-muted">Give every participant dots to prioritize ideas, features, or design options.</p>
            <div class="form-group mt-3">
              <label for="txtVoteTitle">Topic / Question:</label>
              <input type="text" id="txtVoteTitle" class="input-form" value="Prioritize Top Sprint Features" />
            </div>
            <div class="form-group mt-2">
              <label for="numMaxVotes">Max Votes Per Person:</label>
              <input type="number" id="numMaxVotes" class="input-form" value="5" min="1" max="20" />
            </div>
            <button type="button" id="btnStartVoting" class="btn-primary w-100 mt-3">Start Voting Session</button>
          </div>
        `
            : `
          <div class="voting-active-card">
            <div class="voting-status-header">
              <span class="badge-active-vote" role="status" aria-live="polite">● Active Session</span>
              <button type="button" id="btnEndVoting" class="btn-danger-sm">End Session</button>
            </div>
            <h3 class="mt-2">${escapeHtml(session.title)}</h3>
            <p class="text-dim">Max ${session.maxVotesPerUser} votes per person. Click + on any card to vote.</p>
          </div>

          <div class="voting-leaderboard mt-4">
            <h5 class="leaderboard-title">🏆 Live Results & Leaderboard</h5>
            ${
              rankings.length === 0
                ? '<p class="text-muted text-center py-3">No votes cast yet. Distribute your votes below!</p>'
                : rankings
                    .map(
                      (r, idx) => `
                <div class="leaderboard-item ${idx === 0 ? 'leaderboard-winner' : ''}">
                  <span class="rank-badge">${idx === 0 ? '👑' : '#' + (idx + 1)}</span>
                  <div class="rank-info">
                    <strong>${escapeHtml(r.el.text.slice(0, 45) || 'Idea node')}</strong>
                    <div class="rank-bar-bg">
                      <div class="rank-bar-fill" style="width: ${Math.min(100, (r.count / Math.max(1, rankings[0].count)) * 100)}%;"></div>
                    </div>
                  </div>
                  <span class="vote-count-pill">${r.count} votes</span>
                </div>
              `
                    )
                    .join('')
            }
          </div>
        `
        }

        <!-- Active Board Objects for Voting -->
        <div class="voting-cards-list mt-4">
          <h5>Cast Your Votes on Board Items:</h5>
          ${elements
            .slice(0, 8)
            .map((el) => {
              const votesObj = el.votes || {};
              const userVotes = votesObj[this.store.userName] || 0;
              const totalVotes = Object.values(votesObj).reduce((a, b) => a + b, 0);
              const safeId = escapeHtml(el.id);
              return `
              <div class="vote-item-card" style="border-left: 3px solid ${escapeHtml(sanitizeCssColor(el.color, '#fef08a'))}">
                <div class="vote-item-text">${escapeHtml(el.text.slice(0, 50) || el.type)}</div>
                <div class="vote-item-controls">
                  <span class="total-vote-tag">${totalVotes} total</span>
                  <button class="btn-vote-step btn-vote-minus" data-el-id="${safeId}" ${userVotes <= 0 ? 'disabled' : ''}>-</button>
                  <span class="user-vote-number">${userVotes}</span>
                  <button class="btn-vote-step btn-vote-plus" data-el-id="${safeId}">+</button>
                </div>
              </div>
            `;
            })
            .join('')}
        </div>
      </div>
    `;

    document.getElementById('btnCloseCollabDrawer')?.addEventListener('click', () => this.closePanel());

    document.getElementById('btnStartVoting')?.addEventListener('click', () => {
      const titleInput = document.getElementById('txtVoteTitle') as HTMLInputElement;
      const maxInput = document.getElementById('numMaxVotes') as HTMLInputElement;
      const title = titleInput ? titleInput.value.trim() : 'Feature Prioritization';
      const max = maxInput ? parseInt(maxInput.value, 10) || 5 : 5;
      this.store.startVotingSession(title, max);
      this.renderPanelContent();
    });

    document.getElementById('btnEndVoting')?.addEventListener('click', () => {
      this.store.endVotingSession();
      this.renderPanelContent();
    });

    container.querySelectorAll('.btn-vote-plus').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-el-id');
        if (id) {
          this.store.castVote(id, 1);
          this.renderPanelContent();
        }
      });
    });

    container.querySelectorAll('.btn-vote-minus').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-el-id');
        if (id) {
          this.store.castVote(id, -1);
          this.renderPanelContent();
        }
      });
    });
  }

  // 3. TASK ASSIGNMENT & KANBAN INSPECTOR PANEL
  private renderTasksPanel(container: HTMLElement): void {
    const el = this.activeElementId ? this.store.getAllElements().get(this.activeElementId) : null;
    const task = el?.task;
    const allElements = Array.from(this.store.getAllElements().values()).filter(
      (e) => !e.deleted && e.task
    );

    container.innerHTML = `
      <div class="drawer-header">
        <div class="drawer-title">
          <span class="drawer-icon" aria-hidden="true">📌</span>
          <h2>Task Inspector & Backlog</h2>
        </div>
        <button type="button" id="btnCloseCollabDrawer" class="btn-close-drawer" aria-label="Close task inspector drawer">&times;</button>
      </div>
      <div class="drawer-body">
        ${
          el
            ? `
          <div class="task-editor-card">
            <h3>Assign Task to Selected Node</h3>
            <div class="form-group mt-2">
              <label for="taskTitle">Task Title:</label>
              <input type="text" id="taskTitle" class="input-form" value="${escapeHtml(task?.title || el.text.slice(0, 40))}" />
            </div>
            <div class="form-row mt-2">
              <div class="form-col">
                <label for="taskAssignee">Assignee:</label>
                <select id="taskAssignee" class="input-form">
                  <option value="Alice (Client A)" ${task?.assignee?.includes('Alice') ? 'selected' : ''}>Alice (Client A)</option>
                  <option value="Bob (Client B)" ${task?.assignee?.includes('Bob') ? 'selected' : ''}>Bob (Client B)</option>
                  <option value="Charlie" ${task?.assignee === 'Charlie' ? 'selected' : ''}>Charlie</option>
                  <option value="Dave" ${task?.assignee === 'Dave' ? 'selected' : ''}>Dave</option>
                </select>
              </div>
              <div class="form-col">
                <label for="taskPriority">Priority:</label>
                <select id="taskPriority" class="input-form">
                  <option value="low" ${task?.priority === 'low' ? 'selected' : ''}>Low</option>
                  <option value="medium" ${!task || task?.priority === 'medium' ? 'selected' : ''}>Medium</option>
                  <option value="high" ${task?.priority === 'high' ? 'selected' : ''}>High</option>
                  <option value="urgent" ${task?.priority === 'urgent' ? 'selected' : ''}>Urgent</option>
                </select>
              </div>
            </div>
            <div class="form-row mt-2">
              <div class="form-col">
                <label for="taskStatus">Status:</label>
                <select id="taskStatus" class="input-form">
                  <option value="backlog" ${task?.status === 'backlog' ? 'selected' : ''}>Backlog</option>
                  <option value="todo" ${!task || task?.status === 'todo' ? 'selected' : ''}>To Do</option>
                  <option value="in_progress" ${task?.status === 'in_progress' ? 'selected' : ''}>In Progress</option>
                  <option value="review" ${task?.status === 'review' ? 'selected' : ''}>Review</option>
                  <option value="completed" ${task?.status === 'completed' ? 'selected' : ''}>Completed</option>
                </select>
              </div>
              <div class="form-col">
                <label for="taskDueDate">Due Date:</label>
                <input type="date" id="taskDueDate" class="input-form" value="${escapeHtml(task?.dueDate || '')}" />
              </div>
            </div>
            <button type="button" id="btnSaveTask" class="btn-primary w-100 mt-3">Save Task Assignment</button>
          </div>
        `
            : `
          <div class="empty-state-card">
            <p>Select any sticky note or shape to convert it into an assigned task.</p>
          </div>
        `
        }

        <!-- Board Task Backlog -->
        <div class="board-backlog mt-4">
          <h5>All Board Tasks (${allElements.length})</h5>
          ${
            allElements.length === 0
              ? '<p class="text-muted text-center py-3">No tasks created yet.</p>'
              : allElements
                  .map(
                    (item) => `
                <div class="backlog-task-item status-${escapeHtml(item.task?.status || 'todo')}">
                  <div class="backlog-task-header">
                    <strong>${escapeHtml(item.task?.title || item.text.slice(0, 30))}</strong>
                    <span class="badge-priority priority-${escapeHtml(item.task?.priority || 'medium')}">${escapeHtml(item.task?.priority || 'medium')}</span>
                  </div>
                  <div class="backlog-task-footer">
                    <span>👤 ${escapeHtml(item.task?.assignee || 'Unassigned')}</span>
                    <span class="badge-status">${escapeHtml(item.task?.status || 'todo')}</span>
                  </div>
                </div>
              `
                  )
                  .join('')
          }
        </div>
      </div>
    `;

    document.getElementById('btnCloseCollabDrawer')?.addEventListener('click', () => this.closePanel());

    document.getElementById('btnSaveTask')?.addEventListener('click', () => {
      if (!this.activeElementId) return;
      const title = (document.getElementById('taskTitle') as HTMLInputElement)?.value || 'Task';
      const assignee = (document.getElementById('taskAssignee') as HTMLSelectElement)?.value;
      const priority = parseTaskPriority((document.getElementById('taskPriority') as HTMLSelectElement)?.value);
      const status = parseTaskStatus((document.getElementById('taskStatus') as HTMLSelectElement)?.value);
      const dueDate = (document.getElementById('taskDueDate') as HTMLInputElement)?.value;

      const taskData: TaskData = {
        title,
        assignee,
        priority,
        status,
        dueDate: dueDate || undefined,
        completed: status === 'completed'
      };

      this.store.setElementTask(this.activeElementId, taskData);
      this.renderPanelContent();
    });
  }

  // 4. ACTIVITY TIMELINE PANEL
  private renderTimelinePanel(container: HTMLElement): void {
    const list = this.store.getActivityLog();

    container.innerHTML = `
      <div class="drawer-header">
        <div class="drawer-title">
          <span class="drawer-icon" aria-hidden="true">📜</span>
          <h2>Board Activity Timeline</h2>
        </div>
        <button type="button" id="btnCloseCollabDrawer" class="btn-close-drawer" aria-label="Close activity timeline drawer">&times;</button>
      </div>
      <div class="drawer-body">
        <div class="timeline-stream">
          ${
            list.length === 0
              ? '<p class="text-muted text-center py-4">No recent activity recorded.</p>'
              : list
                  .map(
                    (act) => `
              <div class="timeline-event-card">
                <div class="event-icon">${this.getActionIcon(act.action)}</div>
                <div class="event-details">
                  <div class="event-header">
                    <span class="event-user" style="color:${escapeHtml(sanitizeCssColor(act.userColor, '#3b82f6'))}">${escapeHtml(act.userName)}</span>
                    <span class="event-time">${new Date(act.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                  </div>
                  <div class="event-text">${escapeHtml(act.details)}</div>
                </div>
              </div>
            `
                  )
                  .join('')
          }
        </div>
      </div>
    `;

    document.getElementById('btnCloseCollabDrawer')?.addEventListener('click', () => this.closePanel());
  }

  // 5. NOTIFICATION CENTER PANEL
  private renderNotificationsPanel(container: HTMLElement): void {
    container.innerHTML = `
      <div class="drawer-header">
        <div class="drawer-title">
          <span class="drawer-icon" aria-hidden="true">🔔</span>
          <h2>Notification Center</h2>
        </div>
        <div class="drawer-actions">
          <button type="button" id="btnMarkAllRead" class="btn-text-sm">Mark all read</button>
          <button type="button" id="btnCloseCollabDrawer" class="btn-close-drawer" aria-label="Close notifications drawer">&times;</button>
        </div>
      </div>
      <div class="drawer-body">
        <div class="notifications-list">
          ${this.notifications
            .map(
              (n) => `
            <div class="notif-card ${n.read ? 'read' : 'unread'}">
              <div class="notif-header">
                <strong>${escapeHtml(n.title)}</strong>
                <span class="notif-time">${new Date(n.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
              </div>
              <div class="notif-msg">${escapeHtml(n.message)}</div>
            </div>
          `
            )
            .join('')}
        </div>
      </div>
    `;

    document.getElementById('btnCloseCollabDrawer')?.addEventListener('click', () => this.closePanel());

    document.getElementById('btnMarkAllRead')?.addEventListener('click', () => {
      this.notifications.forEach((n) => (n.read = true));
      this.renderPanelContent();
    });
  }

  private getActionIcon(action: ActivityItem['action']): string {
    const icons: Record<string, string> = {
      create: '➕',
      edit: '✏️',
      move: '↔️',
      delete: '🗑️',
      recolor: '🎨',
      comment: '💬',
      reaction: '👍',
      vote: '🗳️',
      task_assign: '📌',
      group: '📦',
      ungroup: '🔓',
      workflow_run: '⚡',
      snapshot_restore: '⏮️'
    };
    return icons[action] || '📝';
  }
}
