export type ServerRoomRole = 'owner' | 'admin' | 'editor' | 'viewer';

export interface AuthSessionStatus {
  authenticated: boolean;
  userId: string | null;
  isAdmin: boolean;
  status?: number;
  error?: string;
}

export interface RoomAccessRecord {
  id: string;
  name: string;
  owner: string;
  workspace: string;
  createdAt: number;
  updatedAt: number;
  legacyUnowned?: boolean;
  activePeers?: number;
  myRole: ServerRoomRole;
  activeShareCount?: number;
}

export interface ShareTokenSummary {
  jti: string;
  role: 'editor' | 'viewer';
  createdAt: number;
  expiresAt: number;
  revoked: boolean;
}

let inFlightSessionPromise: Promise<AuthSessionStatus> | null = null;

export async function ensureAuthSession(): Promise<AuthSessionStatus> {
  if (inFlightSessionPromise) return inFlightSessionPromise;
  inFlightSessionPromise = (async () => {
    try {
      const res = await fetch('/api/auth/session', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: '{}'
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return {
          authenticated: false,
          userId: null,
          isAdmin: false,
          status: res.status,
          error: data?.error || `HTTP ${res.status}`
        };
      }
      return {
        authenticated: Boolean(data.authenticated),
        userId: typeof data.userId === 'string' ? data.userId : null,
        isAdmin: Boolean(data.isAdmin),
        status: res.status
      };
    } catch {
      return {
        authenticated: false,
        userId: null,
        isAdmin: false,
        status: 0,
        error: 'Unable to reach server'
      };
    } finally {
      inFlightSessionPromise = null;
    }
  })();
  return inFlightSessionPromise;
}

export async function unlockAdminSession(
  adminKey: string
): Promise<{ ok: boolean; error?: string; isAdmin?: boolean }> {
  const res = await fetch('/api/auth/admin', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ adminKey })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return { ok: false, error: data?.error || `HTTP ${res.status}` };
  }
  return { ok: true, isAdmin: Boolean(data?.isAdmin) };
}

export async function exchangeShareToken(
  tokenOrUrl: string,
  roomId?: string
): Promise<{ ok: boolean; roomId?: string; role?: 'editor' | 'viewer'; error?: string }> {
  let token = tokenOrUrl.trim();
  // Allow users to paste a full share URL or raw token cleanly
  if (/^https?:\/\//i.test(token) || token.includes('?')) {
    try {
      const parsed = new URL(token, window.location.origin);
      const qTok = parsed.searchParams.get('share') || parsed.searchParams.get('token');
      if (qTok) token = qTok.trim();
    } catch {
      // fall through using raw string
    }
  }

  const res = await fetch('/api/auth/exchange', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token, roomId })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return { ok: false, error: data?.error || `HTTP ${res.status}` };
  }
  return {
    ok: true,
    roomId: typeof data.roomId === 'string' ? data.roomId : roomId,
    role: data.role === 'viewer' ? 'viewer' : 'editor'
  };
}

export function stripShareParamsFromAddressBar(): void {
  if (typeof window === 'undefined' || !window.history?.replaceState) return;
  const params = new URLSearchParams(window.location.search);
  let modified = false;
  for (const key of ['share', 'token', 'role']) {
    if (params.has(key)) {
      params.delete(key);
      modified = true;
    }
  }
  if (modified) {
    const qs = params.toString();
    const nextUrl = `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash || ''}`;
    window.history.replaceState(null, '', nextUrl);
  }
}

export async function fetchRoomAccess(
  roomId: string
): Promise<{ ok: boolean; status: number; room?: RoomAccessRecord; error?: string }> {
  const res = await fetch(`/api/rooms/${encodeURIComponent(roomId)}`, {
    method: 'GET',
    credentials: 'same-origin'
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.room) {
    return { ok: false, status: res.status, error: data?.error || `HTTP ${res.status}` };
  }
  return { ok: true, status: res.status, room: data.room as RoomAccessRecord };
}

export async function createRoomShareLink(
  roomId: string,
  role: 'editor' | 'viewer',
  ttlSeconds: number = 24 * 60 * 60
): Promise<{ ok: boolean; token?: string; jti?: string; expiresAt?: number; error?: string }> {
  const res = await fetch(`/api/rooms/${encodeURIComponent(roomId)}/share`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ role, ttlSeconds })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.token) {
    return { ok: false, error: data?.error || `HTTP ${res.status}` };
  }
  return {
    ok: true,
    token: String(data.token),
    jti: String(data.jti),
    expiresAt: Number(data.expiresAt)
  };
}

export async function listRoomShareLinks(roomId: string): Promise<ShareTokenSummary[]> {
  const res = await fetch(`/api/rooms/${encodeURIComponent(roomId)}/shares`, {
    method: 'GET',
    credentials: 'same-origin'
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !Array.isArray(data?.shares)) return [];
  return data.shares as ShareTokenSummary[];
}

export async function revokeRoomShareLink(
  roomId: string,
  jti: string
): Promise<{ ok: boolean; error?: string }> {
  const res = await fetch(
    `/api/rooms/${encodeURIComponent(roomId)}/share/${encodeURIComponent(jti)}`,
    {
      method: 'DELETE',
      credentials: 'same-origin'
    }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return { ok: false, error: data?.error || `HTTP ${res.status}` };
  }
  return { ok: true };
}
