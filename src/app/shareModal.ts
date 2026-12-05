import { showAlert } from '../components/studioModal';
import {
  createRoomShareLink,
  listRoomShareLinks,
  revokeRoomShareLink,
  type ServerRoomRole
} from '../utils/authClient';
import { escapeHtml } from '../utils/sanitize';
import type { ShowToastFn } from './types';

/**
 * Opens the owner/admin share-link dialog to create, copy, list, and revoke scoped share links.
 */
export async function openShareManagerModal(
  roomId: string,
  currentServerRole: ServerRoomRole,
  showToast: ShowToastFn
): Promise<void> {
  if (currentServerRole !== 'owner' && currentServerRole !== 'admin') {
    await showAlert({
      title: `Shared Access (${currentServerRole.toUpperCase()})`,
      message: 'Only the room owner or an administrator can create or revoke share links.',
      tone: 'info',
      confirmLabel: 'OK'
    });
    return;
  }

  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;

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
  dialog.setAttribute('aria-labelledby', 'shareModalTitle');

  dialog.innerHTML = `
      <div class="studio-modal-header">
        <h3 id="shareModalTitle" class="studio-modal-title">Share Board &amp; Permissions</h3>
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
        <div id="shareCreatedBox" role="status" aria-live="polite" style="display:none;font-size:0.75rem;word-break:break-all;padding:8px;border:1px solid var(--border-default);border-radius:8px;background:var(--bg-app);"></div>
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

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeModal();
      return;
    }
    if (e.key !== 'Tab') return;
    const focusables = Array.from(
      dialog.querySelectorAll<HTMLElement>(
        'button:not([disabled]), select:not([disabled]), input:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'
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
  document.addEventListener('keydown', onKeyDown, true);

  const closeModal = () => {
    document.removeEventListener('keydown', onKeyDown, true);
    backdrop.remove();
    previousFocus?.focus();
  };
  dialog.querySelector('#shareModalCloseBtn')?.addEventListener('click', closeModal);
  dialog.querySelector('#shareDoneBtn')?.addEventListener('click', closeModal);
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) closeModal();
  });
  dialog.querySelector<HTMLElement>('#shareRoleSelect')?.focus();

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
          showToast('Share link revoked and active peers disconnected', 'info');
          await renderShares();
        } else {
          showToast(res.error || 'Failed to revoke link', 'danger');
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
      showToast(created.error || 'Could not create share link', 'danger');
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
      showToast(`Copied ${role} share link to clipboard!`, 'success');
    } catch {
      showToast(`Created ${role} share link`, 'success');
    }
    await renderShares();
  });

  await renderShares();
}
