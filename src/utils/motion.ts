/**
 * GPU-composited motion choreography:
 * - Line-by-line mask-rise scroll reveals
 * - Scroll-triggered stagger & tabular stat count-up
 * - Subtle pointer-tracked surface sheen on cards
 * - Top hairline scroll-progress indicator
 * Respects prefers-reduced-motion.
 */

const EASE_OUT_EXPO = (t: number): number => (t === 1 ? 1 : 1 - Math.pow(2, -10 * t));

function splitElementIntoLines(el: HTMLElement): void {
  const raw = el.dataset.rawText ?? (el.textContent || '').replace(/\s+/g, ' ').trim();
  if (!raw) return;

  el.dataset.rawText = raw;
  if (!el.getAttribute('aria-label')) {
    el.setAttribute('aria-label', raw);
  }

  const words = raw.split(' ');
  el.innerHTML = words
    .map((w) => `<span class="reveal-word">${escapeHtml(w)}</span>`)
    .join(' ');

  const wordEls = Array.from(el.querySelectorAll<HTMLElement>('.reveal-word'));
  if (wordEls.length === 0) return;

  const lines: string[][] = [];
  let currentTop = Math.round(wordEls[0].getBoundingClientRect().top);
  let currentLine: string[] = [];

  for (const wordEl of wordEls) {
    const top = Math.round(wordEl.getBoundingClientRect().top);
    if (Math.abs(top - currentTop) > 4 && currentLine.length > 0) {
      lines.push(currentLine);
      currentLine = [wordEl.textContent || ''];
      currentTop = top;
    } else {
      currentLine.push(wordEl.textContent || '');
    }
  }
  if (currentLine.length > 0) {
    lines.push(currentLine);
  }

  const baseDelay = Number(el.dataset.lineDelay || '0');
  el.innerHTML = lines
    .map(
      (lineWords, idx) =>
        `<span class="reveal-line-mask" aria-hidden="true"><span class="reveal-line-inner" style="--line-idx:${idx};--line-base-delay:${baseDelay}ms">${escapeHtml(lineWords.join(' '))}</span></span>`
    )
    .join('');

  el.dataset.lineCount = String(lines.length);
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function animateCounter(el: HTMLElement): void {
  if (el.dataset.counted === 'true') return;
  el.dataset.counted = 'true';

  const target = parseFloat(el.dataset.countTo || '0');
  const decimals = parseInt(el.dataset.countDecimals || '0', 10);
  const suffix = el.dataset.countSuffix || '';
  const durationMs = 520;
  const start = performance.now();

  const step = (now: number) => {
    const progress = Math.min(1, (now - start) / durationMs);
    const eased = EASE_OUT_EXPO(progress);
    const value = target * eased;
    el.textContent = `${value.toFixed(decimals)}${suffix}`;
    if (progress < 1) {
      requestAnimationFrame(step);
    } else {
      el.textContent = `${target.toFixed(decimals)}${suffix}`;
    }
  };

  requestAnimationFrame(step);
}

export function initScrollReveals(root: HTMLElement): () => void {
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const blockTargets = Array.from(root.querySelectorAll<HTMLElement>('[data-reveal]'));
  const lineTargets = Array.from(root.querySelectorAll<HTMLElement>('[data-reveal-lines]'));
  const counterTargets = Array.from(root.querySelectorAll<HTMLElement>('[data-count-to]'));

  if (reducedMotion || typeof IntersectionObserver === 'undefined') {
    blockTargets.forEach((el) => el.classList.add('is-revealed'));
    lineTargets.forEach((el) => el.classList.add('is-revealed', 'is-lines-settled'));
    return () => {};
  }

  root.querySelectorAll<HTMLElement>('[data-stagger]').forEach((group) => {
    const children = Array.from(group.children) as HTMLElement[];
    children.slice(0, 8).forEach((child, idx) => {
      child.style.setProperty('--stagger-idx', String(idx));
    });
  });

  const prepareLines = () => {
    lineTargets.forEach((el) => {
      if (!el.classList.contains('is-revealed')) {
        splitElementIntoLines(el);
      }
    });
  };

  prepareLines();
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => prepareLines());
  }

  const scrollRoot = root.querySelector('.landing-root') || null;
  const observer = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        const target = entry.target as HTMLElement;
        target.classList.add('is-revealed');

        if (target.hasAttribute('data-reveal-lines')) {
          const lineCount = Number(target.dataset.lineCount || '1');
          const baseDelay = Number(target.dataset.lineDelay || '0');
          const settleMs = baseDelay + lineCount * 65 + 500;
          window.setTimeout(() => {
            target.classList.add('is-lines-settled');
          }, settleMs);
        }

        target.querySelectorAll<HTMLElement>('[data-count-to]').forEach((counter) => {
          animateCounter(counter);
        });
        if (target.hasAttribute('data-count-to')) {
          animateCounter(target);
        }

        observer.unobserve(target);
      });
    },
    { root: scrollRoot, threshold: 0.14, rootMargin: '0px 0px -32px 0px' }
  );

  blockTargets.forEach((el) => observer.observe(el));
  lineTargets.forEach((el) => observer.observe(el));
  counterTargets.forEach((el) => observer.observe(el));

  let resizeTimer: number | null = null;
  const onResize = () => {
    if (resizeTimer !== null) window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      prepareLines();
    }, 120);
  };
  window.addEventListener('resize', onResize);

  return () => {
    observer.disconnect();
    window.removeEventListener('resize', onResize);
    if (resizeTimer !== null) window.clearTimeout(resizeTimer);
  };
}

export function initCardHoverEffects(root: HTMLElement): () => void {
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const coarsePointer = window.matchMedia('(pointer: coarse)').matches;
  if (reducedMotion || coarsePointer) return () => {};

  const cards = Array.from(
    root.querySelectorAll<HTMLElement>('.obs-card, .board-card, .template-grid-item, .shortcut-chip')
  );
  const cleanups: Array<() => void> = [];

  cards.forEach((card) => {
    card.classList.add('has-hover-sheen');
    const onMove = (e: PointerEvent) => {
      const rect = card.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      card.style.setProperty('--hover-x', `${x.toFixed(0)}px`);
      card.style.setProperty('--hover-y', `${y.toFixed(0)}px`);
    };

    card.addEventListener('pointermove', onMove, { passive: true });
    cleanups.push(() => card.removeEventListener('pointermove', onMove));
  });

  return () => cleanups.forEach((fn) => fn());
}

export function initScrollProgress(root: HTMLElement): () => void {
  const scroller = root.querySelector<HTMLElement>('.landing-root');
  const bar = root.querySelector<HTMLElement>('.landing-scroll-progress');
  if (!scroller || !bar) return () => {};

  let rafId: number | null = null;
  const update = () => {
    rafId = null;
    const maxScroll = scroller.scrollHeight - scroller.clientHeight;
    const progress = maxScroll > 0 ? Math.min(1, Math.max(0, scroller.scrollTop / maxScroll)) : 0;
    bar.style.transform = `scaleX(${progress.toFixed(4)})`;
  };

  const onScroll = () => {
    if (rafId === null) {
      rafId = requestAnimationFrame(update);
    }
  };

  scroller.addEventListener('scroll', onScroll, { passive: true });
  update();

  return () => {
    scroller.removeEventListener('scroll', onScroll);
    if (rafId !== null) cancelAnimationFrame(rafId);
  };
}

export function initMagneticControls(_root: HTMLElement): () => void {
  return () => {};
}
