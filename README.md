# Collaborative Canvas 2.0
### Hybrid WebGL Studio, Offline-First CRDT Workspace & Workflow Canvas

Collaborative Canvas 2.0 combines an **Obsidian Studio** React + Radix Menubar interface (Launch Reel, Landing Page, and live Room Dashboard) with a **stacked PixiJS v8 WebGL + Canvas 2D Hybrid Studio**, **offline-first Yjs CRDT synchronization**, **visible Workflow Execution & Dead-Letter Queue tooling**, **heuristic workspace synthesis**, and **off-thread Web Worker media & export pipelines**.

---

## Core Features

### 1. Navigation & Real Room Management
- **Launch Reel & Landing Page**: Staged intro reel (`?room` absent, no `#dashboard`), workspace hero, tilted preview carousel, template quick-launch (creates a room via `POST /api/rooms` first), and light/dark theme toggle.
- **Live Room Dashboard (`#dashboard`)**: Backed by `GET /api/rooms`, `POST /api/rooms`, and `DELETE /api/rooms/:id` with workspace filtering (`workspace` metadata, default `Core Studio`), real activity timestamps, honest empty/error/retry states, and live room-deletion guards (WebSocket close code `4410` + local `board-v1-<room>` IndexedDB cleanup).

### 2. Real-Time Multiplayer & Offline-First CRDT
- **Yjs CRDT Single Source of Truth**: Deterministic convergence via `y-websocket` relay (`server.js`) and local IndexedDB persistence (`y-indexeddb`), plus optional `y-webrtc` toggle.
- **Character-Level Text Merging & Isolated Undo**: Concurrent offline edits to sticky notes merge via `Y.Text`, while `Ctrl+Z` / `Cmd+Z` scopes strictly to `localOrigin` and `ORIGINS.RESTORE`.
- **Interactive Conflict Badges**: Concurrent scalar collisions (`x`, `y`, `width`, `height`, `color`) surface a red `#dc2626` Conflict Badge with 1-click restore via `ORIGINS.RESTORE` (itself undoable with `Ctrl+Z`).
- **Awareness & Collaboration**: Live multiplayer cursors, header avatar chips, comment threads, emoji reactions, voting sessions, tasks, and activity log.

### 3. Dual-Row Studio Toolbars & Hybrid Canvas Engine
- **Top Menubar & Workflow Row**: Radix UI `<Menubar>` for File, Insert, View, Arrange, Simulate, Team, Export, Theme, Sync pill, and Back to Dashboard, paired with a visible Workflow Execution Bar (`Dry-Run`, `Live Run`, `Chaos`, `Templates`, `Builder`, `DLQ Inbox` with replay & dismiss).
- **`#gpu-stage` (PixiJS v8 WebGL) + `#overlay-stage` (Canvas 2D)**: Viewport-culled `SpatialGrid` rendering, live theme-synced background/dot grid, marquee/resize/rotate handles, alignment guides, Conflict Badges, radar minimap, and 16 merged templates in `src/templates/gallery.ts`.
- **Rule-Based / Heuristic AI Tools**: AI Workflow Builder (`POST /api/ai/generate-workflow`) and Canvas Synthesize Drawer (`POST /api/ai/summarize`, `POST /api/ai/cluster`, duplicate detection, action-item extraction, and mindmap layout) run deterministic rule-based heuristics (no external LLM calls).

### 4. Off-Main-Thread Workers & Server Persistence
- **WebP Media Pipeline (`mediaWorker.ts` -> `POST /api/upload`)**: Compresses dropped/uploaded images to WebP off-thread, saves them under `/uploads/`, and enforces a strict `CRDTStore` guard blocking inline `data:` / `;base64,` URLs from entering `Y.Doc`.
- **Dedicated Export Worker (`exportWorker.ts`)**: Generates PNG, SVG (`escapeHtml()`-sanitized), and JSON v2 exports off the main thread.
- **Server Safety & Persistence (`server.js`)**: Append-only CRDT journal & snapshot compaction (`./data/backups`), strict room ID & backup path-traversal validation, and SSRF protection (blocks private/loopback/link-local IP ranges, pins validated DNS IPs while preserving TLS/SNI verification, and blocks HTTP redirects) on `/api/integrations/execute-http` and `/api/integrations/notify`.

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

`.env.example` variables (do **not** commit `.env`):
- `PORT` (default `3000`) — HTTP & WebSocket server port
- `HOST` (default `0.0.0.0`) — server bind host
- `NODE_ENV` — `development` or `production`
- `DATA_DIR` (default `./data/backups`) — backup directory setting
- `BACKUP_INTERVAL_MS` (default `300000`) — backup interval configuration
- `GEMINI_API_KEY` — optional placeholder; shipped AI endpoints currently use local rule-based heuristics
- `SLACK_WEBHOOK_URL`, `TEAMS_WEBHOOK_URL`, `WEBHOOK_SIGNING_SECRET` — optional webhook integration settings

### 2. Development Mode (Vite + Express/WS Relay)
Run the backend server and Vite dev server in separate terminals (Vite proxies `/api`, `/uploads`, and `/ws` to `http://127.0.0.1:3000`):
```bash
# Terminal 1: backend HTTP/WS server
npm start

# Terminal 2: Vite dev server with HMR
npm run dev
```

### 3. Production Build & Unified Server
```bash
npm run typecheck
npm run build
npm start
```
Then open `http://localhost:3000` (or `http://localhost:3000/?room=standup` across multiple tabs to test live WebSocket collaboration).

---

## Verification & Test Scripts

```bash
npm run typecheck                  # TypeScript check (tsc --noEmit)
npm run build                      # Production Vite + PWA bundle into dist/
npm test                           # 7 mandatory CRDT acceptance cases
npm run test:features              # 6 feature & integration suites
npm run test:fuzz                  # Randomized CRDT fuzz convergence tests
npm run test:scale                 # 10,000-object SpatialGrid & CRDT micro-benchmark
npm run test:load                  # Simulated backend WebSocket/load test
node tests/crdt_convergence.test.js # Convergence matrix test
npm run test:1000                  # 1,000-worker spatial simulation benchmark
node tests/e2e/phase5_chaos_perf.mjs # Live multi-browser E2E chaos & 60 FPS suite
```

---

## Security Note

> **Important:** This application **does not implement user authentication, sessions, or authorization tokens yet**.
> - Room access, deletion (`DELETE /api/rooms/:id`), file uploads (`POST /api/upload`), backups, AI heuristic endpoints, and outbound webhook proxy endpoints (`/api/integrations/execute-http`, `/api/integrations/notify`) are unauthenticated.
> - `?user=` and `?role=` URL parameters (including read-only `?role=viewer` enforcement) are client-supplied metadata rather than verified identities.
> - **Do not host this application publicly on the internet or in an untrusted network without first adding proper authentication, session/JWT verification, authorization checks, and rate limiting.**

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
| `Escape` | Clear selection / Close drawer / Exit presentation mode |
