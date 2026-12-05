import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../..');

const EDGE_CANDIDATES = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
];
const BROWSER_EXE = EDGE_CANDIDATES.find((p) => fs.existsSync(p));
if (!BROWSER_EXE) {
  throw new Error('Could not locate Microsoft Edge or Chrome executable for visitor E2E.');
}

const PORT = Number(process.env.VISITOR_E2E_PORT || 3102);
const CDP_PORT = Number(process.env.VISITOR_CDP_PORT || 9247);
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
    if (!this.listeners.has(method)) this.listeners.set(method, []);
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
        res: (val) => {
          clearTimeout(timer);
          res(val);
        },
        rej: (err) => {
          clearTimeout(timer);
          rej(err);
        }
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    try {
      this.ws.close();
    } catch (_closeErr) {
      // Ignore CDP socket close errors during teardown.
    }
  }
}

async function openFreshVisitorPage(browserCdp, url) {
  const { browserContextId } = await browserCdp.send('Target.createBrowserContext', {
    disposeOnDetach: true
  });
  const { targetId } = await browserCdp.send('Target.createTarget', {
    url: 'about:blank',
    width: 1360,
    height: 820,
    newWindow: true,
    browserContextId
  });

  const infoRes = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`);
  const targets = await infoRes.json();
  const target = targets.find((t) => t.id === targetId);
  if (!target?.webSocketDebuggerUrl) {
    throw new Error(`No CDP target debugger URL for ${targetId}`);
  }

  const pageCdp = new CDPConnection(target.webSocketDebuggerUrl);
  await pageCdp.open();
  await pageCdp.send('Page.enable');
  await pageCdp.send('Runtime.enable');

  const pageErrors = [];
  pageCdp.on('Runtime.exceptionThrown', (params) => {
    const text = params?.exceptionDetails?.text || params?.exceptionDetails?.exception?.description || 'Runtime exception';
    pageErrors.push(text);
  });

  const evaluate = async (expression) => {
    const r = await pageCdp.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true
    });
    if (r.exceptionDetails) {
      throw new Error(
        `Evaluate error: ${r.exceptionDetails.text || r.exceptionDetails.exception?.description || JSON.stringify(r.exceptionDetails)}`
      );
    }
    return r.result?.value;
  };

  const waitUntil = async (fnExpr, timeoutMs = 15000, label = 'condition') => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const val = await evaluate(fnExpr);
      if (val) return val;
      await wait(120);
    }
    throw new Error(`Timed out waiting for ${label}`);
  };

  await pageCdp.send('Page.navigate', { url });
  await waitUntil(`document.readyState === 'complete'`, 15000, `document load (${url})`);

  return {
    browserContextId,
    targetId,
    pageCdp,
    pageErrors,
    evaluate,
    waitUntil,
    async close() {
      pageCdp.close();
      await browserCdp.send('Target.disposeBrowserContext', { browserContextId }).catch(() => {});
    }
  };
}

async function dismissLaunchReelIfVisible(page) {
  await page.evaluate(`(() => {
    const skip = document.querySelector('#reelSkipBtn, .reel-skip-btn');
    if (skip) skip.click();
  })()`);
  await page.waitUntil(`(() => {
    const reel = document.getElementById('launchReelContainer');
    return !reel || reel.style.display === 'none' || reel.innerHTML.trim() === '';
  })()`, 8000, 'launch reel dismissal');
}

async function waitForCanvasReady(page) {
  await page.waitUntil(`(() => {
    const cv = document.getElementById('canvasView');
    const stage = document.getElementById('gpu-stage');
    const title = document.getElementById('boardTitleInput') || document.querySelector('[data-board-title]');
    const wsConnected = document.body.innerText.includes('Synced') || document.getElementById('brandPersistenceBadge');
    return cv && cv.style.display !== 'none' && stage && Boolean(wsConnected || title);
  })()`, 15000, 'canvas ready');
  // Wait for /api/rooms/:id lookup & Yjs sync settle
  await page.waitUntil(`(() => {
    const params = new URLSearchParams(window.location.search);
    return params.has('room');
  })()`, 10000, 'room query param');
}

async function verifyCurrentRoomOwnedByVisitor(page) {
  const roomId = await page.evaluate(`new URLSearchParams(window.location.search).get('room')`);
  assert.ok(roomId && roomId.startsWith('board-v1-'), `Expected server-generated roomId, got ${roomId}`);
  const roomInfo = await page.evaluate(`(async () => {
    const res = await fetch('/api/rooms/' + encodeURIComponent(${JSON.stringify(roomId)}), { credentials: 'same-origin' });
    return { status: res.status, data: await res.json().catch(() => null) };
  })()`);
  assert.strictEqual(roomInfo.status, 200, `Visitor should own newly opened room ${roomId}, got HTTP ${roomInfo.status}`);
  assert.strictEqual(roomInfo.data?.room?.myRole, 'owner', 'Visitor should be registered as room owner');
  return roomId;
}

async function run() {
  console.log('================================================================');
  console.log('🧭 BROWSER E2E: FRESH VISITOR ENTRY PATHS & 404/403 SECURITY');
  console.log('================================================================\n');

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nullstudio-visitor-e2e-'));
  const dataRoot = path.join(tempRoot, 'data');
  const uploadsRoot = path.join(tempRoot, 'uploads');
  fs.mkdirSync(dataRoot, { recursive: true });
  fs.mkdirSync(uploadsRoot, { recursive: true });

  // Seed one legacy ownerless room in data/rooms.json before booting server
  fs.writeFileSync(
    path.join(dataRoot, 'rooms.json'),
    JSON.stringify(
      {
        'board-v1-legacy99': {
          id: 'board-v1-legacy99',
          name: 'Legacy Protected Board',
          owner: 'Alice (Legacy)',
          workspace: 'Core Studio',
          createdAt: 1700000000000,
          updatedAt: 1700000000000,
          permissions: { 'Alice (Legacy)': 'owner' }
        }
      },
      null,
      2
    )
  );

  const serverProc = spawn(process.execPath, ['server.js'], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      SESSION_SECRET: 'visitor-e2e-strong-session-secret-0123456789abcdef',
      ADMIN_KEY: 'visitor-e2e-admin-key-0123456789',
      DATA_ROOT: dataRoot,
      UPLOADS_DIR: uploadsRoot
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nullstudio-visitor-cdp-'));
  let browserProc = null;
  let browserCdp = null;

  try {
    // Wait for server health
    for (let i = 0; i < 40; i++) {
      try {
        const r = await fetch(`${BASE_URL}/api/health`);
        if (r.ok) break;
      } catch (_pollErr) {
        // Retry until backend server starts listening.
      }
      await wait(150);
    }

    // Create another user's private room via API (not accessible to fresh visitor)
    const ownerSess = await fetch(`${BASE_URL}/api/auth/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: BASE_URL },
      body: '{}'
    });
    assert.ok(ownerSess.ok);
    const ownerCookie = (ownerSess.headers.getSetCookie ? ownerSess.headers.getSetCookie() : [ownerSess.headers.get('set-cookie')])
      .map((c) => String(c).split(';')[0])
      .join('; ');
    const createOtherRes = await fetch(`${BASE_URL}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: ownerCookie, Origin: BASE_URL },
      body: JSON.stringify({ roomId: 'board-v1-otherprivate', name: 'Private Owner Room' })
    });
    assert.strictEqual(createOtherRes.status, 201);

    browserProc = spawn(
      BROWSER_EXE,
      [
        `--remote-debugging-port=${CDP_PORT}`,
        `--user-data-dir=${userDataDir}`,
        '--headless=new',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-gpu',
        'about:blank'
      ],
      { stdio: 'ignore' }
    );

    let browserWsUrl = null;
    for (let i = 0; i < 40; i++) {
      try {
        const verRes = await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`);
        if (verRes.ok) {
          const v = await verRes.json();
          browserWsUrl = v.webSocketDebuggerUrl;
          break;
        }
      } catch (_cdpPollErr) {
        // Retry until Chromium CDP endpoint becomes ready.
      }
      await wait(150);
    }
    assert.ok(browserWsUrl, 'CDP browser did not become ready');
    browserCdp = new CDPConnection(browserWsUrl);
    await browserCdp.open();

    // ------------------------------------------------------------------
    // ENTRY PATH 1: Landing page -> Template card + reload (?room= reload)
    // ------------------------------------------------------------------
    console.log('▶ 1. Fresh visitor: Landing Page template card -> Canvas -> Page Reload');
    const p1 = await openFreshVisitorPage(browserCdp, `${BASE_URL}/`);
    try {
      await dismissLaunchReelIfVisible(p1);
      await p1.waitUntil(`Boolean(document.querySelector('.ns-tpl-card'))`, 10000, 'landing template card');
      await p1.evaluate(`document.querySelector('.ns-tpl-card').click()`);
      await waitForCanvasReady(p1);
      const room1 = await verifyCurrentRoomOwnedByVisitor(p1);

      // Simulate reopening/reloading last opened room via URL
      await p1.pageCdp.send('Page.reload', { ignoreCache: false });
      await p1.waitUntil(`document.readyState === 'complete'`, 15000, 'reload complete');
      await waitForCanvasReady(p1);
      const roomAfterReload = await verifyCurrentRoomOwnedByVisitor(p1);
      assert.strictEqual(roomAfterReload, room1);
      assert.strictEqual(p1.pageErrors.length, 0, `Unexpected page errors: ${p1.pageErrors.join('; ')}`);
      console.log(`  ✓ Landing template opened & persisted across reload (${room1})`);
    } finally {
      await p1.close();
    }

    // ------------------------------------------------------------------
    // ENTRY PATH 2 & 3: Landing CTA -> Dashboard -> New Board & Dashboard Template & Reopen
    // ------------------------------------------------------------------
    console.log('▶ 2. Fresh visitor: Landing -> Dashboard -> New Board -> Reopen & Template');
    const p2 = await openFreshVisitorPage(browserCdp, `${BASE_URL}/`);
    try {
      await dismissLaunchReelIfVisible(p2);
      await p2.evaluate(`document.getElementById('landingBtnCreateNav').click()`);
      await p2.waitUntil(`(() => {
        const d = document.getElementById('dashboardView');
        return d && d.style.display !== 'none' && Boolean(document.getElementById('dashNewBoardBtn'));
      })()`, 10000, 'dashboard view');

      // New Board button
      await p2.evaluate(`document.getElementById('dashNewBoardBtn').click()`);
      await waitForCanvasReady(p2);
      const createdRoom = await verifyCurrentRoomOwnedByVisitor(p2);

      // Go back to Dashboard, confirm board is listed, reopen it
      await p2.evaluate(`(() => {
        const btn = document.getElementById('btnGoDashboard') || document.getElementById('btnBackToDashboard');
        if (btn) btn.click();
        else window.location.hash = '#dashboard';
      })()`);
      await p2.waitUntil(`(() => {
        const d = document.getElementById('dashboardView');
        return d && d.style.display !== 'none' && Boolean(document.querySelector('[data-board="${createdRoom}"]'));
      })()`, 10000, 'board card on dashboard');
      await p2.evaluate(`document.querySelector('.dash-open-board-btn[data-board="${createdRoom}"]').click()`);
      await waitForCanvasReady(p2);
      assert.strictEqual(await verifyCurrentRoomOwnedByVisitor(p2), createdRoom);

      // Back to Dashboard -> Templates tab -> launch template
      await p2.evaluate(`(() => {
        const btn = document.getElementById('btnGoDashboard') || document.getElementById('btnBackToDashboard');
        if (btn) btn.click();
        else window.location.hash = '#dashboard';
      })()`);
      await p2.waitUntil(`(() => {
        const d = document.getElementById('dashboardView');
        return d && d.style.display !== 'none' && Boolean(document.querySelector('.dash-nav-item[data-tab="templates"]'));
      })()`, 10000, 'dashboard templates tab button');
      await p2.evaluate(`document.querySelector('.dash-nav-item[data-tab="templates"]').click()`);
      await p2.waitUntil(`Boolean(document.querySelector('.dash-template-card'))`, 10000, 'dashboard template card');
      await p2.evaluate(`document.querySelector('.dash-template-card').click()`);
      await waitForCanvasReady(p2);
      const tplRoom = await verifyCurrentRoomOwnedByVisitor(p2);
      assert.notStrictEqual(tplRoom, createdRoom);
      assert.strictEqual(p2.pageErrors.length, 0, `Unexpected page errors: ${p2.pageErrors.join('; ')}`);
      console.log(`  ✓ Dashboard New Board (${createdRoom}) & Template (${tplRoom}) created cleanly as owner`);
    } finally {
      await p2.close();
    }

    // ------------------------------------------------------------------
    // ENTRY PATH 4: Direct ?room=does-not-exist -> "Board Not Found" -> "Create New Board"
    // ------------------------------------------------------------------
    console.log('▶ 3. Fresh visitor: Direct ?room=missing -> Board Not Found -> Create New Board');
    const p3 = await openFreshVisitorPage(browserCdp, `${BASE_URL}/?room=board-v1-missing99`);
    try {
      const modalTitle = await p3.waitUntil(`(() => {
        const t = document.getElementById('studioModalTitle');
        return t ? t.textContent : '';
      })()`, 10000, 'Board Not Found modal');
      assert.strictEqual(modalTitle.trim(), 'Board Not Found', `Expected "Board Not Found", got "${modalTitle}"`);

      const btnLabel = await p3.evaluate(`document.querySelector('[data-modal-action="confirm"]')?.textContent || ''`);
      assert.strictEqual(btnLabel.trim(), 'Create New Board');

      await p3.evaluate(`document.querySelector('[data-modal-action="confirm"]').click()`);
      await waitForCanvasReady(p3);
      const newRoom = await verifyCurrentRoomOwnedByVisitor(p3);
      assert.notStrictEqual(newRoom, 'board-v1-missing99', 'Must create a fresh server room rather than claiming requested nonexistent ID');
      assert.strictEqual(p3.pageErrors.length, 0, `Unexpected page errors: ${p3.pageErrors.join('; ')}`);
      console.log(`  ✓ "Board Not Found" displayed and "Create New Board" launched ${newRoom}`);
    } finally {
      await p3.close();
    }

    // ------------------------------------------------------------------
    // ENTRY PATH 5: Opening another owner's room & legacy room stays BLOCKED (403)
    // ------------------------------------------------------------------
    console.log('▶ 4. Fresh visitor: Someone else room & legacy room stay blocked (403, cannot claim)');
    for (const blockedRoom of ['board-v1-otherprivate', 'board-v1-legacy99']) {
      const p4 = await openFreshVisitorPage(browserCdp, `${BASE_URL}/?room=${blockedRoom}`);
      try {
        const title = await p4.waitUntil(`(() => {
          const t = document.getElementById('studioModalTitle');
          return t ? t.textContent : '';
        })()`, 10000, `Room Access Required modal for ${blockedRoom}`);
        assert.strictEqual(title.trim(), 'Room Access Required', `Expected access block modal for ${blockedRoom}, got "${title}"`);

        const canvasHidden = await p4.evaluate(`(() => {
          const cv = document.getElementById('canvasView');
          return !cv || cv.style.display === 'none';
        })()`);
        assert.strictEqual(canvasHidden, true, `Blocked room ${blockedRoom} must not open canvas`);

        const claimAttemptStatus = await p4.evaluate(`(async () => {
          const res = await fetch('/api/rooms', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ roomId: ${JSON.stringify(blockedRoom)}, name: 'Steal' })
          });
          return res.status;
        })()`);
        assert.strictEqual(claimAttemptStatus, 403, `Visitor must NOT be able to claim ${blockedRoom}`);
        console.log(`  ✓ ${blockedRoom} remained strictly blocked (403)`);
      } finally {
        await p4.close();
      }
    }

    console.log('\n================================================================');
    console.log('🎉 ALL FRESH VISITOR ENTRY PATHS & 404/403 CHECKS PASSED!');
    console.log('================================================================\n');
  } finally {
    if (browserCdp) browserCdp.close();
    if (browserProc) {
      try {
        browserProc.kill();
      } catch (_killErr) {
        // Browser already terminated.
      }
    }
    try {
      serverProc.kill();
    } catch (_killErr) {
      // Server already terminated.
    }
    await wait(300);
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    } catch (_rmErr) {
      // Best-effort temp directory cleanup.
    }
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch (_rmErr) {
      // Best-effort profile directory cleanup.
    }
  }
}

run().catch((err) => {
  console.error('❌ Visitor entry paths E2E failed:', err);
  process.exit(1);
});
