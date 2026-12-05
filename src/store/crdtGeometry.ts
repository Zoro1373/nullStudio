import * as Y from 'yjs';

export type ElementAlignment = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom';
export type ElementDistribution = 'horizontal' | 'vertical';

function collectActiveElements(elements: Y.Map<Y.Map<unknown>>, ids: string[]): Y.Map<unknown>[] {
  return ids
    .map((id) => elements.get(id))
    .filter((el): el is Y.Map<unknown> => Boolean(el && !el.get('deleted')));
}

/**
 * Aligns a multi-selection along a shared bounding edge or axis within one transaction.
 */
export function alignElementsInYDoc(
  ydoc: Y.Doc,
  elements: Y.Map<Y.Map<unknown>>,
  ids: string[],
  alignment: ElementAlignment,
  origin: string
): void {
  const active = collectActiveElements(elements, ids);
  if (active.length <= 1) return;

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  active.forEach((el) => {
    const x = Number(el.get('x')) || 0;
    const y = Number(el.get('y')) || 0;
    const w = Number(el.get('width')) || 0;
    const h = Number(el.get('height')) || 0;
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x + w);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y + h);
  });

  ydoc.transact(() => {
    active.forEach((el) => {
      const w = Number(el.get('width')) || 0;
      const h = Number(el.get('height')) || 0;
      if (alignment === 'left') el.set('x', minX);
      else if (alignment === 'right') el.set('x', maxX - w);
      else if (alignment === 'center') el.set('x', Math.round((minX + maxX) / 2 - w / 2));
      else if (alignment === 'top') el.set('y', minY);
      else if (alignment === 'bottom') el.set('y', maxY - h);
      else if (alignment === 'middle') el.set('y', Math.round((minY + maxY) / 2 - h / 2));
    });
  }, origin);
}

/**
 * Evenly spaces 3+ selected elements along the horizontal or vertical axis.
 */
export function distributeElementsInYDoc(
  ydoc: Y.Doc,
  elements: Y.Map<Y.Map<unknown>>,
  ids: string[],
  direction: ElementDistribution,
  origin: string
): void {
  const active = collectActiveElements(elements, ids);
  if (active.length <= 2) return;

  if (direction === 'horizontal') {
    active.sort((a, b) => (Number(a.get('x')) || 0) - (Number(b.get('x')) || 0));
    const first = active[0];
    const last = active[active.length - 1];
    const startX = Number(first.get('x')) || 0;
    const endX = Number(last.get('x')) || 0;
    const step = (endX - startX) / (active.length - 1);

    ydoc.transact(() => {
      active.forEach((el, idx) => {
        el.set('x', Math.round(startX + idx * step));
      });
    }, origin);
    return;
  }

  active.sort((a, b) => (Number(a.get('y')) || 0) - (Number(b.get('y')) || 0));
  const first = active[0];
  const last = active[active.length - 1];
  const startY = Number(first.get('y')) || 0;
  const endY = Number(last.get('y')) || 0;
  const step = (endY - startY) / (active.length - 1);

  ydoc.transact(() => {
    active.forEach((el, idx) => {
      el.set('y', Math.round(startY + idx * step));
    });
  }, origin);
}
