import * as React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { motion, useMotionValue, useReducedMotion } from 'motion/react';
import { cn } from '../../lib/utils';

export interface ScrollableToolbarProps {
  pinnedLeft?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  innerClassName?: string;
  ariaLabel?: string;
  fadeBg?: string;
}

export function ScrollableToolbar({
  pinnedLeft,
  children,
  className,
  innerClassName,
  ariaLabel,
  fadeBg = 'var(--ns-bar-bg)'
}: ScrollableToolbarProps) {
  const scrollerRef = React.useRef<HTMLDivElement>(null);
  const leftFadeRef = React.useRef<HTMLDivElement>(null);
  const rightFadeRef = React.useRef<HTMLDivElement>(null);
  const leftBtnRef = React.useRef<HTMLButtonElement>(null);
  const rightBtnRef = React.useRef<HTMLButtonElement>(null);

  const reducedMotion = useReducedMotion();
  const progressScale = useMotionValue(0);
  const progressOpacity = useMotionValue(0);

  const animRef = React.useRef({
    targetScroll: 0,
    rafId: 0,
    scrolling: false,
    hideTimer: 0
  });

  const syncOverflowUI = React.useCallback((showProgress: boolean) => {
    const el = scrollerRef.current;
    if (!el) return;

    const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
    const hasOverflow = maxScroll > 2;
    const canLeft = hasOverflow && el.scrollLeft > 2;
    const canRight = hasOverflow && el.scrollLeft < maxScroll - 2;

    if (leftFadeRef.current) {
      leftFadeRef.current.style.opacity = canLeft ? '1' : '0';
    }
    if (rightFadeRef.current) {
      rightFadeRef.current.style.opacity = canRight ? '1' : '0';
    }
    if (leftBtnRef.current) {
      leftBtnRef.current.style.opacity = canLeft ? '1' : '0';
      leftBtnRef.current.style.pointerEvents = canLeft ? 'auto' : 'none';
      leftBtnRef.current.tabIndex = canLeft ? 0 : -1;
    }
    if (rightBtnRef.current) {
      rightBtnRef.current.style.opacity = canRight ? '1' : '0';
      rightBtnRef.current.style.pointerEvents = canRight ? 'auto' : 'none';
      rightBtnRef.current.tabIndex = canRight ? 0 : -1;
    }

    if (!hasOverflow) {
      progressScale.set(0);
      progressOpacity.set(0);
      return;
    }

    const ratio = Math.min(1, Math.max(0, el.scrollLeft / maxScroll));
    progressScale.set(ratio);

    if (showProgress) {
      progressOpacity.set(1);
      window.clearTimeout(animRef.current.hideTimer);
      animRef.current.hideTimer = window.setTimeout(() => {
        progressOpacity.set(0);
      }, 520);
    }
  }, [progressOpacity, progressScale]);

  const scrollToTarget = React.useCallback((nextTarget: number) => {
    const el = scrollerRef.current;
    if (!el) return;
    const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
    const clamped = Math.min(maxScroll, Math.max(0, nextTarget));

    if (reducedMotion) {
      el.scrollLeft = clamped;
      animRef.current.targetScroll = clamped;
      syncOverflowUI(true);
      return;
    }

    animRef.current.targetScroll = clamped;
    if (animRef.current.scrolling) return;

    animRef.current.scrolling = true;
    const step = () => {
      const node = scrollerRef.current;
      if (!node) {
        animRef.current.scrolling = false;
        return;
      }
      const diff = animRef.current.targetScroll - node.scrollLeft;
      if (Math.abs(diff) < 0.75) {
        node.scrollLeft = animRef.current.targetScroll;
        animRef.current.scrolling = false;
        syncOverflowUI(true);
        return;
      }
      node.scrollLeft += diff * 0.22;
      syncOverflowUI(true);
      animRef.current.rafId = requestAnimationFrame(step);
    };
    animRef.current.rafId = requestAnimationFrame(step);
  }, [reducedMotion, syncOverflowUI]);

  React.useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;

    animRef.current.targetScroll = el.scrollLeft;
    syncOverflowUI(false);

    const onScroll = () => {
      if (!animRef.current.scrolling) {
        animRef.current.targetScroll = el.scrollLeft;
      }
      syncOverflowUI(true);
    };

    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) return;

      const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
      if (maxScroll <= 2) return;

      const scale = e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? el.clientWidth : 1;
      const dy = e.deltaY * scale;
      const dx = e.deltaX * scale;

      if (Math.abs(dy) > Math.abs(dx) && dy !== 0) {
        e.preventDefault();
        e.stopPropagation();
        const base = animRef.current.scrolling ? animRef.current.targetScroll : el.scrollLeft;
        scrollToTarget(base + dy);
      } else if (dx !== 0) {
        e.stopPropagation();
      }
    };

    const onFocusIn = (e: FocusEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target || !el.contains(target)) return;
      target.scrollIntoView({
        behavior: reducedMotion ? 'auto' : 'smooth',
        inline: 'nearest',
        block: 'nearest'
      });
    };

    el.addEventListener('scroll', onScroll, { passive: true });
    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('focusin', onFocusIn);

    const ro = new ResizeObserver(() => {
      syncOverflowUI(false);
    });
    ro.observe(el);
    if (el.firstElementChild) {
      ro.observe(el.firstElementChild);
    }

    return () => {
      el.removeEventListener('scroll', onScroll);
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('focusin', onFocusIn);
      ro.disconnect();
      if (animRef.current.rafId) cancelAnimationFrame(animRef.current.rafId);
      window.clearTimeout(animRef.current.hideTimer);
    };
  }, [reducedMotion, scrollToTarget, syncOverflowUI]);

  const scrollByViewport = (direction: -1 | 1) => {
    const el = scrollerRef.current;
    if (!el) return;
    const step = Math.max(120, Math.round(el.clientWidth * 0.7));
    const base = animRef.current.scrolling ? animRef.current.targetScroll : el.scrollLeft;
    scrollToTarget(base + direction * step);
  };

  return (
    <div
      className={cn(
        'ns-menubar-scope relative flex h-full w-full min-w-0 items-center',
        className
      )}
      style={{ gap: '10px' }}
      role="region"
      aria-label={ariaLabel}
    >
      {pinnedLeft ? (
        <div className="flex shrink-0 items-center" style={{ gap: '8px' }}>
          {pinnedLeft}
        </div>
      ) : null}

      <div className="relative flex min-w-0 flex-1 items-center">
        <div
          ref={scrollerRef}
          className="ns-no-scrollbar flex w-full min-w-0 items-center overflow-x-auto"
          style={{ paddingTop: '6px', paddingBottom: '6px' }}
        >
          <div
            className={cn('flex w-max items-center', innerClassName)}
            style={{ gap: '10px', paddingRight: '4px' }}
          >
            {children}
          </div>
        </div>

        {/* Left edge fade & chevron */}
        <div
          ref={leftFadeRef}
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 left-0 z-10 w-10 opacity-0 transition-opacity duration-150"
          style={{
            background: `linear-gradient(to right, ${fadeBg} 22%, transparent)`
          }}
        />
        <button
          ref={leftBtnRef}
          type="button"
          onClick={() => scrollByViewport(-1)}
          aria-label="Scroll toolbar left"
          className="ns-scroll-chevron"
          style={{ left: '2px' }}
        >
          <ChevronLeft className="size-3.5" strokeWidth={1.75} />
        </button>

        {/* Right edge fade & chevron */}
        <div
          ref={rightFadeRef}
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 right-0 z-10 w-10 opacity-0 transition-opacity duration-150"
          style={{
            background: `linear-gradient(to left, ${fadeBg} 22%, transparent)`
          }}
        />
        <button
          ref={rightBtnRef}
          type="button"
          onClick={() => scrollByViewport(1)}
          aria-label="Scroll toolbar right"
          className="ns-scroll-chevron"
          style={{ right: '2px' }}
        >
          <ChevronRight className="size-3.5" strokeWidth={1.75} />
        </button>
      </div>

      {/* 2px accent progress line visible only while scrolling */}
      <motion.div
        aria-hidden="true"
        className="pointer-events-none absolute right-0 bottom-0 left-0 h-[2px] origin-left"
        style={{
          backgroundColor: 'var(--ns-accent)',
          scaleX: progressScale,
          opacity: progressOpacity
        }}
      />
    </div>
  );
}
