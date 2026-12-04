# Collaborative Canvas 2.0 🎨⚡
### Hybrid WebGL Studio, Offline-First CRDT & Real-Time Collaborative Workspace

[![CRDT Tests](https://img.shields.io/badge/CRDT%20Tests-7%2F7%20Passed-brightgreen)](tests/crdt/acceptance.test.js)
[![Feature Tests](https://img.shields.io/badge/Feature%20Tests-6%2F6%20Passed-brightgreen)](tests/features_test.js)
[![Scale Benchmark](https://img.shields.io/badge/10%2C000%20Objects-0.06ms%20Query-blue)](tests/benchmark_scale.js)
[![Live Chaos & 60 FPS E2E](https://img.shields.io/badge/Phase%205%20E2E-60%20FPS%20%40%20565%20Objects-brightgreen)](tests/e2e/phase5_chaos_perf.mjs)
[![PWA](https://img.shields.io/badge/PWA-Offline%20Ready-orange)](dist/manifest.webmanifest)

Collaborative Canvas 2.0 combines a **stacked PixiJS v8 WebGL + Canvas 2D Hybrid Studio**, **offline-first Yjs CRDT synchronization**, **off-thread Web Worker media & export pipelines**, and **real-time multi-user collaboration** at 60 FPS.

---

## 🌟 Shipped Features (`feat/hybrid-studio`)

### 1. Real-Time Multiplayer & Offline-First CRDT
- **Yjs CRDT Single Source of Truth**: Deterministic convergence via `y-websocket` relay (port `3000`) and local IndexedDB persistence (`y-indexeddb`), with optional `y-webrtc` toggle.
- **Character-Level Text Merging**: Concurrent offline edits to the same note merge character-by-character via `Y.Text`.
- **User-Isolated Undo/Redo**: `Ctrl+Z` / `Cmd+Z` scopes strictly to `localOrigin` and `ORIGINS.RESTORE` so remote peer changes are never undone.
- **Interactive Conflict Badges**: Concurrent scalar collisions (`x`, `y`, `width`, `height`, `color`) surface a red canvas Conflict Badge with 1-click restore via `ORIGINS.RESTORE` (itself undoable).
- **Awareness & Team Collaboration**: Live multiplayer cursors with name badges, comment threads, emoji reactions, voting sessions, tasks, and activity feed.

### 2. Hybrid Dual-Layer Graphics Engine
- **`#gpu-stage` (PixiJS v8 WebGL)**: Retained `Map<string, Container>` scene graph driven incrementally by `dirtyElementIds` and `SpatialGrid(320)` viewport culling with URL texture caching.
- **`#overlay-stage` (Canvas 2D)**: Transparent interactive overlay for marquee selection, 8-point resize/rotate handles, smart alignment guides, Conflict Badges, radar minimap, and remote cursors.

### 3. Dark-Mode Creative Studio Shell
- **Single-Row Studio Header & Collapsible Left Rail** (`Templates`, `Elements`, `Fonts`, `Media`) animated purely with CSS `transform` / `opacity` (zero canvas resizes).
- **7 Preloaded Google Fonts**: `Inter`, `Poppins`, `Playfair Display`, `JetBrains Mono`, `Space Grotesk`, `Merriweather`, and `Caveat` (`display=swap`) synced across the `Fonts` drawer, `PropertyInspector`, and PixiJS text textures.
- **Template Gallery**: **Mobile App Planning**, **System Architecture**, **Sprint Kanban**, **Product Moodboard**, and structured blueprints placed atomically for single-`Ctrl+Z` undo.
- **Contextual Property Inspector & Studio Modals**: Selection-aware fill/border/typography/connector controls plus custom dark-mode `showAlert` / `showConfirm` / `showPrompt` dialogs (`studioModal.ts`).

### 4. Off-Main-Thread Media & Worker Export Pipelines
- **WebP Media Pipeline (`mediaWorker.ts` → `POST /api/upload`)**: Resizes dropped/chosen images (max `1600px` longest edge) to WebP off-thread, persists files on server disk (`/uploads/<uuid>.webp`), and enforces a strict `CRDTStore` boundary guard rejecting any `data:` or `;base64,` URI from entering `Y.Doc`.
- **Dedicated Export Worker (`exportWorker.ts`)**: Generates high-res `OffscreenCanvas` PNGs, XML-escaped vector SVGs (`escapeHtml()`), and JSON v2 snapshots off the main thread; `ExportImportManager.importFromJSON()` performs two-pass `idMap` ID remapping, connector endpoint rewriting, and single-transaction `localOrigin` undo.
- **Experimental / Hidden UI Notice**: Mocked AI Assistant and workflow automation toolbar buttons (`src/ai/`, `src/workflow/`) are collapsed/hidden from the active Studio chrome (`hidden-feature`) so the default UI exposes only verified production capabilities.

### 5. Security & Server Persistence (`server.js`)
- **Durable Append-Only Journal**: 100 ms batched binary journal (`./data/backups/*_journal.bin`) with automatic 500-update snapshot compaction (`*_snapshot.bin`).
- **XSS Sanitization & RBAC**: DOM drawers, Media thumbnails, layers, and SVG exports escape user-controlled strings with `escapeHtml()`; WebSocket relay enforces `?role=viewer` read-only filtering.

---

## 🚀 Quick Start

### Prerequisites
- Node.js v18+ (verified on Node v24)
- npm v9+

### 1. Installation & Production Build
```bash
npm install
npm run build
```

### 2. Run Server & Development Workflow
```bash
# Production / unified HTTP + WebSocket + /api/upload server on http://localhost:3000:
node server.js

# Or run Vite dev server alongside node server.js (proxies /api, /uploads, and ws://localhost:3000):
npm run dev
```
Open `http://localhost:3000` (or Vite's local URL) in two or more browser tabs with matching `?room=standup` to test live multiplayer collaboration.

---

## 🧪 Automated & Live E2E Tests

```bash
# CRDT 7-case convergence & isolated-undo acceptance suite:
npm test

# Live Phase 5 E2E Chaos, Offline Merge, Conflict Badge, Undo & 565-Object 60 FPS suite (headless Edge + server.js):
node tests/e2e/phase5_chaos_perf.mjs

# Feature & integration suite (SpatialGrid, alignment, comments, tasks, voting, DAG):
npm run test:features

# 10,000-object SpatialGrid & CRDT insertion micro-benchmark:
npm run test:scale

# Run all Node benchmark & unit suites:
npm run test:all
```

---

## 📊 Verified Performance & Chaos Test Results

### Live Browser Chaos & 60 FPS Stress Suite (`node tests/e2e/phase5_chaos_perf.mjs`)
*Measured end-to-end against `node server.js` using isolated headless Edge browser contexts (`1280×720`):*

| Scenario | Verified Behavior | Measured Result |
| :--- | :--- | :--- |
| **5-User Live Sync** | 5 concurrent browsers connected, moved Awareness cursors & created mixed objects | **5/5** clients converged to **11/11** exact IDs & **4** remote Awareness peers in **870 ms** (`0` console/page errors) |
| **Alice & Bob Offline Chaos Merge** | Both toggled offline, concurrently edited the same `Y.Text` sticky & moved/recolored the same box, then reconnected | Sticky merged cleanly to `"[ALICE] CollabCanvas 2.0 — AI-Powered Collaborative Workspace [BOB]"`; converged box `(18, -131, #bfdbfe)`; red `#dc2626` **Conflict Badge** (`1,411` px on Alice) restored `y → -60` via `ORIGINS.RESTORE` and was cleanly undoable with `Ctrl+Z` |
| **Personal Undo Isolation** | Alice created a circle, Bob created a rectangle, then Alice pressed `Ctrl+Z` once | Reverted **8 → 7** objects on both clients while keeping Bob's rectangle intact |
| **565-Object 60 FPS Stress Test** | Placed 52 mixed templates across `SpatialGrid(320)` cells and sampled 120 `requestAnimationFrame` ticks while panning/zooming | **565** objects (**179** visible, **217** culled), **60 avg FPS**, **16.67 ms** mean frame time (**16.7 ms** p50, **17.0 ms** p95, **100%** ≤ `17.5 ms`), **6.9 ms** HUD draw time |

### Core Scale Micro-Benchmark (`npm run test:scale`)

| Object Count | CRDT Insertion | Viewport Query (`SpatialGrid`) | Serialized Update Size |
| :--- | :--- | :--- | :--- |
| **500** | 22 ms | 0.217 ms | 102.4 KB |
| **1,000** | 30 ms | 0.155 ms | 206.5 KB |
| **5,000** | 83 ms | 0.070 ms | 1,080.6 KB |
| **10,000** | 130 ms | **0.060 ms** | 2,177.6 KB |

---

## ⌨️ Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `Ctrl+Z` / `Cmd+Z` | Undo last personal change (isolated to `localOrigin` & `ORIGINS.RESTORE`) |
| `Ctrl+Y` / `Cmd+Y` | Redo last personal change |
| `Ctrl+D` / `Cmd+D` | Duplicate selected elements |
| `Ctrl+G` / `Cmd+G` | Group selected elements |
| `Ctrl+Shift+G` | Ungroup selected elements |
| `Ctrl+A` / `Cmd+A` | Select all elements |
| `Delete` / `Backspace` | Soft-delete selected elements |
| `Space + Drag` | Pan camera |
| `Wheel` | Zoom in / Zoom out |
| `Escape` | Clear selection / Close Studio drawer / Exit presentation mode |
