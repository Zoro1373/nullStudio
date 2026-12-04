import * as React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ConnectionStatus, UserPresence } from '../types/canvas';
import {
  PrimaryMenubarRow,
  toolbarBridge,
  type CanvasTool,
  type PrimaryToolbarCallbacks
} from './TopToolbars';

export type ToolbarCallbacks = PrimaryToolbarCallbacks;

export class CollaborativeToolbar {
  private container: HTMLElement;
  private root: Root | null = null;

  constructor(container: HTMLElement, callbacks: ToolbarCallbacks) {
    this.container = container;
    toolbarBridge.setState({
      primaryCallbacks: callbacks,
      currentTool: 'select',
      currentColor: '#fef08a',
      dualMode: false,
      snapGridActive: false,
      hasSelection: false,
      selectionCount: 0,
      zoom: 1,
      syncStatus: 'connecting',
      peers: [],
      exportBusy: false,
      exportBusyLabel: 'Exporting...'
    });
    this.render();
  }

  public setTool(tool: CanvasTool): void {
    toolbarBridge.setState({ currentTool: tool });
  }

  public setColor(color: string): void {
    toolbarBridge.setState({ currentColor: color });
  }

  public setZoom(zoom: number): void {
    toolbarBridge.setState({ zoom });
    const readout = document.getElementById('zoomReadout');
    if (readout) {
      readout.textContent = `${Math.round(zoom * 100)}%`;
    }
  }

  public setSyncStatus(status: ConnectionStatus): void {
    toolbarBridge.setState({ syncStatus: status });
  }

  public setLocalUser(name: string, color: string): void {
    toolbarBridge.setState({
      localUser: {
        name: name || 'You',
        color: color || '#3b82f6'
      }
    });
  }

  public setPeers(peers: Map<number, UserPresence>): void {
    const list: Array<{ name: string; color: string }> = [];
    for (const peer of peers.values()) {
      if (list.length >= 49) break;
      list.push({
        name: peer.name || 'Peer',
        color: peer.color || '#64748b'
      });
    }
    toolbarBridge.setState({ peers: list });
  }

  public setExportBusy(busy: boolean, label: string = 'Exporting...'): void {
    toolbarBridge.setState({
      exportBusy: busy,
      exportBusyLabel: label
    });
  }

  public setBoardTitle(title: string): void {
    if (title) {
      toolbarBridge.setState({ boardTitle: title });
    }
  }

  public setDualMode(active: boolean): void {
    toolbarBridge.setState({ dualMode: active });
  }

  public updateSelectionState(hasSelection: boolean, selectionCount: number): void {
    toolbarBridge.setState({ hasSelection, selectionCount });
  }

  public destroy(): void {
    if (this.root) {
      this.root.unmount();
      this.root = null;
    }
    this.container.innerHTML = '';
  }

  private render(): void {
    if (!this.root) {
      this.root = createRoot(this.container);
    }
    this.root.render(React.createElement(PrimaryMenubarRow));
  }
}
