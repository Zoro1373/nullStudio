# ARCHITECTURE.md — Hybrid Studio Architecture & Data Flow

## 1. Unidirectional Data Flow & Core Invariants

Collaborative Canvas 2.0 runs on a unidirectional reactive loop backed by a Yjs CRDT (`CRDTStore` in `src/store/crdt.ts`) as the single source of truth:

```
[ User Interaction: Mouse / Drag / Drop / Keyboard / Studio Rail / Inspector ]
                  │
                  ▼
[ CanvasEngine (#overlay-stage) ] ───( Throttled ~40ms / pointerup )───► [ CRDTStore (Y.Doc Single Source of Truth) ]
                  │ (Optimistic 60 FPS Drag)                                       │
                  ▼                                                                ├─► [ y-indexeddb Local Persistence ]
[ SpatialGrid(320) & #gpu-stage (PixiJS v8) ] ◄──( Coalesced Frame Notify )────────┼─► [ y-websocket Relay (:3000) ]
                  ▲                                                                ├─► [ y-webrtc Optional P2P Mesh ]
                  │                                                                └─► [ server.js Append-Only Journal ]
[ TypeScript / HTML Studio UI (Rail, Inspector, Modals, HUD) ]                                       │
                  ▲                                                                                ▼
                  └─────────────────────────( Remote Peer Updates )─────────────────────── [ Remote Browser Peers ]
```

### Architectural Invariants:
1. **Yjs Single Source of Truth (`src/store/crdt.ts`)**: `Y.Doc` owns all durable canvas elements, connectors, comments, voting sessions, tasks, and activity logs. Synchronous reads via `getAllElements()` synchronize dirty state without draining `pendingNotifyChangedIds` / `pendingNotifyFullRebuild` queued for the next `onElementsChange` frame flush.
2. **Store-Boundary Media Invariant**: `CRDTStore.createElement()`, `updateElement()`, and `duplicateElements()` reject or strip any `data:` or `;base64,` URI so only uploaded `/uploads/<uuid>.webp` paths live inside `Y.Doc`.
3. **Hybrid Dual-Layer Rendering (`src/canvas/gpuStage.ts` + `controller.ts`)**:
   - **`#gpu-stage` (PixiJS v8 WebGL)**: Retained `Map<string, Container>` scene graph updated incrementally by `dirtyElementIds` and frustum-culled by `SpatialGrid(320)`.
   - **`#overlay-stage` (Canvas 2D)**: Transparent interactive layer stacked over `#gpu-stage` with shared `{ x, y, zoom }` camera, `screenToWorld()`, and `devicePixelRatio` resize handling, drawing only transient gizmos (marquee, 8-point handles, smart guides, Conflict Badges, minimap, and remote cursors).
4. **User-Isolated Undo/Redo**: `Y.UndoManager` tracks strictly `[this.localOrigin, ORIGINS.RESTORE]`. Remote peer sync updates never enter the local undo stack; 1-click Conflict Badge resolution commits via `ORIGINS.RESTORE` so conflict restoration replicates to peers and remains itself undoable.
5. **XSS & XML Safety (`src/utils/sanitize.ts`)**: All user-controlled strings rendered in DOM drawers (`StudioRail`, `CollaborationUi`, `LayersPanel`, `SyncDebuggerDrawer`) and SVG exports pass through `escapeHtml()`.

---

## 2. High-Performance 2D Spatial Grid Indexing (`src/canvas/spatialIndex.ts`)

To maintain 60 FPS across large boards, `CanvasEngine` indexes non-connector elements in `SpatialGrid(320)`:

- **Cell Partitioning**: World space is partitioned into `320×320` world-unit hash buckets.
- **Viewport Culling**: Each frame maps the camera viewport + margin to cell coordinates and queries only intersecting buckets before invoking `GpuStage.syncElements(elements, dirtyIds, visibleIds)`.
- **Measured Performance**:
  - `npm run test:scale`: **0.060 ms** viewport query across **10,000 objects** (130 ms insertion).
  - Live Phase 5 E2E (`565` mixed objects): **179 visible / 217 culled** shapes at **60 avg FPS** (`16.66 ms` mean frame time, `6.4 ms` draw time).

---

## 3. Server Architecture, Durable Persistence, Media & RBAC (`server.js`)

The Node.js HTTP + WebSocket server (`server.js`) serves built `dist/` assets, relays Yjs updates/awareness, stores uploaded WebP media on disk, and writes durable room logs:

```
                                  ┌───────────────────────────────┐
                                  │         server.js             │
                                  ├───────────────────────────────┤
[ WebSocket /<roomName>?role=... ]► 1. RBAC viewer write drop     │
                                  │ 2. setupWSConnection (Yjs)    │
                                  │ 3. Replay snapshot + journal  │
                                  └──────────────┬────────────────┘
                                                 │
             ┌───────────────────────────────────┴───────────────────────────────────┐
             ▼                                                                       ▼
┌───────────────────────────────┐                                   ┌───────────────────────────────┐
│   ./data/backups/             │                                   │   ./uploads/                  │
│ • <safeName>_journal.bin      │ (100ms batched async flush)       │ • POST /api/upload -> WebP    │
│ • <safeName>_snapshot.bin     │ (compacted every 500 updates)     │ • GET /uploads/<uuid>.webp    │
└───────────────────────────────┘                                   └───────────────────────────────┘
```

---

## 4. Web Worker Media & Export Pipelines

1. **Off-Thread WebP Upload (`src/workers/mediaWorker.ts` + `src/utils/mediaPipeline.ts`)**:
   - Canvas drag-and-drop and the Studio Rail `Media` tab pass raw raster `File`s to `processAndUploadImage()`.
   - `mediaWorker.ts` decodes via `createImageBitmap()` (closing bitmaps in `finally`), clamps longest edge to `≤ 1600px` on `OffscreenCanvas`, encodes WebP binary (`quality: 0.82`), and uploads via `POST /api/upload` (`<= 10 MB`), returning `{ url, width, height }` (`/uploads/<uuid>.webp`).
   - Initial board display dimensions clamp to max `420px` while preserving exact aspect ratio inside an atomic single-undo transaction.
2. **Off-Thread Export Worker (`src/workers/exportWorker.ts` + `src/utils/exportImport.ts`)**:
   - Reuses a single lazy ES module Worker keyed by request ID:
     - `export-png`: Fetches `/uploads/...` images via `createImageBitmap()`, renders the full `#F5F3EE` dot-grid board on `OffscreenCanvas` (up to `4096px`), closes all bitmaps in `finally`, and transfers PNG bytes back.
     - `export-svg`: Emits standalone vector SVG with `escapeHtml()` XML escaping and `<image href="...">`.
     - `export-json`: Serializes Schema v2 JSON off the main thread.
   - `ExportImportManager.importFromJSON()` validates against `data:`/`:base64,` URLs, remaps all element IDs via `idMap` (`oldId -> newId`) in Pass 1, rewrites connector `fromId`/`toId` in Pass 2 inside one `localOrigin` transaction.

---

## 5. Shipped Component Map & Implementation Status

- ✅ **Phase 1 — Hardening & Sanitization**: Branch `feat/hybrid-studio`, `escapeHtml()` sanitization across drawers, mocked AI/Workflow toolbar chrome collapsed, two-pass `idMap` JSON v2 import, and `server.js` disk upload endpoints (`/api/upload`, `/uploads/`).
- ✅ **Phase 2 — Dual-Layer WebGL + Off-Thread Media**: `GpuStage` (`#gpu-stage` PixiJS v8) + `#overlay-stage` (Canvas 2D) camera/DPR sync, `SpatialGrid(320)` culling, `mediaWorker.ts` WebP pipeline, and `CRDTStore` `data:`/`base64` boundary rejection.
- ✅ **Phase 3 — Hybrid Dark Studio Shell**: Slim single-row header (`toolbar.ts`), collapsible CSS-animated `StudioRail` (`Templates`, `Elements`, `Fonts`, `Media`), dynamic `PropertyInspector`, and Promise-based `StudioModal` replacing native `alert`/`confirm`/`prompt`.
- ✅ **Phase 4 — Fonts, Templates, Media & Worker Exports**: 7 curated Google Fonts + GPU font invalidation, `TEMPLATES_GALLERY` (`placeTemplate` atomic undo), canvas drop + `Media` gallery thumbnails, and `exportWorker.ts` (PNG/SVG/JSON v2).
- ✅ **Phase 5 — Live Chaos, Conflict Restore & 60 FPS E2E**: Verified 5-user live sync, Alice/Bob concurrent `Y.Text` + Conflict Badge `ORIGINS.RESTORE` + undoability, personal undo isolation, and 565 objects at 60 FPS (`tests/e2e/phase5_chaos_perf.mjs`).
- ⚙️ **Experimental / Hidden Modules (`src/ai/`, `src/workflow/`)**: Headless DAG topological engine, DLQ replay, and board clustering/summarizer helpers remain in the codebase (`tests/features_test.js` passes 6/6) with mocked toolbar triggers kept hidden (`hidden-feature`) in the shipped Studio UI.
