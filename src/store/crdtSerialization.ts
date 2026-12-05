import * as Y from 'yjs';
import {
  type CanvasElement,
  type CommentItem,
  type ConflictRecord,
  type ElementType,
  type SnapshotMeta,
  type TaskData
} from '../types/canvas';

const STRESS_PALETTE = ['#fef08a', '#bbf7d0', '#fbcfe8', '#bfdbfe', '#fed7aa', '#ddd6fe'];

/**
 * Safely parses a JSON-serialized Yjs field, returning `undefined` on invalid input.
 */
export function parseJsonField<T>(raw: unknown, fieldName: string): T | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw !== 'string') return raw as T;
  try {
    return JSON.parse(raw) as T;
  } catch (err) {
    console.warn(`[CRDTStore] Failed to parse JSON for "${fieldName}":`, err);
    return undefined;
  }
}

/**
 * Projects a nested Yjs element map into an immutable `CanvasElement` snapshot.
 */
export function projectCanvasElement(
  nested: Y.Map<unknown>,
  id: string,
  now: number,
  conflict: ConflictRecord | undefined,
  flashUntil: number | undefined
): CanvasElement | null {
  const isDeleted = Boolean(nested.get('deleted'));
  if (isDeleted) return null;

  const rawText = nested.get('text');
  const textStr = rawText instanceof Y.Text ? rawText.toString() : String(rawText || '');

  const task = parseJsonField<TaskData>(nested.get('task'), 'element.task');
  const comments = parseJsonField<CommentItem[]>(nested.get('comments'), 'element.comments');
  const reactions = parseJsonField<Record<string, string[]>>(nested.get('reactions'), 'element.reactions');
  const votes = parseJsonField<Record<string, number>>(nested.get('votes'), 'element.votes');

  return {
    id,
    type: (nested.get('type') as ElementType) || 'sticky',
    x: Number(nested.get('x')) || 0,
    y: Number(nested.get('y')) || 0,
    width: Number(nested.get('width')) || 200,
    height: Number(nested.get('height')) || 140,
    color: String(nested.get('color') || '#fef08a'),
    text: textStr,
    zIndex: Number(nested.get('zIndex')) || 0,
    deleted: isDeleted,
    fromId: nested.get('fromId') ? String(nested.get('fromId')) : undefined,
    toId: nested.get('toId') ? String(nested.get('toId')) : undefined,
    connectorType: nested.get('connectorType') as CanvasElement['connectorType'],
    connectorStyle: nested.get('connectorStyle') as CanvasElement['connectorStyle'],
    connectorLabel: nested.get('connectorLabel') ? String(nested.get('connectorLabel')) : undefined,
    arrowStart: nested.has('arrowStart') ? Boolean(nested.get('arrowStart')) : undefined,
    arrowEnd: nested.has('arrowEnd') ? Boolean(nested.get('arrowEnd')) : undefined,
    rotation: nested.has('rotation') ? Number(nested.get('rotation')) : undefined,
    opacity: nested.has('opacity') ? Number(nested.get('opacity')) : undefined,
    locked: nested.has('locked') ? Boolean(nested.get('locked')) : undefined,
    hidden: nested.has('hidden') ? Boolean(nested.get('hidden')) : undefined,
    groupId: nested.get('groupId') ? String(nested.get('groupId')) : undefined,
    borderStyle: nested.get('borderStyle') as CanvasElement['borderStyle'],
    borderWidth: nested.has('borderWidth') ? Number(nested.get('borderWidth')) : undefined,
    borderColor: nested.get('borderColor') ? String(nested.get('borderColor')) : undefined,
    fontSize: nested.has('fontSize') ? Number(nested.get('fontSize')) : undefined,
    fontFamily: nested.get('fontFamily') ? String(nested.get('fontFamily')) : undefined,
    textAlign: nested.get('textAlign') as CanvasElement['textAlign'],
    imageUrl: nested.get('imageUrl') ? String(nested.get('imageUrl')) : undefined,
    imageCaption: nested.get('imageCaption') ? String(nested.get('imageCaption')) : undefined,
    task,
    comments,
    reactions,
    votes,
    conflict,
    flashUntil: flashUntil && flashUntil > now ? flashUntil : undefined
  };
}

/**
 * Restores an encoded binary Yjs snapshot into `targetElements` inside the current transaction.
 */
export function applySnapshotStateToElements(
  snap: SnapshotMeta,
  targetElements: Y.Map<Y.Map<unknown>>
): void {
  if (!snap.updateData) return;
  const tempDoc = new Y.Doc();
  Y.applyUpdate(tempDoc, snap.updateData);
  const snapElements = tempDoc.getMap<Y.Map<unknown>>('elements');

  targetElements.forEach((el, id) => {
    if (!snapElements.has(id)) {
      el.set('deleted', true);
    }
  });

  snapElements.forEach((snapEl, id) => {
    let current = targetElements.get(id);
    if (!current) {
      current = new Y.Map<unknown>();
      targetElements.set(id, current);
    }
    current.set('id', snapEl.get('id'));
    current.set('type', snapEl.get('type') || 'sticky');
    current.set('x', snapEl.get('x') || 0);
    current.set('y', snapEl.get('y') || 0);
    current.set('width', snapEl.get('width') || 200);
    current.set('height', snapEl.get('height') || 140);
    current.set('color', snapEl.get('color') || '#fef08a');

    const rawText = snapEl.get('text');
    const textVal = rawText instanceof Y.Text ? rawText.toString() : String(rawText || '');
    const ytext = new Y.Text();
    ytext.insert(0, textVal);
    current.set('text', ytext);

    current.set('zIndex', snapEl.get('zIndex') || 1);
    current.set('deleted', Boolean(snapEl.get('deleted')));
    if (snapEl.get('fromId')) current.set('fromId', snapEl.get('fromId'));
    if (snapEl.get('toId')) current.set('toId', snapEl.get('toId'));
  });

  tempDoc.destroy();
}

/**
 * Exports active canvas elements into a structured Markdown document.
 */
export function exportCanvasToMarkdown(
  roomName: string,
  elements: Iterable<CanvasElement>
): string {
  const list = Array.from(elements)
    .filter((e) => !e.deleted)
    .sort((a, b) => a.y - b.y || a.x - b.x);

  let md = `# Collaborative Canvas Notes Export\n`;
  md += `*Room: ${roomName} | Exported: ${new Date().toLocaleString()}*\n\n`;

  const stickies = list.filter((e) => e.type === 'sticky' || e.type === 'text');
  const shapes = list.filter((e) => e.type === 'rectangle' || e.type === 'circle');
  const connectors = list.filter((e) => e.type === 'connector');

  md += `## Sticky Notes (${stickies.length})\n`;
  for (const note of stickies) {
    const taskMeta = note.task ? ` [Task: ${note.task.status} | Priority: ${note.task.priority}]` : '';
    md += `- **[${note.color}]** ${note.text.replace(/\n/g, ' ')}${taskMeta} *(at ${note.x}, ${note.y})*\n`;
  }

  if (shapes.length > 0) {
    md += `\n## Shapes & Workflow Nodes (${shapes.length})\n`;
    for (const shape of shapes) {
      md += `- **${shape.type.toUpperCase()}** [${shape.color}]: ${shape.text || '(empty)'} *(${shape.width}x${shape.height})*\n`;
    }
  }

  if (connectors.length > 0) {
    md += `\n## Connectors (${connectors.length})\n`;
    for (const conn of connectors) {
      md += `- Arrow from \`#${conn.fromId?.slice(0, 8)}\` ──► \`#${conn.toId?.slice(0, 8)}\`\n`;
    }
  }

  return md;
}

/**
 * Populates a grid of `count` mixed stress-test elements inside an existing transaction.
 */
export function insertStressTestElements(
  elements: Y.Map<Y.Map<unknown>>,
  count: number,
  centerX: number,
  centerY: number
): void {
  const types: ElementType[] = ['sticky', 'rectangle', 'circle'];
  const cols = Math.ceil(Math.sqrt(count));
  const spacingX = 260;
  const spacingY = 180;
  const startX = centerX - (cols * spacingX) / 2;
  const startY = centerY - (cols * spacingY) / 2;
  let currentZ = elements.size + 1;

  for (let i = 0; i < count; i++) {
    const id = `stress_${Date.now()}_${i}`;
    const row = Math.floor(i / cols);
    const col = i % cols;
    const x = startX + col * spacingX;
    const y = startY + row * spacingY;
    const type = types[i % types.length];
    const color = STRESS_PALETTE[i % STRESS_PALETTE.length];

    const nested = new Y.Map<unknown>();
    nested.set('id', id);
    nested.set('type', type);
    nested.set('x', x);
    nested.set('y', y);
    nested.set('width', type === 'circle' ? 120 : 220);
    nested.set('height', type === 'circle' ? 120 : 140);
    nested.set('color', color);

    const ytext = new Y.Text();
    ytext.insert(0, `#${i + 1} (${type})`);
    nested.set('text', ytext);

    nested.set('zIndex', currentZ++);
    nested.set('deleted', false);

    elements.set(id, nested);
  }
}
