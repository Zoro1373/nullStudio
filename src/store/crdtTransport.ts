import * as Y from 'yjs';
import { WebrtcProvider } from 'y-webrtc';
import { ensureAuthSession } from '../utils/authClient';

export type WsDiagnosisOutcome =
  | { action: 'none' }
  | { action: 'offline' }
  | { action: 'revoked'; reason: string }
  | { action: 'deleted' };

/**
 * Probes `/api/rooms/:id` and session auth after a WebSocket handshake failure
 * so unauthorized/revoked/deleted rooms stop reconnect loops cleanly.
 */
export async function probeWsHandshakeFailure(
  roomName: string,
  consecutiveFailures: number
): Promise<WsDiagnosisOutcome> {
  if (typeof fetch !== 'function') {
    return consecutiveFailures >= 4 ? { action: 'offline' } : { action: 'none' };
  }

  try {
    let res = await fetch(`/api/rooms/${encodeURIComponent(roomName)}`, {
      method: 'GET',
      credentials: 'same-origin'
    });

    if (res.status === 401) {
      const auth = await ensureAuthSession();
      if (!auth.authenticated) {
        if (auth.status === 401 || auth.status === 403) {
          return { action: 'revoked', reason: auth.error || 'Session expired or unauthorized' };
        }
      } else {
        res = await fetch(`/api/rooms/${encodeURIComponent(roomName)}`, {
          method: 'GET',
          credentials: 'same-origin'
        });
      }
    }

    if (res.status === 401 || res.status === 403) {
      return { action: 'revoked', reason: 'Room access expired or revoked' };
    }
    if (res.status === 410) {
      return { action: 'deleted' };
    }
    if (res.status === 404) {
      return { action: 'offline' };
    }
    if (res.status >= 500 && consecutiveFailures >= 4) {
      return { action: 'offline' };
    }
    return { action: 'none' };
  } catch {
    return consecutiveFailures >= 4 ? { action: 'offline' } : { action: 'none' };
  }
}

/**
 * Fetches a room-scoped WebRTC secret and initializes a `WebrtcProvider` over same-origin signaling.
 */
export async function createAuthenticatedWebrtcProvider(
  roomName: string,
  ydoc: Y.Doc
): Promise<WebrtcProvider | null> {
  if (typeof window === 'undefined' || typeof fetch !== 'function') {
    return null;
  }

  const res = await fetch(`/api/rooms/${encodeURIComponent(roomName)}/webrtc-config`, {
    method: 'GET',
    credentials: 'same-origin'
  });
  if (!res.ok) {
    return null;
  }

  const cfg = (await res.json()) as {
    roomId?: string;
    webrtcSecret?: string;
    signalingPath?: string;
  };
  if (
    !cfg ||
    typeof cfg.webrtcSecret !== 'string' ||
    cfg.webrtcSecret.length < 32 ||
    typeof cfg.signalingPath !== 'string' ||
    !cfg.signalingPath.startsWith('/webrtc-signal/')
  ) {
    return null;
  }

  const isViteDev = import.meta.env.DEV;
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const prefix = isViteDev ? '/ws' : '';
  const signalingUrl = `${proto}//${window.location.host}${prefix}${cfg.signalingPath}?secret=${encodeURIComponent(cfg.webrtcSecret)}`;

  return new WebrtcProvider(cfg.roomId || roomName, ydoc, {
    signaling: [signalingUrl],
    password: cfg.webrtcSecret
  });
}
