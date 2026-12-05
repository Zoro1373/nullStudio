export interface StudioAlertOptions {
  title?: string;
  message: string;
  confirmLabel?: string;
  tone?: 'default' | 'danger' | 'info';
}

export interface StudioConfirmOptions {
  title?: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'default' | 'danger';
}

export interface StudioPromptOptions {
  title?: string;
  message?: string;
  defaultValue?: string;
  placeholder?: string;
  confirmLabel?: string;
  cancelLabel?: string;
}

type ModalMode = 'alert' | 'confirm' | 'prompt';

interface NormalizedModalConfig {
  mode: ModalMode;
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  tone: 'default' | 'danger' | 'info';
  defaultValue: string;
  placeholder: string;
}

let modalQueue: Promise<unknown> = Promise.resolve();

function enqueueModal<T>(fn: () => Promise<T>): Promise<T> {
  const next = modalQueue.then(fn, fn);
  modalQueue = next.catch(() => undefined);
  return next;
}

function openModalInternal(config: NormalizedModalConfig): Promise<boolean | string | null | void> {
  return new Promise((resolve) => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const backdrop = document.createElement('div');
    backdrop.className = 'studio-modal-backdrop';
    backdrop.setAttribute('role', 'presentation');

    const dialog = document.createElement('div');
    dialog.className = 'studio-modal';
    dialog.setAttribute('role', config.mode === 'alert' ? 'alertdialog' : 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', 'studioModalTitle');
    if (config.message) {
      dialog.setAttribute('aria-describedby', 'studioModalMessage');
    }

    const header = document.createElement('div');
    header.className = 'studio-modal-header';

    const titleEl = document.createElement('h3');
    titleEl.id = 'studioModalTitle';
    titleEl.className = 'studio-modal-title';
    titleEl.textContent = config.title;

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'studio-modal-close';
    closeBtn.setAttribute('aria-label', 'Close dialog');
    closeBtn.textContent = '×';

    header.appendChild(titleEl);
    header.appendChild(closeBtn);
    dialog.appendChild(header);

    const body = document.createElement('div');
    body.className = 'studio-modal-body';

    if (config.message) {
      const msgEl = document.createElement('p');
      msgEl.id = 'studioModalMessage';
      msgEl.className = 'studio-modal-message';
      msgEl.textContent = config.message;
      body.appendChild(msgEl);
    }

    let inputEl: HTMLInputElement | null = null;
    if (config.mode === 'prompt') {
      inputEl = document.createElement('input');
      inputEl.type = 'text';
      inputEl.className = 'studio-modal-input';
      inputEl.setAttribute('aria-label', config.placeholder || config.title);
      inputEl.value = config.defaultValue;
      if (config.placeholder) {
        inputEl.placeholder = config.placeholder;
      }
      body.appendChild(inputEl);
    }

    dialog.appendChild(body);

    const footer = document.createElement('div');
    footer.className = 'studio-modal-footer';

    let cancelBtn: HTMLButtonElement | null = null;
    if (config.mode !== 'alert') {
      cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'studio-modal-btn studio-modal-btn-secondary';
      cancelBtn.textContent = config.cancelLabel;
      cancelBtn.setAttribute('data-modal-action', 'cancel');
      footer.appendChild(cancelBtn);
    }

    const confirmBtn = document.createElement('button');
    confirmBtn.type = 'button';
    confirmBtn.className =
      config.tone === 'danger'
        ? 'studio-modal-btn studio-modal-btn-danger'
        : 'studio-modal-btn studio-modal-btn-primary';
    confirmBtn.textContent = config.confirmLabel;
    confirmBtn.setAttribute('data-modal-action', 'confirm');
    footer.appendChild(confirmBtn);

    dialog.appendChild(footer);
    backdrop.appendChild(dialog);
    document.body.appendChild(backdrop);

    let settled = false;

    const cleanupAndResolve = (result: boolean | string | null | void) => {
      if (settled) return;
      settled = true;
      window.removeEventListener('keydown', handleKeyDown, true);
      backdrop.classList.remove('open');

      window.setTimeout(() => {
        backdrop.remove();
        previousFocus?.focus?.();
        resolve(result);
      }, 160);
    };

    const handleCancel = () => {
      if (config.mode === 'confirm') {
        cleanupAndResolve(false);
      } else if (config.mode === 'prompt') {
        cleanupAndResolve(null);
      } else {
        cleanupAndResolve(undefined);
      }
    };

    const handleConfirm = () => {
      if (config.mode === 'confirm') {
        cleanupAndResolve(true);
      } else if (config.mode === 'prompt') {
        cleanupAndResolve(inputEl ? inputEl.value : '');
      } else {
        cleanupAndResolve(undefined);
      }
    };

    const focusables = [inputEl, cancelBtn, confirmBtn, closeBtn].filter(
      (el): el is HTMLInputElement | HTMLButtonElement => Boolean(el)
    );

    const handleKeyDown = (e: KeyboardEvent) => {
      if (settled) return;

      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        handleCancel();
        return;
      }

      if (e.key === 'Enter') {
        if (config.mode === 'alert' || config.mode === 'prompt') {
          e.preventDefault();
          e.stopPropagation();
          if (document.activeElement === cancelBtn) {
            handleCancel();
          } else if (document.activeElement === closeBtn) {
            handleCancel();
          } else {
            handleConfirm();
          }
          return;
        }
      }

      if (e.key === 'Tab' && focusables.length > 0) {
        const idx = focusables.indexOf(document.activeElement as HTMLButtonElement | HTMLInputElement);
        if (idx === -1) {
          e.preventDefault();
          focusables[0].focus();
        } else {
          const nextIdx = e.shiftKey
            ? (idx - 1 + focusables.length) % focusables.length
            : (idx + 1) % focusables.length;
          e.preventDefault();
          focusables[nextIdx].focus();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);

    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) {
        handleCancel();
      }
    });
    closeBtn.addEventListener('click', handleCancel);
    cancelBtn?.addEventListener('click', handleCancel);
    confirmBtn.addEventListener('click', handleConfirm);

    requestAnimationFrame(() => {
      backdrop.classList.add('open');
      if (inputEl) {
        inputEl.focus();
        inputEl.select();
      } else if (config.mode === 'confirm' && config.tone === 'danger' && cancelBtn) {
        cancelBtn.focus();
      } else {
        confirmBtn.focus();
      }
    });
  });
}

export function showAlert(options: string | StudioAlertOptions): Promise<void> {
  const opts = typeof options === 'string' ? { message: options } : options;
  return enqueueModal(() =>
    openModalInternal({
      mode: 'alert',
      title: opts.title || 'Notice',
      message: opts.message,
      confirmLabel: opts.confirmLabel || 'OK',
      cancelLabel: '',
      tone: opts.tone || 'default',
      defaultValue: '',
      placeholder: ''
    }) as Promise<void>
  );
}

export function showConfirm(options: string | StudioConfirmOptions): Promise<boolean> {
  const opts = typeof options === 'string' ? { message: options } : options;
  return enqueueModal(() =>
    openModalInternal({
      mode: 'confirm',
      title: opts.title || 'Confirm Action',
      message: opts.message,
      confirmLabel: opts.confirmLabel || 'Confirm',
      cancelLabel: opts.cancelLabel || 'Cancel',
      tone: opts.tone || 'default',
      defaultValue: '',
      placeholder: ''
    }) as Promise<boolean>
  );
}

export function showPrompt(options: string | StudioPromptOptions): Promise<string | null> {
  const opts = typeof options === 'string' ? { message: options } : options;
  return enqueueModal(() =>
    openModalInternal({
      mode: 'prompt',
      title: opts.title || 'Input Required',
      message: opts.message || '',
      confirmLabel: opts.confirmLabel || 'Save',
      cancelLabel: opts.cancelLabel || 'Cancel',
      tone: 'default',
      defaultValue: opts.defaultValue || '',
      placeholder: opts.placeholder || ''
    }) as Promise<string | null>
  );
}
