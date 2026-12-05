# Collaborative Canvas 2.0
### Hybrid WebGL Studio, Offline-First CRDT Workspace & Workflow Canvas

Collaborative Canvas 2.0 combines an **Obsidian Studio** React + Radix Menubar interface (Launch Reel, Landing Page, and live Room Dashboard) with a **stacked PixiJS v8 WebGL + Canvas 2D Hybrid Studio**, **offline-first Yjs CRDT synchronization**, **visible Workflow Execution & Dead-Letter Queue tooling**, **heuristic workspace synthesis**, and **off-thread Web Worker media & export pipelines**.

---

## Core Features

### 1. Navigation, Auth & Room Management
- **Launch Reel & Landing Page**: Staged intro reel (`?room` absent, no `#dashboard`), workspace hero, tilted preview carousel, template quick-launch (`POST /api/rooms`), and light/dark theme toggle.
- **Signed Sessions & Room RBAC**: Server-minted `HttpOnly` sessions (`ns_session`), per-room ownership (`owner`, `admin`, `editor`, `viewer`), and revocable HMAC-signed room share links (`POST /api/rooms/:id/share`, `POST /api/auth/exchange`, `DELETE /api/rooms/:id/share/:jti`).
- **Live Room Dashboard (`#dashboard`)**: Backed by `GET /api/rooms`, `POST /api/rooms`, and `DELETE /api/rooms/:id` with workspace filtering, live deletion guards (`4410` WebSocket close + local `board-v1-<room>` IndexedDB cleanup), and legacy ownerless room protection.

### 2. Real-Time Multiplayer & Offline-First CRDT
- **Yjs CRDT Single Source of Truth**: Deterministic convergence via `y-websocket` relay (`server.js` + `lib/wsServer.js`) and local IndexedDB persistence (`y-indexeddb`), plus optional authenticated `y-webrtc` same-origin signaling (`/webrtc-signal/:roomId`).
- **Character-Level Text Merging & Isolated Undo**: Concurrent offline edits to sticky notes merge via `Y.Text`, while `Ctrl+Z` / `Cmd+Z` scopes strictly to `localOrigin` and `ORIGINS.RESTORE`.
- **Interactive Conflict Badges**: Concurrent scalar collisions (`x`, `y`, `width`, `height`, `color`) surface a `#dc2626` Conflict Badge with 1-click restore via `ORIGINS.RESTORE`.
- **Awareness & Collaboration**: Live multiplayer cursors, header avatar chips, comment threads, emoji reactions, voting sessions, tasks, and activity log.

### 3. Dual-Row Studio Toolbars & Hybrid Canvas Engine
- **Top Menubar & Workflow Row**: Radix UI `<Menubar>` for File, Insert, View, Arrange, Simulate, Team, Export, Theme, Sync pill, Share modal, and Back to Dashboard, paired with the Workflow Execution Bar (`Dry-Run`, `Live Run`, `Chaos`, `Templates`, `Builder`, `DLQ Inbox`).
- **`#gpu-stage` (PixiJS v8 WebGL) + `#overlay-stage` (Canvas 2D)**: Viewport-culled `SpatialGrid` rendering (`60+ FPS`), theme-synced background dot grid, resize/rotate gizmos, alignment guides, Conflict Badges, radar minimap, and 16 templates in `src/templates/gallery.ts`.
- **Heuristic AI & Workflow Tools**: AI Workflow Builder (`POST /api/ai/generate-workflow`) and Canvas Synthesize Drawer (`POST /api/ai/summarize`, `POST /api/ai/cluster`, duplicate detection, action-item extraction, and mindmap layout) run deterministic rule-based heuristics.

### 4. Off-Main-Thread Workers & Server Persistence
- **WebP Media Pipeline (`mediaWorker.ts` -> `POST /api/upload?roomId=...`)**: Compresses uploaded/dropped images to WebP off-thread, validates image signatures, stores them under `/uploads/` with room-scoped access checks (`GET /uploads/*`), and blocks inline `data:` / `;base64,` URLs from entering `Y.Doc`.
- **Dedicated Export Worker (`exportWorker.ts`)**: Generates PNG, SVG (`escapeHtml()`-sanitized), and JSON v2 exports off the main thread.
- **Server Persistence & Hardening**: Append-only CRDT journal & snapshot compaction (`data/backups/`), SSRF-hardened pinned HTTP proxy (`lib/ssrfGuard.js`), CSRF/Origin/CSP enforcement, and configurable rate limiting. See [`SECURITY.md`](./SECURITY.md) for the full security control summary.

---

## Architecture & Module Layout

```text
server.js                      # HTTP/WS entry point wiring security, persistence, routes & startup
lib/
  roomAuth.js                  # Signed session/share tokens, cookie formatting, Origin checks, legacy migration
  rateLimiter.js               # Bounded per-IP sliding-window rate limiter & proxy trust config
  requestSecurity.js           # CSP/security headers, CSRF checks, bounded JSON & backup validation
  ssrfGuard.js                 # Private/reserved IP blocking & DNS-pinned outbound HTTP client
  serverState.js               # Rooms, sessions, uploads metadata stores & live socket registries
  crdtPersistence.js           # Non-blocking async Yjs journal + compacted snapshot adapter
  httpHelpers.js               # MIME map, image magic-byte check, CORS, JSON & auth response helpers
  authRoutes.js                # /api/auth/* (session, admin unlock, logout, share token exchange)
  uploadRoutes.js              # /api/upload & room-scoped /uploads/* media delivery
  roomRoutes.js                # /api/rooms/* (CRUD, share management, WebRTC config, backup/restore)
  integrationAiRoutes.js       # /api/integrations/* (admin + SSRF guarded) & /api/ai/* heuristics
  staticRoutes.js              # Hardened static asset serving for dist/ & allowlisted root files
  wsServer.js                  # Authenticated Yjs WebSocket relay (viewer RBAC) & /webrtc-signal/*

src/
  main.ts                      # App lifecycle orchestrator (Launch Reel, Landing, Dashboard, Canvas)
  app/                         # Extracted workspace orchestration modules
    types.ts                   # Shared AppInstance, toast, and callback types
    toast.ts                   # Transient toast notifications
    shareModal.ts              # Owner/admin share link generator & revocation modal
    textEditorOverlay.ts       # Floating inline textarea synced to Y.Text diffs
    mediaActions.ts            # Image file validation, WebP upload & element insertion
    workerSim.ts               # 1,000-worker cursor & CRDT position simulation loop
    secondaryClient.ts         # Dual-client ("Bob") CRDT workspace setup
    keyboardShortcuts.ts       # Global canvas hotkeys (undo/redo, tools, grouping, fit)
    primaryToolbarWiring.ts    # Primary toolbar actions, exports & starter board seeding
  store/
    crdt.ts                    # CRDTStore (Y.Doc, UndoManager, awareness, conflicts, IndexedDB)
    crdtSerialization.ts       # Y.Map -> CanvasElement projection, Markdown export, snapshots
    crdtGeometry.ts            # Transactional align & distribute helpers
    crdtTransport.ts           # WS handshake diagnostics & authenticated WebRTC bootstrap
  canvas/
    controller.ts              # CanvasEngine hybrid WebGL + Canvas 2D interaction controller
    gpuStage.ts                # PixiJS v8 WebGL stage (pixi.js/unsafe-eval for strict CSP)
    renderer2d.ts              # Canvas 2D grid, frames, connectors, gizmos, cursors & minimap
    hitTesting.ts              # SpatialGrid + connector Bezier/elbow & handle hit-testing
    spatialIndex.ts            # 2D spatial grid acceleration
  components/                  # LandingPage, DashboardView, LaunchReel, Toolbar, StudioRail, Drawers
  workflow/                    # DAG execution engine, generator & templates
  utils/                       # authClient, mediaPipeline, exportImport, sanitize, errors, indexedDb
  workers/                     # mediaWorker.ts & exportWorker.ts
```

---

## Setup & Quick Start

### Prerequisites
- Node.js v18+
- npm v9+

### 1. Install Dependencies & Configure Environment
```bash
npm install
cp .env.example .env
```

See [`.env.example`](./.env.example) and [`SECURITY.md`](./SECURITY.md) for all configuration options (do **not** commit `.env`):
- `PORT` (default `3000`) & `HOST` (default `127.0.0.1`) — server listen address
- `NODE_ENV` — `development` or `production`
- `ALLOWED_ORIGINS` — comma-separated allowed browser origins (cross-origin production setups; Vite dev origins are permitted automatically when `NODE_ENV !== 'production'`)
- `SESSION_SECRET` — **required in production** (`>= 32` characters, cryptographically random)
- `ADMIN_KEY` — optional admin key for managing/sharing ownerless legacy rooms or outbound integrations
- `TRUST_PROXY` (`false` default), `TRUSTED_PROXY_IPS`, and `RATE_LIMIT_*` — proxy trust and per-bucket rate limits
- `DATA_DIR` / `BACKUPS_DIR` / `DATA_ROOT` / `UPLOADS_DIR` & `BACKUP_INTERVAL_MS` — storage paths and backup cadence
- `GEMINI_API_KEY`, `SLACK_WEBHOOK_URL`, `TEAMS_WEBHOOK_URL`, `WEBHOOK_SIGNING_SECRET` — optional external provider/webhook env settings

### 2. Development Mode
Run backend HTTP/WebSocket server (`server.js`) and Vite dev server (`vite.js`, proxying `/api`, `/uploads`, and `/ws` to `127.0.0.1:3000`):
```bash
# Unified launcher (starts server.js + Vite together)
npm run dev

# Or run separately in two terminals:
npm run dev:server
npm run dev:client
```

### 3. Production Build & Unified Server
```bash
npm run lint
npm run typecheck
npm run build
npm start
```
Then open `http://127.0.0.1:3000` (or `http://localhost:3000/?room=standup` across tabs to test live collaboration).

---

## Available npm Scripts & Tests

```bash
npm run dev                        # Start backend server + Vite dev server together
npm run dev:server                 # Start backend HTTP/WebSocket server only
npm run dev:client                 # Start Vite dev server only
npm run start                      # Serve production dist/ + HTTP/WebSocket APIs (alias: npm run relay)
npm run share:legacy               # Mint share links for legacy ownerless rooms
npm run lint                       # ESLint check across repo (0 errors, 0 warnings)
npm run typecheck                  # Strict TypeScript compiler check (tsc --noEmit)
npm run build                      # Production Vite + PWA bundle into dist/
npm test                           # 7 mandatory CRDT acceptance cases
npm run test:features              # 6 feature & integration suites
npm run test:fuzz                  # Randomized 3-doc CRDT fuzz convergence test
npm run test:load                  # 10-client concurrent CRDT load test
npm run test:scale                 # SpatialGrid & CRDT micro-benchmark up to 10,000 objects
npm run test:1000                  # 1,000-worker spatial simulation & live WS broadcast benchmark
npm run test:security              # Auth, RBAC, share tokens, CSRF, CSP, SSRF & rate-limit suite
npm run test:visitor               # Live headless browser E2E visitor & 404/403 entry paths
npm run test:all                   # Runs core unit, feature, security, scale, load & 1000-worker suites
node tests/crdt_convergence.test.js # Convergence matrix test
node tests/e2e/phase5_chaos_perf.mjs # Live multi-browser E2E chaos, undo & 60+ FPS stress test
```

---

## Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `Ctrl+Z` / `Cmd+Z` | Undo last personal change (`localOrigin` & `ORIGINS.RESTORE`) |
| `Ctrl+Y` / `Cmd+Y` | Redo last personal change |
| `Ctrl+D` / `Cmd+D` | Duplicate selected elements |
| `Ctrl+G` / `Cmd+G` | Group selected elements (`Ctrl+Shift+G` to ungroup) |
| `Ctrl+A` / `Cmd+A` | Select all elements |
| `Delete` / `Backspace` | Soft-delete selected elements |
| `Space + Drag` | Pan camera |
| `Wheel` | Zoom in / Zoom out |
| `0` or `Shift+1` | Fit content to screen |
| `V / N / R / C / T / L / F / H` | Select / Sticky / Box / Circle / Text / Connector / Frame / Pan |
| `Escape` | Clear selection / Return to select tool |
