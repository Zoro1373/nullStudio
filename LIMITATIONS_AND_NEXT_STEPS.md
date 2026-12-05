# LIMITATIONS_AND_NEXT_STEPS.md — Honest Limits & Technical Boundaries

## 1. Honest Engineering Limits & Boundary Behaviors

### 1.1 Same-Property Scalar Collision Resolution
- **Behavior**: When two teammates edit the exact same scalar attribute (e.g. `x`, `y`, `width`, `height`, `color`) while disconnected, Yjs resolves the conflict mathematically using clientID / Lamport clock ordering.
- **Handling**: We do not pretend that two distinct scalar numbers can occupy a single numerical field. Instead, Collaborative Canvas detects the collision in real time, marks the element with an interactive **Conflict Badge** displaying both values (`Winning: 500 vs Overwritten: 250`), and offers a 1-click **"Keep other value"** action executed as an undoable local transaction.

### 1.2 Character-Level Text Interleaving
- **Behavior**: Nested `Y.Text` CRDT guarantees 100% convergence with zero character loss when users type offline. However, if two teammates rewrite the exact same sentence at the exact same character index without communicating, both sets of keystrokes are preserved and merged, resulting in an interleaved sentence that may require minor human proofreading.
- **Handling**: This is the mathematically sound CRDT guarantee: all user inputs survive without silent data deletion.

### 1.3 Local Browser Storage Boundaries
- **Behavior**: `y-indexeddb` provides offline survival across page refreshes, power cuts, and computer sleep. However, browser IndexedDB storage remains subject to operating system disk quotas.
- **Handling**: The Node.js server implements an append-only `.bin` journal with automated snapshot compaction (`./data/backups/`) to safeguard document state beyond individual browser lifecycles.

### 1.4 AI Integration Fallback Model
- **Behavior**: When an external API key (`GEMINI_API_KEY`) is not configured in `.env`, the system does not crash or generate hallucinations.
- **Handling**: The AI Assistant utilizes an intelligent local deterministic fallback engine that synthesizes board content, generates structured mind maps, performs n-gram semantic clustering, and extracts tasks locally.

---

## 2. Technical Roadmap & Future Milestones (Tier C)

1. **Hardware-Accelerated WebGL/WebGPU Compute Culling**:
   - Offload bounding box intersection and frustum tests to a WebGPU compute shader for ultra-massive boards exceeding 100,000 active elements.
2. **End-to-End Encrypted (E2EE) Rooms**:
   - Implement client-side WebCrypto AES-GCM envelope encryption before serializing updates across relay servers.
3. **Branching & Merging Workspaces**:
   - Provide Git-like branching for design boards, enabling teams to explore alternative workflow iterations and merge changes back to `main`.
4. **Live Audio & Video Collaboration**:
   - Integrate WebRTC data channels with media streams for native in-canvas huddles and screen sharing.

---

## 3. Dependency Audit & Remaining Dev-Only Risk

- **Production runtime (`npm audit --omit=dev`)**: **0 vulnerabilities** (`express`, `qrcode`, and `xlsx` removed; `scripts/export_benchmarks.js` replaced with safe RFC-4180/CWE-1236 CSV output; `pdfkit` and `pptxgenjs` moved to `devDependencies`).
- **Remaining dev/build-time findings (`npm audit`)**: **6 total (4 moderate, 2 high, 0 critical)**, all in non-runtime `devDependencies`:
  1. `pptxgenjs@^4.0.1` (used only by offline script `scripts/generate_pitch_deck.js` with local static slide text) depends on `image-size` (`GHSA-5p2g-fcmc-qvqq`, `GHSA-w3rx-r6r6-pgpr`, high-severity JXL/HEIF/ICNS parser DoS on untrusted images). Never run `pptxgenjs` on untrusted external images.
  2. `vite-plugin-pwa@^2.0.0` (build-time PWA asset bundling only) depends on `workbox-build` -> `glob`/`minimatch` (`GHSA-3g3m-2fjr-6pw4`, `GHSA-c6wh-w8c3-cv3g`, `GHSA-g3hv-75wg-m249`, `GHSA-c859-jr93-m5j4`, moderate ReDoS/glob traversal during local build). Keep `vite-plugin-pwa` on major `2.x` without downgrading via `--force`.
