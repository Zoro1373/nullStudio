# Security Policy & Implemented Controls

This document describes the security controls currently implemented in **NullStudio (Collaborative Canvas 2.0)** across Phases 1–2.

---

## 1. Authentication & Session Management

- **Signed `HttpOnly` Sessions (`ns_session`)**:
  - Sessions are minted server-side in `server.js` / `lib/roomAuth.js`, signed with HMAC-SHA256 (`SESSION_SECRET`), and stored in `data/sessions.json`.
  - Session cookies use `HttpOnly; SameSite=Lax; Path=/` and include the `Secure` attribute on HTTPS requests and whenever `NODE_ENV=production`.
  - Expired sessions and expired room grants are automatically pruned on startup, before saving `data/sessions.json`, and on a periodic 10-minute background interval.
- **Secret Management**:
  - In `NODE_ENV=production`, `initSecurityConfig()` fails closed at startup if `SESSION_SECRET` is missing, shorter than 32 characters, or matches weak/repeated patterns, without logging secret values.
  - `.env`, `data/`, `data/sessions.json`, `uploads/`, and `*.bak` backup files are ignored via `.gitignore` and untracked in Git.

## 2. Authorization, Room RBAC & Share Links

- **Server-Side RBAC**:
  - Room roles (`owner`, `admin`, `editor`, `viewer`) are resolved strictly from server state (`rooms.json`, session `grants`, or `ADMIN_KEY`). Client-supplied query parameters (`?role=`, `?user=`) are never trusted for permissions.
  - Read-only `viewer` sessions are enforced on HTTP (`POST /api/upload`, `DELETE /api/rooms/:id`, backups, shares) and at the WebSocket protocol level (Yjs `syncStep2` and incremental `update` mutations from viewers are dropped server-side).
- **Revocable, Scoped Share Tokens**:
  - Room owners and admins can mint HMAC-signed share tokens scoped to a specific `roomId`, `role` (`editor` or `viewer`), unique `jti`, and expiration (`POST /api/rooms/:id/share`).
  - Tokens are exchanged via `POST /api/auth/exchange` into server-side session grants, and `?share=` / `?token=` URL parameters are stripped from the browser address bar after exchange.
  - Revoking a share token (`DELETE /api/rooms/:id/share/:jti`) records the `jti` revocation, removes matching session grants, and immediately closes active Yjs and WebRTC signaling WebSockets for that `jti` (`4403`). Deleting a room closes active sockets (`4410`) and cleans up room backups and uploads.
- **Ownerless Legacy Room Protection**:
  - `migrateLegacyRoomsStore()` backs up legacy `rooms.json` (`.pre-auth.bak`) idempotently and marks pre-auth rooms `ownerId: null` and `legacyUnowned: true`.
  - Normal visitors cannot view, claim, edit, or delete legacy ownerless rooms; only `ADMIN_KEY` or an admin-issued share token grants access.

## 3. CSRF, Origin & CORS Enforcement

- **Strict Same-Origin / Allowlist Checks**:
  - `isOriginAllowed()` validates `Origin` against the request's expected same-origin (`Host` + protocol) and explicitly configured `ALLOWED_ORIGINS`. Wildcard `*` CORS is never used.
  - In development (`NODE_ENV !== 'production'`), `initSecurityConfig()` adds the local Vite dev server origin (`http://localhost:5173`, `http://127.0.0.1:5173`, `http://[::1]:5173`, or `VITE_PORT`/`VITE_DEV_ORIGIN`). In `NODE_ENV=production`, dev origins are never added.
- **State-Changing CSRF Blocking**:
  - `validateCsrfAndOrigin()` in `lib/requestSecurity.js` blocks `Sec-Fetch-Site: cross-site`, rejects disallowed `Origin` or `Referer` headers, and rejects state-changing (`POST`, `PUT`, `PATCH`, `DELETE`) session-cookie requests missing both `Origin` and `Referer` (`403`).
  - WebSocket upgrades require a valid `Origin` header matching `isOriginAllowed()` (`403`).

## 4. Security Headers & Content Security Policy (CSP)

- `getSecurityHeaders()` attaches hardened headers to all HTTP responses (`server.js`):
  - `Content-Security-Policy`: `default-src 'self'`; `script-src 'self'` (no `unsafe-eval`, no script `unsafe-inline`; PixiJS v8 uses `pixi.js/unsafe-eval`); `worker-src 'self' blob:`; `style-src 'self' 'unsafe-inline' https://fonts.googleapis.com`; `font-src 'self' https://fonts.gstatic.com data:`; `img-src 'self' blob: data:`; `connect-src 'self' <same-origin ws/wss> blob: https://fonts.googleapis.com https://fonts.gstatic.com`; `media-src 'self' blob:`; `manifest-src 'self'`; `object-src 'none'`; `base-uri 'self'`; `form-action 'self'`; `frame-ancestors 'none'`.
  - `X-Content-Type-Options: nosniff`
  - `X-Frame-Options: DENY`
  - `Referrer-Policy: strict-origin-when-cross-origin`
  - `Permissions-Policy` disabling unused sensitive browser APIs (`camera`, `microphone`, `geolocation`, `payment`, `usb`, `magnetometer`, `gyroscope`, `accelerometer`)
  - `Strict-Transport-Security: max-age=31536000; includeSubDomains` on HTTPS / `NODE_ENV=production`

## 5. Configurable Rate Limiting & Proxy Trust

- `lib/rateLimiter.js` enforces bounded (`maxEntries: 10000`), automatically pruned per-IP rate limits returning `429 Too Many Requests` with `Retry-After` on:
  - Auth routes (`/api/auth/admin`, `/api/auth/session`, `/api/auth/exchange`)
  - Room creation and deletion (`POST /api/rooms`, `DELETE /api/rooms/:id`)
  - Binary uploads (`POST /api/upload`), AI routes (`/api/ai/*`), and integration routes (`/api/integrations/*`)
  - WebSocket upgrades (`wss` and `webrtcWss`)
- `X-Forwarded-For` is ignored unless `TRUST_PROXY=true` (and optional `TRUSTED_PROXY_IPS`) is explicitly configured. All limits are configurable via environment variables documented in `.env.example`.

## 6. Input, Room, Backup, Upload & WebRTC Hardening

- **Room ID & Path Validation**: All HTTP routes, WebSocket upgrades, and Yjs persistence paths validate room IDs against `/^[a-zA-Z0-9_-]{1,80}$/` and reject raw-path `..` / `%2e%2e` / `\\` / `\0` traversal attempts (`400`).
- **Body Size & JSON Validation**: `readJsonBody()` enforces per-route byte limits (`413 Payload Too Large`), JSON nesting depth bounds, and recursive prototype-pollution key rejection (`__proto__`, `constructor`, `prototype`), plus field type and length checks.
- **Backup Restore Validation**: `POST /api/rooms/:id/backup` validates `validateBackupPayload()` (only `snapshotBase64`, strict base64, size cap `1.5 MB` binary / `2 MB` JSON, valid Yjs update limited to `elements`, `activities`, `voting`, `frames`, and `<= 5000` `Y.Map` elements).
- **Upload Signature & Access Control**: `POST /api/upload` requires write access to a valid `roomId`, enforces a `10 MB` cap, verifies image binary magic bytes (`PNG`, `JPEG`, `GIF`, `WebP`), and records room ownership in `data/uploads.json` so `GET /uploads/:filename` is accessible only to authorized members of that room.
- **Content & Export Sanitization**: `src/utils/sanitize.ts` provides HTML escaping (`escapeHtml`), CSS color validation (`sanitizeCssColor`), image URL scheme enforcement (`sanitizeImageUrl` blocking `data:`, `;base64,`, `javascript:`, `//`), and RFC-4180 CSV formula-injection neutralization (`escapeCsvCell` in client exports and `scripts/export_benchmarks.js`).
- **SSRF & Admin-Gated Outbound Integrations**: `/api/integrations/execute-http` and `/api/integrations/notify` require `session.isAdmin` and route outbound requests through `safePinnedHttpRequest()`, blocking loopback, private/ULA/link-local/metadata IPv4/IPv6 ranges, DNS rebinding via pinned lookup, and HTTP redirects.
- **Authenticated Same-Origin WebRTC**: WebRTC is disabled by default (`enableWebrtc: false`). Enabling it fetches a room-scoped `webrtcSecret` from `GET /api/rooms/:id/webrtc-config` (authorized same-room members only) and connects to the same-origin `/webrtc-signal/:roomId` relay with AES-GCM encryption, blocking unauthenticated, wrong-secret, unencrypted, or cross-room signaling (`401`/`403`/`4403`).
- **Safe Error Handling**: HTTP and WebSocket error responses return generic client messages without stack traces, internal exception details, or server filesystem paths.
