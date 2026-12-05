import * as React from 'react';
import { createPortal } from 'react-dom';
import { motion, useReducedMotion, type HTMLMotionProps } from 'motion/react';
import { cn } from '../../lib/utils';

interface GroupContextValue {
  groupId: string;
  hoveredId: string | null;
  setHoveredId: (id: string | null) => void;
}

const GroupContext = React.createContext<GroupContextValue>({
  groupId: 'default',
  hoveredId: null,
  setHoveredId: () => {}
});

export function ToolbarGroup({
  groupId,
  className,
  children
}: {
  groupId: string;
  className?: string;
  children: React.ReactNode;
}) {
  const [hoveredId, setHoveredId] = React.useState<string | null>(null);

  return (
    <GroupContext.Provider value={{ groupId, hoveredId, setHoveredId }}>
      <div
        onMouseLeave={() => setHoveredId(null)}
        className={cn('ns-tb-group', className)}
      >
        {children}
      </div>
    </GroupContext.Provider>
  );
}

export function ToolGroupBox({
  groupId,
  className,
  children
}: {
  groupId: string;
  className?: string;
  children: React.ReactNode;
}) {
  const [hoveredId, setHoveredId] = React.useState<string | null>(null);

  return (
    <GroupContext.Provider value={{ groupId, hoveredId, setHoveredId }}>
      <div
        onMouseLeave={() => setHoveredId(null)}
        className={cn('ns-tb-box', className)}
      >
        {children}
      </div>
    </GroupContext.Provider>
  );
}

const SPRING_PILL = {
  type: 'spring' as const,
  stiffness: 520,
  damping: 38,
  mass: 0.55
};

/** Styled dark tooltip portaled into document.body so scrolling bars never clip it */
export function useToolbarTooltip(text?: string) {
  const [coords, setCoords] = React.useState<{ x: number; y: number } | null>(null);
  const timerRef = React.useRef<number>(0);

  const show = React.useCallback(
    (el: HTMLElement) => {
      if (!text) return;
      window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => {
        const rect = el.getBoundingClientRect();
        const x = Math.min(window.innerWidth - 16, Math.max(16, rect.left + rect.width / 2));
        setCoords({ x, y: rect.bottom + 8 });
      }, 220);
    },
    [text]
  );

  const hide = React.useCallback(() => {
    window.clearTimeout(timerRef.current);
    setCoords(null);
  }, []);

  React.useEffect(() => () => window.clearTimeout(timerRef.current), []);

  const tooltipEl =
    coords && text && typeof document !== 'undefined'
      ? createPortal(
          <div
            role="tooltip"
            className="ns-tooltip-popover"
            style={{ left: `${coords.x}px`, top: `${coords.y}px` }}
          >
            {text}
          </div>,
          document.body
        )
      : null;

  return { show, hide, tooltipEl };
}

export interface ToolbarButtonProps
  extends Omit<HTMLMotionProps<'button'>, 'children' | 'title'> {
  itemId: string;
  icon?: React.ReactNode;
  label?: React.ReactNode;
  tooltip?: string;
  iconOnly?: boolean;
  variant?: 'default' | 'primary' | 'active-soft' | 'danger' | 'danger-active';
  rotateOnHover?: 'cw' | 'ccw';
  spinCount?: number;
  badge?: React.ReactNode;
}

export const ToolbarButton = React.forwardRef<HTMLButtonElement, ToolbarButtonProps>(
  (
    {
      itemId,
      icon,
      label,
      tooltip,
      iconOnly = false,
      variant = 'default',
      rotateOnHover,
      spinCount = 0,
      badge,
      className,
      onMouseEnter,
      onMouseLeave,
      onFocus,
      onBlur,
      ...rest
    },
    ref
  ) => {
    const { groupId, hoveredId, setHoveredId } = React.useContext(GroupContext);
    const reducedMotion = useReducedMotion();
    const { show, hide, tooltipEl } = useToolbarTooltip(tooltip);
    const isHovered = hoveredId === itemId;
    const isPrimary = variant === 'primary';

    return (
      <>
        <motion.button
          ref={ref}
          type="button"
          whileTap={reducedMotion ? undefined : { scale: 0.96 }}
          onMouseEnter={(e) => {
            setHoveredId(itemId);
            show(e.currentTarget);
            onMouseEnter?.(e);
          }}
          onMouseLeave={(e) => {
            hide();
            onMouseLeave?.(e);
          }}
          onFocus={(e) => {
            setHoveredId(itemId);
            show(e.currentTarget);
            onFocus?.(e);
          }}
          onBlur={(e) => {
            setHoveredId(null);
            hide();
            onBlur?.(e);
          }}
          className={cn(
            'group ns-tb-btn',
            iconOnly && 'is-icon-only',
            variant === 'primary' && 'is-primary',
            variant === 'active-soft' && 'is-active-soft',
            variant === 'danger' && 'is-danger',
            variant === 'danger-active' && 'is-danger-active',
            className
          )}
          {...rest}
        >
          {/* Sliding subtle hover pill (does not change resting look) */}
          {isHovered && !isPrimary ? (
            <motion.span
              layoutId={`hover-${groupId}`}
              transition={reducedMotion ? { duration: 0 } : SPRING_PILL}
              aria-hidden="true"
              className="ns-tb-hover-pill"
            />
          ) : null}

          {icon ? (
            <motion.span
              aria-hidden="true"
              animate={
                spinCount > 0 && !reducedMotion
                  ? { rotate: spinCount * 360 }
                  : undefined
              }
              transition={{ duration: 0.55, ease: [0.22, 1, 0.36, 1] }}
              className={cn(
                'relative z-10 inline-flex shrink-0 items-center justify-center transition-transform duration-150',
                !reducedMotion && 'group-hover:-translate-y-px group-hover:scale-[1.08]',
                !reducedMotion && rotateOnHover === 'ccw' && 'group-hover:-rotate-12',
                !reducedMotion && rotateOnHover === 'cw' && 'group-hover:rotate-12'
              )}
            >
              {icon}
            </motion.span>
          ) : null}

          {label ? <span className="relative z-10">{label}</span> : null}
          {badge ? <span className="relative z-10 inline-flex items-center">{badge}</span> : null}
        </motion.button>
        {tooltipEl}
      </>
    );
  }
);

ToolbarButton.displayName = 'ToolbarButton';

export interface ToolSlotButtonProps
  extends Omit<HTMLMotionProps<'button'>, 'children' | 'title'> {
  itemId: string;
  icon: React.ReactNode;
  tooltip: string;
  active: boolean;
}

export function ToolSlotButton({
  itemId,
  icon,
  tooltip,
  active,
  className,
  onMouseEnter,
  onMouseLeave,
  onFocus,
  onBlur,
  ...rest
}: ToolSlotButtonProps) {
  const { groupId, hoveredId, setHoveredId } = React.useContext(GroupContext);
  const reducedMotion = useReducedMotion();
  const { show, hide, tooltipEl } = useToolbarTooltip(tooltip);
  const isHovered = hoveredId === itemId;

  return (
    <>
      <motion.button
        type="button"
        whileTap={reducedMotion ? undefined : { scale: 0.96 }}
        onMouseEnter={(e) => {
          setHoveredId(itemId);
          show(e.currentTarget);
          onMouseEnter?.(e);
        }}
        onMouseLeave={(e) => {
          hide();
          onMouseLeave?.(e);
        }}
        onFocus={(e) => {
          setHoveredId(itemId);
          show(e.currentTarget);
          onFocus?.(e);
        }}
        onBlur={(e) => {
          setHoveredId(null);
          hide();
          onBlur?.(e);
        }}
        className={cn('group ns-tb-tool-btn', active && 'is-active', className)}
        {...rest}
      >
        {isHovered && !active ? (
          <motion.span
            layoutId={`hover-${groupId}`}
            transition={reducedMotion ? { duration: 0 } : SPRING_PILL}
            aria-hidden="true"
            className="ns-tb-hover-pill"
          />
        ) : null}

        {active ? (
          <motion.span
            layoutId={`active-${groupId}`}
            transition={reducedMotion ? { duration: 0 } : SPRING_PILL}
            aria-hidden="true"
            className="ns-tb-tool-active-bg"
          />
        ) : null}

        <span
          aria-hidden="true"
          className={cn(
            'relative z-10 inline-flex shrink-0 items-center justify-center transition-transform duration-150',
            !reducedMotion && 'group-hover:-translate-y-px group-hover:scale-[1.08]'
          )}
        >
          {icon}
        </span>
      </motion.button>
      {tooltipEl}
    </>
  );
}
