import type { CRDTStore } from '../store/crdt';
import type { CanvasEngine } from '../canvas/controller';
import type { CollaborativeToolbar } from '../components/toolbar';
import type { TelemetryHUD } from '../components/telemetry';
import type { ElementType } from '../types/canvas';

export type ToastType = 'info' | 'success' | 'danger';
export type ShowToastFn = (message: string, type?: ToastType) => void;
export type AddElementFn = (
  store: CRDTStore,
  engine: CanvasEngine,
  type: ElementType,
  color: string
) => void;

export interface AppInstance {
  store: CRDTStore;
  engine: CanvasEngine;
  toolbar: CollaborativeToolbar;
  hud: TelemetryHUD;
  container: HTMLElement;
  textEditorOverlay: HTMLTextAreaElement;
  activeEditingId: string | null;
}
