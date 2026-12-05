import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../..');
const BACKUPS_DIR = path.join(ROOT_DIR, 'data', 'backups');
const UPLOADS_DIR = path.join(ROOT_DIR, 'uploads');

const EDGE_CANDIDATES = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
];
const BROWSER_EXE = EDGE_CANDIDATES.find((p) => fs.existsSync(p));
if (!BROWSER_EXE) {
  throw new Error('Could not locate Microsoft Edge or Chrome executable for Phase 5 E2E.');
}

const PORT = Number(process.env.PHASE5_PORT || 3099);
const CDP_PORT = Number(process.env.PHASE5_CDP_PORT || 9244);
const BASE_URL = `http://localhost:${PORT}`;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class CDPConnection {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
  }

  async open() {
    await new Promise((res, rej) => {
      this.ws.addEventListener('open', res, { once: true });
      this.ws.addEventListener('error', rej, { once: true });
    });
    this.ws.addEventListener('close', () => {
      for (const [, entry] of this.pending) {
        entry.rej(new Error('CDP WebSocket closed unexpectedly'));
      }
      this.pending.clear();
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id) {
        const entry = this.pending.get(msg.id);
        if (entry) {
          this.pending.delete(msg.id);
          if (msg.error) entry.rej(new Error(msg.error.message || 'CDP error'));
          else entry.res(msg.result);
        }
      } else if (msg.method) {
        const list = this.listeners.get(msg.method);
        if (list) {
          for (const fn of list) fn(msg.params);
        }
      }
    });
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(msgMethodOr(method), []);
    this.listeners.get(method).push(fn);
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((res, rej) => {
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          rej(new Error(`CDP call timed out after 15s: ${method}`));
        }
      }, 15000);
      this.pending.set(id, {
        res: (val) => { clearTimeout(timer); res(val); },
        rej: (err) => { clearTimeout(timer); rej(err); }
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // ignore close error
    }
  }
}

function msgMethodOr(m) {
  return m;
}

async function provisionRoomWithShareToken(baseUrl, roomId) {
  const sessRes = await fetch(`${baseUrl}/api/auth/session`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: baseUrl },
    body: '{}'
  });
  assert.ok(sessRes.ok, `Session bootstrap failed: ${sessRes.status}`);
  const setCookies = sessRes.headers.getSetCookie
    ? sessRes.headers.getSetCookie()
    : [sessRes.headers.get('set-cookie')];
  const cookie = setCookies.map((c) => String(c).split(';')[0]).join('; ');

  const createRes = await fetch(`${baseUrl}/api/rooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: baseUrl },
    body: JSON.stringify({ roomId, name: roomId, owner: 'E2E Provisioner' })
  });
  assert.strictEqual(createRes.status, 201, `Room creation failed for ${roomId}`);

  const shareRes = await fetch(`${baseUrl}/api/rooms/${encodeURIComponent(roomId)}/share`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: baseUrl },
    body: JSON.stringify({ role: 'editor', ttlSeconds: 3600 })
  });
  assert.strictEqual(shareRes.status, 201, `Share token mint failed for ${roomId}`);
  const { token } = await shareRes.json();
  return token;
}

async function openIsolatedClient(browserCdp, room, user, downloadDir, shareToken) {
  const { browserContextId } = await browserCdp.send('Target.createBrowserContext', {
    disposeOnDetach: true
  });
  const url = `${BASE_URL}/?room=${encodeURIComponent(room)}&share=${encodeURIComponent(shareToken)}&user=${encodeURIComponent(user)}`;
  const { targetId } = await browserCdp.send('Target.createTarget', {
    url: 'about:blank',
    width: 1280,
    height: 720,
    newWindow: true,
    browserContextId
  });

  const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
  const targetInfo = targets.find((t) => t.id === targetId);
  if (!targetInfo?.webSocketDebuggerUrl) {
    throw new Error(`No debugger URL for target ${targetId}`);
  }

  const page = new CDPConnection(targetInfo.webSocketDebuggerUrl);
  await page.open();
  await page.send('Page.enable');
  await page.send('DOM.enable');
  await page.send('Runtime.enable');
  await page.send('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    height: 720,
    deviceScaleFactor: 1,
    mobile: false
  });
  const clientDownloadDir = path.join(downloadDir, user.replace(/[^a-zA-Z0-9_-]/g, '_'));
  fs.mkdirSync(clientDownloadDir, { recursive: true });
  await page.send('Browser.setDownloadBehavior', {
    behavior: 'allow',
    downloadPath: clientDownloadDir,
    browserContextId,
    eventsEnabled: true
  });
  await page.send('Page.navigate', { url });

  const exceptions = [];
  const consoleErrors = [];
  const consoleAll = [];
  page.on('Runtime.exceptionThrown', (params) => {
    exceptions.push(params?.exceptionDetails?.text || 'Runtime exception');
  });
  page.on('Runtime.consoleAPICalled', (params) => {
    const msg = (params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
    consoleAll.push(`${params?.type}: ${msg}`);
    if (params?.type === 'error') {
      consoleErrors.push(msg);
    }
  });

  const evalJs = async (expression) => {
    const r = await page.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true
    });
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'Eval failed');
    }
    return r.result?.value;
  };

  const exportJsonV2 = async () => {
    for (const f of fs.readdirSync(clientDownloadDir)) {
      try { fs.unlinkSync(path.join(clientDownloadDir, f)); } catch (_unlinkErr) { /* best-effort pre-clean */ }
    }
    const existing = new Set(fs.readdirSync(clientDownloadDir));
    const triggerRect = await evalJs(`(() => {
      const btn = document.getElementById('btnExportMenu');
      if (!btn || btn.disabled) return null;
      btn.scrollIntoView({ inline: 'center', block: 'nearest' });
      const r = btn.getBoundingClientRect();
      return { cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
    })()`);
    assert.ok(triggerRect, `Export menu trigger #btnExportMenu not ready for ${user}`);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: triggerRect.cx, y: triggerRect.cy });
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: triggerRect.cx, y: triggerRect.cy, button: 'left', clickCount: 1 });
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: triggerRect.cx, y: triggerRect.cy, button: 'left', clickCount: 1 });
    for (let i = 0; i < 30; i++) {
      const ready = await evalJs(`Boolean(document.getElementById('menuExportJSON'))`);
      if (ready) break;
      await wait(60);
    }
    const itemRect = await evalJs(`(() => {
      const el = document.getElementById('menuExportJSON');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
    })()`);
    assert.ok(itemRect, `Export menu item #menuExportJSON did not open for ${user}`);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: itemRect.cx, y: itemRect.cy });
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: itemRect.cx, y: itemRect.cy, button: 'left', clickCount: 1 });
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: itemRect.cx, y: itemRect.cy, button: 'left', clickCount: 1 });
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      const candidates = fs
        .readdirSync(clientDownloadDir)
        .filter((f) => !existing.has(f) && f.endsWith('.json') && !f.endsWith('.crdownload'));
      for (const created of candidates) {
        const full = path.join(clientDownloadDir, created);
        try {
          const raw = fs.readFileSync(full, 'utf8');
          if (raw.trim().endsWith('}')) {
            const parsed = JSON.parse(raw);
            try { fs.unlinkSync(full); } catch (_unlinkErr) { /* best-effort cleanup */ }
            return parsed;
          }
        } catch {
          // File still flushing to disk; retry on next poll
        }
      }
      await wait(80);
    }
    throw new Error(
      `JSON export timed out for ${user} (files=${JSON.stringify(fs.readdirSync(clientDownloadDir))}, exportBtn=${await evalJs(`document.getElementById('btnExportMenu')?.textContent`)})`
    );
  };

  const waitUntil = async (fnExpr, timeoutMs = 12000, label = 'condition') => {
    const deadline = Date.now() + timeoutMs;
    let lastVal;
    while (Date.now() < deadline) {
      lastVal = await evalJs(fnExpr);
      if (lastVal) return lastVal;
      await wait(120);
    }
    const diag = await evalJs(`(async () => {
      let idbUpdates = -1;
      try {
        const dbs = await indexedDB.databases();
        const dbInfo = dbs.find(d => d.name && d.name.startsWith('board-v1-'));
        if (dbInfo) {
          idbUpdates = await new Promise((res) => {
            const req = indexedDB.open(dbInfo.name);
            req.onsuccess = () => {
              try {
                const tx = req.result.transaction('updates', 'readonly');
                const c = tx.objectStore('updates').count();
                c.onsuccess = () => res(c.result);
                c.onerror = () => res(-2);
              } catch { res(-3); }
            };
            req.onerror = () => res(-4);
          });
        }
      } catch {}
      return {
        total: document.getElementById('hudTotalObjects')?.textContent?.trim(),
        status: document.getElementById('hudStatusText')?.textContent?.trim(),
        summary: document.getElementById('hudCollapsedSummary')?.textContent?.trim(),
        vis: document.visibilityState,
        fps: document.getElementById('hudFpsValue')?.textContent?.trim(),
        peers: document.querySelectorAll('.header-avatar-chip').length,
        overflow: document.querySelector('.header-avatar-overflow')?.textContent?.trim() || null,
        layerItems: document.querySelectorAll('#layersListHost .layer-item').length,
        idbUpdates
      };
    })()`).catch(() => null);
    let jsonErr = null;
    let jsonData = null;
    if (!label.includes('Awareness')) {
      try {
        jsonData = await exportJsonV2();
      } catch (e) {
        jsonErr = e.message;
      }
    }
    throw new Error(`Timed out waiting for ${label} (${user}) [last=${JSON.stringify(lastVal)}, hud=${JSON.stringify(diag)}, jsonLen=${jsonData?.elements?.length ?? null}, jsonErr=${jsonErr}, logs=${JSON.stringify(consoleAll.slice(-10))}, ex=${JSON.stringify(exceptions)}]`);
  };

  await waitUntil(
    `(document.getElementById('hudStatusText')?.textContent || '').trim().startsWith('Connected') && Number(document.getElementById('hudTotalObjects')?.textContent?.replace(/,/g,'')) >= 6`,
    15000,
    'initial sync'
  );
  const currentSearch = await evalJs(`window.location.search`);
  assert.strictEqual(
    new URLSearchParams(currentSearch).has('share'),
    false,
    'Share token must be removed from browser address bar after exchange'
  );

  return {
    user,
    targetId,
    browserContextId,
    page,
    evalJs,
    waitUntil,
    exceptions,
    consoleErrors,
    exportJsonV2,
    async close() {
      try {
        await page.send('Page.navigate', { url: 'about:blank' }).catch(() => {});
        await wait(80);
      } catch (_navErr) {
        // Page target may already be closing.
      }
      page.close();
      await browserCdp.send('Target.closeTarget', { targetId }).catch(() => {});
      await browserCdp.send('Target.disposeBrowserContext', { browserContextId }).catch(() => {});
    }
  };
}

async function doubleClickStickyByCoordScan(client, fxList, fyList) {
  for (const fx of fxList) {
    for (const fy of fyList) {
      await client.evalJs(`(() => {
        const canvas = document.getElementById('overlay-stage');
        const r = canvas.getBoundingClientRect();
        canvas.dispatchEvent(new MouseEvent('dblclick', {
          bubbles: true,
          cancelable: true,
          clientX: r.left + r.width * ${fx},
          clientY: r.top + r.height * ${fy}
        }));
      })()`);
      await wait(90);
      const open = await client.evalJs(`getComputedStyle(document.getElementById('textEditorOverlay')).display !== 'none'`);
      if (open) return true;
    }
  }
  return false;
}

async function findElementScreenCenter(client, fxGuess, fyGuess) {
  const pt = await client.evalJs(`(() => {
    const r = document.getElementById('overlay-stage').getBoundingClientRect();
    return { x: Math.round(r.left + r.width * ${fxGuess}), y: Math.round(r.top + r.height * ${fyGuess}) };
  })()`);
  return pt;
}

async function dragOnCanvas(client, startX, startY, dx, dy) {
  await client.page.send('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: startX,
    y: startY
  });
  await client.page.send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: startX,
    y: startY,
    button: 'left',
    clickCount: 1
  });
  const steps = 6;
  for (let i = 1; i <= steps; i++) {
    await client.page.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: Math.round(startX + (dx * i) / steps),
      y: Math.round(startY + (dy * i) / steps),
      button: 'left'
    });
    await wait(25);
  }
  await client.page.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: Math.round(startX + dx),
    y: Math.round(startY + dy),
    button: 'left',
    clickCount: 1
  });
}

async function scanOverlayForRedConflictBadge(client) {
  return await client.evalJs(`(() => {
    const canvas = document.getElementById('overlay-stage');
    const ctx = canvas.getContext('2d');
    const rect = canvas.getBoundingClientRect();
    const dpr = canvas.width / rect.width || 1;
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const w = canvas.width;
    const h = canvas.height;
    let count = 0;
    let sumX = 0;
    let sumY = 0;
    let minY = h;
    let maxY = 0;
    // Sample every 2px for crisp performance
    for (let y = 0; y < h; y += 2) {
      for (let x = 0; x < w; x += 2) {
        const idx = (y * w + x) * 4;
        const r = data[idx];
        const g = data[idx + 1];
        const b = data[idx + 2];
        const a = data[idx + 3];
        if (a > 220 && r >= 205 && g <= 55 && b <= 55) {
          count++;
          sumX += x;
          sumY += y;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (count < 40) return null;
    const cx = sumX / count / dpr + rect.left;
    const cy = sumY / count / dpr + rect.top;
    return { pixelCount: count, clickX: Math.round(cx), clickY: Math.round(cy) };
  })()`);
}

async function main() {
  const ts = Date.now();
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'collab-phase5-'));
  const profileDir = path.join(tempRoot, 'edge-profile');
  const downloadDir = path.join(tempRoot, 'downloads');
  fs.mkdirSync(profileDir, { recursive: true });
  fs.mkdirSync(downloadDir, { recursive: true });

  const existingBackups = new Set(fs.existsSync(BACKUPS_DIR) ? fs.readdirSync(BACKUPS_DIR) : []);
  const existingUploads = new Set(fs.existsSync(UPLOADS_DIR) ? fs.readdirSync(UPLOADS_DIR) : []);

  console.log('======================================================================');
  console.log('🚀 PHASE 5: LIVE MULTI-USER CHAOS & 500-OBJECT 60 FPS STRESS TEST');
  console.log('======================================================================');
  console.log(`Server: ${BASE_URL} | Browser: ${path.basename(BROWSER_EXE)}`);

  const dataTemp = path.join(tempRoot, 'data');
  const uploadsTemp = path.join(tempRoot, 'uploads');
  fs.mkdirSync(dataTemp, { recursive: true });
  fs.mkdirSync(uploadsTemp, { recursive: true });

  const serverProc = spawn('node', ['server.js'], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      SESSION_SECRET: 'phase5-e2e-strong-session-secret-0123456789abcdef',
      DATA_ROOT: dataTemp,
      UPLOADS_DIR: uploadsTemp
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  serverProc.stderr.on('data', (chunk) => {
    const txt = String(chunk).trim();
    if (txt) console.error('[server stderr]', txt);
  });

  // Wait for server.js HTTP ready
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`${BASE_URL}/`);
      if (res.ok) break;
    } catch (_pollErr) {
      // Retry until server.js finishes booting.
    }
    await wait(150);
  }

  const edgeProc = spawn(
    BROWSER_EXE,
    [
      '--headless=new',
      '--disable-gpu-sandbox',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-features=CalculateNativeWinOcclusion',
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${profileDir}`,
      '--window-size=1280,720',
      'about:blank'
    ],
    { stdio: 'ignore' }
  );

  let browserCdp = null;
  const clientsToCleanup = [];
  const metrics = {};

  try {
    let browserWsUrl = null;
    for (let i = 0; i < 50; i++) {
      try {
        const ver = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)).json();
        if (ver?.webSocketDebuggerUrl) {
          browserWsUrl = ver.webSocketDebuggerUrl;
          break;
        }
      } catch (_cdpErr) {
        // Retry until browser CDP endpoint is ready.
      }
      await wait(200);
    }
    if (!browserWsUrl) throw new Error('Failed to connect to browser CDP endpoint.');

    browserCdp = new CDPConnection(browserWsUrl);
    await browserCdp.open();

    // ------------------------------------------------------------------
    // TEST 1: 5-User Live WebSocket Sync & Awareness Cursors
    // ------------------------------------------------------------------
    console.log('\n▶ TEST 1: 5-User Concurrent WebSocket Sync & Awareness Cursors');
    const syncRoom = `phase5-sync-${ts}`;
    const syncShare = await provisionRoomWithShareToken(BASE_URL, syncRoom);
    const users5 = [];
    const client1 = await openIsolatedClient(browserCdp, syncRoom, 'Peer-1', downloadDir, syncShare);
    users5.push(client1);
    clientsToCleanup.push(client1);
    // Remaining 4 join with a short stagger so Windows Edge initializes all 4 incognito GPU windows cleanly
    const others = [];
    for (const name of ['Peer-2', 'Peer-3', 'Peer-4', 'Peer-5']) {
      others.push(await openIsolatedClient(browserCdp, syncRoom, name, downloadDir, syncShare));
    }
    users5.push(...others);
    clientsToCleanup.push(...others);
    console.log('  [T1] all 5 clients opened');

    const tSync0 = Date.now();
    const tools = ['sticky', 'rectangle', 'circle', 'text', 'sticky'];
    for (let i = 0; i < users5.length; i++) {
      const c = users5[i];
      await c.evalJs(`document.querySelector('[data-studio-tab="elements"]').click()`);
      await wait(60);
      await c.evalJs(`document.querySelector('#studioRailDrawer [data-tool="${tools[i]}"]').click()`);
      await c.evalJs(`document.getElementById('btnCloseStudioDrawer')?.click()`);
      // Move cursor on #overlay-stage to emit live Awareness updates
      await c.page.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: 400 + i * 95,
        y: 260 + (i % 3) * 60
      });
    }
    console.log('  [T1] elements created + cursors moved');

    await Promise.all(
      users5.map((c) =>
        c.waitUntil(
          `Number(document.getElementById('hudTotalObjects')?.textContent?.replace(/,/g,'')) === 11`,
          10000,
          '11 converged objects across 5 peers'
        )
      )
    );
    const syncConvergenceMs = Date.now() - tSync0;
    console.log(`  [T1] 11 objects converged in ${syncConvergenceMs}ms`);

    // Verify Awareness peer avatars/pills arrived on all 5 clients
    const awarenessCounts = await Promise.all(
      users5.map((c) =>
        c.waitUntil(
          `(() => {
            const summary = document.getElementById('hudCollapsedSummary')?.textContent || '';
            const chips = document.querySelectorAll('.header-avatar-chip, .header-avatar-overflow').length;
            return chips >= 4 && /4 peers/.test(summary) ? chips : false;
          })()`,
          8000,
          '4 remote Awareness peers visible'
        )
      )
    );
    console.log('  [T1] awareness counts verified:', awarenessCounts);

    const jsonPeer1 = await users5[0].exportJsonV2();
    const jsonPeer5 = await users5[4].exportJsonV2();
    console.log('  [T1] exported JSONs:', jsonPeer1.elements.length, jsonPeer5.elements.length);
    assert.strictEqual(jsonPeer1.elements.length, 11, 'Peer 1 JSON count should be 11');
    assert.strictEqual(jsonPeer5.elements.length, 11, 'Peer 5 JSON count should be 11');
    const ids1 = jsonPeer1.elements.map((e) => e.id).sort();
    const ids5 = jsonPeer5.elements.map((e) => e.id).sort();
    assert.deepStrictEqual(ids1, ids5, 'All 5 peers must converge to exact element IDs');

    metrics.test1 = {
      clients: 5,
      convergedObjects: 11,
      awarenessPeersPerClient: 4,
      syncConvergenceMs
    };
    console.log(
      `  ✓ All 5 live browsers converged to ${jsonPeer1.elements.length} objects & saw ${awarenessCounts[0]} avatar indicators (${syncConvergenceMs}ms)`
    );

    for (const c of users5) {
      assert.strictEqual(c.exceptions.length, 0, `${c.user} had page exceptions: ${c.exceptions.join('; ')}`);
      assert.strictEqual(c.consoleErrors.length, 0, `${c.user} had console errors: ${c.consoleErrors.join('; ')}`);
      await c.close();
    }
    clientsToCleanup.length = 0;

    // ------------------------------------------------------------------
    // TEST 2 & 3: Alice & Bob Offline Chaos Merge + Conflict Badge + Personal Undo
    // ------------------------------------------------------------------
    console.log('\n▶ TEST 2: Alice & Bob Simultaneous Offline Edits, Conflict Badge & ORIGINS.RESTORE');
    const chaosRoom = `phase5-chaos-${ts}`;
    const chaosShare = await provisionRoomWithShareToken(BASE_URL, chaosRoom);
    const alice = await openIsolatedClient(browserCdp, chaosRoom, 'Alice', downloadDir, chaosShare);
    clientsToCleanup.push(alice);
    const bob = await openIsolatedClient(browserCdp, chaosRoom, 'Bob', downloadDir, chaosShare);
    clientsToCleanup.push(bob);

    // Wait until Bob also sees Alice in Awareness (room synced)
    await alice.waitUntil(`document.querySelectorAll('.header-avatar-chip').length >= 2`, 8000, 'Bob presence on Alice');
    await bob.waitUntil(`document.querySelectorAll('.header-avatar-chip').length >= 2`, 8000, 'Alice presence on Bob');

    // Take BOTH Alice & Bob offline simultaneously via HUD button
    await alice.evalJs(`document.getElementById('hudToggleOffline').click()`);
    await bob.evalJs(`document.getElementById('hudToggleOffline').click()`);
    await alice.waitUntil(`document.getElementById('hudStatusText')?.textContent?.trim() === 'Offline (Local Only)'`, 5000, 'Alice offline');
    await bob.waitUntil(`document.getElementById('hudStatusText')?.textContent?.trim() === 'Offline (Local Only)'`, 5000, 'Bob offline');

    // Locate the yellow starter sticky ("CollabCanvas 2.0...") on left-top (~0.34, 0.34) and edit Y.Text concurrently
    const openedAlice = await doubleClickStickyByCoordScan(alice, [0.34, 0.31, 0.37], [0.33, 0.30, 0.37]);
    assert.strictEqual(openedAlice, true, 'Alice must open sticky text editor offline');
    await alice.evalJs(`(() => {
      const ta = document.getElementById('textEditorOverlay');
      ta.focus();
      ta.value = '[ALICE] ' + ta.value;
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      ta.blur();
    })()`);
    await wait(150);

    const openedBob = await doubleClickStickyByCoordScan(bob, [0.34, 0.31, 0.37], [0.33, 0.30, 0.37]);
    assert.strictEqual(openedBob, true, 'Bob must open sticky text editor offline');
    await bob.evalJs(`(() => {
      const ta = document.getElementById('textEditorOverlay');
      ta.focus();
      ta.value = ta.value + ' [BOB]';
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      ta.blur();
    })()`);
    await wait(150);

    // Both move + recolor the SAME blue box ("Offline-First CRDT..." on top-right ~0.62, 0.34) offline!
    const blueStartA = await findElementScreenCenter(alice, 0.62, 0.34);
    await dragOnCanvas(alice, blueStartA.x, blueStartA.y, 80, 45);
    await wait(100);
    await alice.evalJs(`document.querySelector('[data-prop-color="#fbcfe8"], [data-insp-fill="#fbcfe8"]')?.click()`);
    await wait(150);

    const blueStartB = await findElementScreenCenter(bob, 0.62, 0.34);
    await dragOnCanvas(bob, blueStartB.x, blueStartB.y, -70, -35);
    await wait(100);
    await bob.evalJs(`document.querySelector('[data-prop-color="#bbf7d0"], [data-insp-fill="#bbf7d0"]')?.click()`);
    await wait(150);

    // Reconnect BOTH simultaneously
    await alice.evalJs(`document.getElementById('hudToggleOffline').click()`);
    await bob.evalJs(`document.getElementById('hudToggleOffline').click()`);
    await alice.waitUntil(`(document.getElementById('hudStatusText')?.textContent || '').trim().startsWith('Connected')`, 10000, 'Alice reconnect');
    await bob.waitUntil(`(document.getElementById('hudStatusText')?.textContent || '').trim().startsWith('Connected')`, 10000, 'Bob reconnect');
    await wait(900);

    const postSyncA = await alice.exportJsonV2();
    const postSyncB = await bob.exportJsonV2();

    const stickyA = postSyncA.elements.find((e) => e.text?.includes('CollabCanvas 2.0'));
    const stickyB = postSyncB.elements.find((e) => e.text?.includes('CollabCanvas 2.0'));
    assert.ok(stickyA && stickyB, 'Shared sticky note must exist on both clients');
    assert.strictEqual(stickyA.text, stickyB.text, 'Y.Text sticky text must match identically on Alice & Bob');
    assert.ok(
      stickyA.text.includes('[ALICE]') && stickyA.text.includes('[BOB]'),
      `Merged sticky text must keep both Alice and Bob edits, got: "${stickyA.text}"`
    );

    const boxA = postSyncA.elements.find((e) => e.text?.includes('Offline-First CRDT'));
    const boxB = postSyncB.elements.find((e) => e.text?.includes('Offline-First CRDT'));
    assert.ok(boxA && boxB, 'Shared layout box must exist on both clients');
    assert.strictEqual(boxA.x, boxB.x, 'Box X must converge identically');
    assert.strictEqual(boxA.y, boxB.y, 'Box Y must converge identically');
    assert.strictEqual(boxA.color, boxB.color, 'Box color must converge identically');

    // Detect rendered red Conflict Badge on #overlay-stage (drawn on losing client)
    const badgeOnAlice = await scanOverlayForRedConflictBadge(alice);
    const badgeOnBob = await scanOverlayForRedConflictBadge(bob);
    const conflictHost = badgeOnAlice ? alice : bob;
    const badgeRect = badgeOnAlice || badgeOnBob;
    assert.ok(badgeRect, 'Red Conflict Badge (#dc2626) must render visibly on the losing client after offline collision');

    const winningValBeforeRestore = { x: boxA.x, y: boxA.y, color: boxA.color };

    // Click red Conflict Badge -> 1-click restore via ORIGINS.RESTORE
    const hitTargetDiag = await conflictHost.evalJs(`(() => {
      window.__resolvedEvents = [];
      window.__downPts = [];
      window.addEventListener('resolve-conflict', (e) => window.__resolvedEvents.push(e.detail), { once: false });
      document.getElementById('overlay-stage')?.addEventListener('pointerdown', (e) => {
        const r = e.currentTarget.getBoundingClientRect();
        window.__downPts.push({ cx: e.clientX, cy: e.clientY, sx: e.clientX - r.left, sy: e.clientY - r.top, btn: e.button });
      });
      const el = document.elementFromPoint(${badgeRect.clickX}, ${badgeRect.clickY});
      return { id: el?.id || null, cls: el?.className || null, tag: el?.tagName || null };
    })()`);
    await conflictHost.page.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: badgeRect.clickX,
      y: badgeRect.clickY
    });
    await conflictHost.page.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: badgeRect.clickX,
      y: badgeRect.clickY,
      button: 'left',
      clickCount: 1
    });
    await conflictHost.page.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: badgeRect.clickX,
      y: badgeRect.clickY,
      button: 'left',
      clickCount: 1
    });
    await wait(700);

    const postClickDiag = await conflictHost.evalJs(`({
      resolved: window.__resolvedEvents,
      downs: window.__downPts,
      toasts: Array.from(document.querySelectorAll('#toastContainer .toast')).map(t => t.textContent)
    })`);
    const badgeAfterRestore = await scanOverlayForRedConflictBadge(conflictHost);
    assert.strictEqual(badgeAfterRestore, null, `Red Conflict Badge should dismiss after 1-click restore (hit=${JSON.stringify(hitTargetDiag)}, diag=${JSON.stringify(postClickDiag)})`);

    const afterRestoreA = await alice.exportJsonV2();
    const afterRestoreB = await bob.exportJsonV2();
    const rBoxA = afterRestoreA.elements.find((e) => e.id === boxA.id);
    const rBoxB = afterRestoreB.elements.find((e) => e.id === boxB.id);
    assert.strictEqual(rBoxA.x, rBoxB.x, 'Restored box X must replicate identically');
    assert.strictEqual(rBoxA.color, rBoxB.color, 'Restored box color must replicate identically');
    const restoreChangedField =
      rBoxA.x !== winningValBeforeRestore.x ||
      rBoxA.y !== winningValBeforeRestore.y ||
      rBoxA.color !== winningValBeforeRestore.color;
    assert.strictEqual(restoreChangedField, true, 'Clicking Conflict Badge must restore losing field value');

    // Press Ctrl+Z on conflictHost -> verify restore is itself undoable via ORIGINS.RESTORE!
    await conflictHost.page.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      modifiers: 2,
      key: 'z',
      code: 'KeyZ',
      windowsVirtualKeyCode: 90
    });
    await conflictHost.page.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      modifiers: 2,
      key: 'z',
      code: 'KeyZ',
      windowsVirtualKeyCode: 90
    });
    await wait(600);

    const afterUndoRestore = await conflictHost.exportJsonV2();
    const uBox = afterUndoRestore.elements.find((e) => e.id === boxA.id);
    assert.strictEqual(uBox.x, winningValBeforeRestore.x, 'Ctrl+Z must undo ORIGINS.RESTORE back to winning X');
    assert.strictEqual(uBox.color, winningValBeforeRestore.color, 'Ctrl+Z must undo ORIGINS.RESTORE back to winning color');

    metrics.test2 = {
      mergedStickyText: stickyA.text,
      convergedCoords: { x: boxA.x, y: boxA.y, color: boxA.color },
      restoredCoords: { x: rBoxA.x, y: rBoxA.y, color: rBoxA.color },
      conflictBadgePixels: badgeRect.pixelCount,
      conflictHost: conflictHost.user,
      restoreUndoable: true
    };
    console.log(`  ✓ Sticky text merged cleanly: "${stickyA.text}"`);
    console.log(`  ✓ Converged box (${boxA.x}, ${boxA.y}, ${boxA.color}) -> Badge (${badgeRect.pixelCount}px on ${conflictHost.user}) -> Restored & Undone!`);

    // ------------------------------------------------------------------
    // TEST 3: Personal Undo Isolation (Alice Ctrl+Z never reverts Bob)
    // ------------------------------------------------------------------
    console.log('\n▶ TEST 3: Personal Undo Isolation (Alice Ctrl+Z keeps Bob edits intact)');
    const beforeCount = (await alice.exportJsonV2()).elements.length;

    // Wait >600ms so Yjs UndoManager captureTimeout starts a fresh isolated stack frame
    await wait(650);
    await alice.evalJs(`document.querySelector('[data-studio-tab="elements"]').click()`);
    await wait(80);
    await alice.evalJs(`document.querySelector('#studioRailDrawer [data-tool="circle"]').click()`);
    await alice.evalJs(`document.getElementById('btnCloseStudioDrawer')?.click()`);
    await bob.waitUntil(
      `Number(document.getElementById('hudTotalObjects')?.textContent?.replace(/,/g,'')) === ${beforeCount + 1}`,
      8000,
      'Bob sees Alice circle'
    );

    await wait(650);
    await bob.evalJs(`document.querySelector('[data-studio-tab="elements"]').click()`);
    await wait(80);
    await bob.evalJs(`document.querySelector('#studioRailDrawer [data-tool="rectangle"]').click()`);
    await bob.evalJs(`document.getElementById('btnCloseStudioDrawer')?.click()`);
    await alice.waitUntil(
      `Number(document.getElementById('hudTotalObjects')?.textContent?.replace(/,/g,'')) === ${beforeCount + 2}`,
      8000,
      'Alice sees Bob rectangle'
    );

    const preUndoAlice = await alice.exportJsonV2();
    const bobRectEl = preUndoAlice.elements.find((e) => e.type === 'rectangle' && e.text === 'Box');
    assert.ok(bobRectEl, 'Bob newly created rectangle must be present');

    // Alice hits Ctrl+Z once
    await alice.page.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      modifiers: 2,
      key: 'z',
      code: 'KeyZ',
      windowsVirtualKeyCode: 90
    });
    await alice.page.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      modifiers: 2,
      key: 'z',
      code: 'KeyZ',
      windowsVirtualKeyCode: 90
    });

    await Promise.all([
      alice.waitUntil(
        `Number(document.getElementById('hudTotalObjects')?.textContent?.replace(/,/g,'')) === ${beforeCount + 1}`,
        8000,
        'Alice reverted to +1'
      ),
      bob.waitUntil(
        `Number(document.getElementById('hudTotalObjects')?.textContent?.replace(/,/g,'')) === ${beforeCount + 1}`,
        8000,
        'Bob sees Alice undo only'
      )
    ]);

    const postUndoAlice = await alice.exportJsonV2();
    const postUndoBob = await bob.exportJsonV2();
    assert.ok(
      postUndoAlice.elements.some((e) => e.id === bobRectEl.id),
      'Bob rectangle must survive Alice Ctrl+Z on Alice'
    );
    assert.ok(
      postUndoBob.elements.some((e) => e.id === bobRectEl.id),
      'Bob rectangle must survive Alice Ctrl+Z on Bob'
    );

    metrics.test3 = {
      beforeUndoCount: preUndoAlice.elements.length,
      afterAliceUndoCount: postUndoAlice.elements.length,
      bobEditIntact: true
    };
    console.log(
      `  ✓ Alice Ctrl+Z reverted ${preUndoAlice.elements.length} -> ${postUndoAlice.elements.length} objects while preserving Bob's element "${bobRectEl.id}"`
    );

    for (const c of [alice, bob]) {
      assert.strictEqual(c.exceptions.length, 0, `${c.user} had exceptions: ${c.exceptions.join('; ')}`);
      assert.strictEqual(c.consoleErrors.length, 0, `${c.user} had console errors: ${c.consoleErrors.join('; ')}`);
      await c.close();
    }
    clientsToCleanup.length = 0;

    // ------------------------------------------------------------------
    // TEST 4: 500+ Object 60 FPS Stress Test (#gpu-stage + SpatialGrid Culling)
    // ------------------------------------------------------------------
    console.log('\n▶ TEST 4: 500+ Mixed Object 60 FPS Stress Test & Viewport Culling');
    const perfRoom = `phase5-perf-${ts}`;
    const perfShare = await provisionRoomWithShareToken(BASE_URL, perfRoom);
    const perfClient = await openIsolatedClient(browserCdp, perfRoom, 'PerfTester', downloadDir, perfShare);
    clientsToCleanup.push(perfClient);

    // Populate 520+ mixed objects (frames, shapes, stickies, circles, connectors) across pan offsets via Templates UI!
    await perfClient.evalJs(`document.querySelector('[data-studio-tab="templates"]').click()`);
    await wait(150);

    const templateKeys = ['mobile_app_planning', 'system_architecture', 'kanban', 'product_moodboard'];
    for (let i = 0; i < 52; i++) {
      const key = templateKeys[i % templateKeys.length];
      await perfClient.evalJs(
        `document.querySelector('#studioRailDrawer [data-template-key="${key}"]')?.click()`
      );
      // Pan canvas smoothly in world space so templates occupy distinct spatial cells for realistic culling
      const dx = i % 7 === 6 ? -2400 : 480;
      const dy = i % 7 === 6 ? 520 : 0;
      await perfClient.page.send('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x: 700,
        y: 360,
        button: 'middle'
      });
      await perfClient.page.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: 700 - dx / 4,
        y: 360 - dy / 4,
        button: 'middle'
      });
      await perfClient.page.send('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x: 700 - dx / 4,
        y: 360 - dy / 4,
        button: 'middle'
      });
      await wait(35);
    }

    await perfClient.evalJs(`document.getElementById('btnCloseStudioDrawer')?.click()`);
    await perfClient.waitUntil(
      `Number(document.getElementById('hudTotalObjects')?.textContent?.replace(/,/g,'')) >= 520`,
      15000,
      '520+ objects rendered'
    );
    await wait(600);

    // Drive smooth continuous panning while sampling 120 rAF frame intervals directly in the browser!
    const perfStats = await perfClient.evalJs(`(async () => {
      const canvas = document.getElementById('overlay-stage');
      const deltas = [];
      let prev = performance.now();
      let step = 0;
      // Hold Space+drag style middle-button pan across dense region during measurement
      await new Promise((resolve) => {
        function tick(now) {
          const dt = now - prev;
          prev = now;
          if (step > 5) deltas.push(dt);
          step++;
          if (step % 4 === 0) {
            canvas.dispatchEvent(new WheelEvent('wheel', {
              bubbles: true,
              cancelable: true,
              deltaX: step % 8 === 0 ? 45 : -35,
              deltaY: step % 12 === 0 ? 30 : -20,
              clientX: 640,
              clientY: 360
            }));
          }
          if (step >= 126) {
            resolve();
          } else {
            requestAnimationFrame(tick);
          }
        }
        requestAnimationFrame(tick);
      });
      const sorted = [...deltas].sort((a, b) => a - b);
      const avgDt = deltas.reduce((s, v) => s + v, 0) / deltas.length;
      const p50 = sorted[Math.floor(sorted.length * 0.50)];
      const p95 = sorted[Math.floor(sorted.length * 0.95)];
      const underBudget = deltas.filter((d) => d <= 17.5).length;
      return {
        samples: deltas.length,
        avgFps: Math.round(1000 / Math.max(1, avgDt)),
        avgFrameMs: Number(avgDt.toFixed(2)),
        p50FrameMs: Number(p50.toFixed(2)),
        p95FrameMs: Number(p95.toFixed(2)),
        under17_5msPct: Number(((underBudget / deltas.length) * 100).toFixed(1)),
        hudTotalObjects: document.getElementById('hudTotalObjects')?.textContent?.trim(),
        hudVisibleObjects: document.getElementById('hudVisibleObjects')?.textContent?.trim(),
        hudCulledObjects: document.getElementById('hudCulledObjects')?.textContent?.trim(),
        hudFps: document.getElementById('hudFpsValue')?.textContent?.trim(),
        hudFrameTime: document.getElementById('hudFrameTimeValue')?.textContent?.trim()
      };
    })()`);

    assert.ok(Number(perfStats.hudTotalObjects.replace(/,/g, '')) >= 520, 'Must have >= 520 total objects');
    assert.ok(Number(perfStats.hudCulledObjects.replace(/,/g, '')) > 0, 'SpatialGrid must cull off-screen objects');
    assert.ok(perfStats.p50FrameMs <= 17.5, `Median frame time ${perfStats.p50FrameMs}ms exceeded 17.5ms`);
    assert.strictEqual(perfClient.exceptions.length, 0, `Perf client exceptions: ${perfClient.exceptions.join('; ')}`);
    assert.strictEqual(perfClient.consoleErrors.length, 0, `Perf client console errors: ${perfClient.consoleErrors.join('; ')}`);

    metrics.test4 = perfStats;
    console.log(
      `  ✓ ${perfStats.hudTotalObjects} objects (${perfStats.hudVisibleObjects} visible, ${perfStats.hudCulledObjects} culled) -> p50 ${perfStats.p50FrameMs}ms (${perfStats.avgFps} avg FPS, ${perfStats.under17_5msPct}% <= 17.5ms, HUD: ${perfStats.hudFps} FPS / ${perfStats.hudFrameTime})`
    );

    await perfClient.close();
    clientsToCleanup.length = 0;

    console.log('\n======================================================================');
    console.log('📊 PHASE 5 LIVE CHAOS & PERFORMANCE METRICS REPORT');
    console.log('======================================================================');
    console.log(JSON.stringify(metrics, null, 2));
    console.log('🎉 ALL PHASE 5 CHAOS, MERGE, UNDO, AND 60 FPS CHECKS PASSED!');
  } finally {
    await Promise.all(
      clientsToCleanup.map((c) =>
        Promise.race([c.close().catch(() => {}), wait(1500)])
      )
    );
    if (browserCdp) browserCdp.close();
    await new Promise((resolve) => {
      let done = false;
      edgeProc.once('exit', () => { done = true; resolve(); });
      try { edgeProc.kill(); } catch (_killErr) { /* browser already terminated */ }
      setTimeout(() => { if (!done) resolve(); }, 1500);
    });
    await new Promise((resolve) => {
      let done = false;
      serverProc.once('exit', () => { done = true; resolve(); });
      try { serverProc.kill(); } catch (_killErr) { /* server already terminated */ }
      setTimeout(() => { if (!done) resolve(); }, 1500);
    });
    await wait(250);
    try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch (_rmErr) { /* best-effort temp cleanup */ }

    // Remove backups/uploads created solely by this synthetic run
    if (fs.existsSync(BACKUPS_DIR)) {
      for (const f of fs.readdirSync(BACKUPS_DIR)) {
        if (!existingBackups.has(f) && f.startsWith('phase5-')) {
          try { fs.unlinkSync(path.join(BACKUPS_DIR, f)); } catch (_unlinkErr) { /* best-effort cleanup */ }
        }
      }
    }
    if (fs.existsSync(UPLOADS_DIR)) {
      for (const f of fs.readdirSync(UPLOADS_DIR)) {
        if (!existingUploads.has(f)) {
          try { fs.unlinkSync(path.join(UPLOADS_DIR, f)); } catch (_unlinkErr) { /* best-effort cleanup */ }
        }
      }
    }
  }
}

main().catch((err) => {
  console.error('❌ PHASE 5 SUITE FAILED:', err);
  process.exit(1);
});
