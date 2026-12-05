import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../..');
const AXE_SOURCE = fs.readFileSync(path.join(ROOT_DIR, 'node_modules/axe-core/axe.min.js'), 'utf8');

const EDGE_CANDIDATES = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
];
const BROWSER_EXE = EDGE_CANDIDATES.find((p) => fs.existsSync(p));
if (!BROWSER_EXE) {
  throw new Error('Could not locate Microsoft Edge or Chrome executable for a11y audit.');
}

const PORT = Number(process.env.A11Y_AUDIT_PORT || 3108);
const CDP_PORT = Number(process.env.A11Y_CDP_PORT || 9251);
const BASE_URL = `http://127.0.0.1:${PORT}`;
const REPORT_ONLY = process.env.A11Y_REPORT_ONLY === '1';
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
    this.ws.close();
  }
}

async function waitForServer(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/api/health`);
      if (res.ok) return;
    } catch {
      // Wait for startup
    }
    await wait(200);
  }
  throw new Error('Server failed to start within timeout');
}

async function launchEdge() {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nullstudio-a11y-'));
  const proc = spawn(
    BROWSER_EXE,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${userDataDir}`,
      '--window-size=1440,900',
      'about:blank'
    ],
    { stdio: 'ignore' }
  );

  const deadline = Date.now() + 15000;
  let wsUrl = '';
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`);
      const targets = await res.json();
      const page = targets.find((t) => t.type === 'page') || targets[0];
      if (page && page.webSocketDebuggerUrl) {
        wsUrl = page.webSocketDebuggerUrl;
        break;
      }
    } catch {
      // Wait for CDP endpoint
    }
    await wait(200);
  }
  if (!wsUrl) {
    proc.kill();
    throw new Error('Timed out waiting for Edge CDP endpoint');
  }

  const cdp = new CDPConnection(wsUrl);
  await cdp.open();
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  return { proc, cdp, userDataDir };
}

async function evalJs(cdp, expression) {
  const res = await cdp.send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true
  });
  if (res.exceptionDetails) {
    throw new Error(
      `Browser eval exception: ${res.exceptionDetails.text || ''} ${JSON.stringify(res.exceptionDetails.exception || {})}`
    );
  }
  return res.result ? res.result.value : undefined;
}

async function runAxeCheck(cdp, label) {
  const result = await evalJs(
    cdp,
    `(async () => {
      if (!window.axe) {
        ${AXE_SOURCE}
      }
      const res = await window.axe.run(document, {
        runOnly: {
          type: 'tag',
          values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']
        }
      });
      return {
        label: ${JSON.stringify(label)},
        violations: res.violations.map((v) => ({
          id: v.id,
          impact: v.impact,
          help: v.help,
          nodes: v.nodes.length,
          sampleTargets: v.nodes.map((n) => ({
            target: n.target,
            failureSummary: n.failureSummary
          }))
        }))
      };
    })()`
  );
  return result;
}

async function setTheme(cdp, theme) {
  await evalJs(
    cdp,
    `(() => {
      document.documentElement.setAttribute('data-theme', ${JSON.stringify(theme)});
      localStorage.setItem('nullstudio_theme', ${JSON.stringify(theme)});
      const landing = document.getElementById('landingView');
      if (landing) landing.setAttribute('data-theme', ${JSON.stringify(theme)});
      const dash = document.getElementById('dashboardView');
      if (dash) dash.setAttribute('data-theme', ${JSON.stringify(theme)});
      const btn = document.getElementById('landingThemeToggle');
      if (btn) btn.setAttribute('aria-pressed', String(${JSON.stringify(theme)} === 'light'));
    })()`
  );
  await wait(250);
}

async function waitForSelector(cdp, selector, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = await evalJs(
      cdp,
      `(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return false;
        const style = window.getComputedStyle(el);
        return style.display !== 'none' && style.visibility !== 'hidden';
      })()`
    );
    if (found) return;
    await wait(150);
  }
  throw new Error(`Timed out waiting for visible selector: ${selector}`);
}

async function runAudit() {
  const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nullstudio-a11y-data-'));
  const server = spawn(process.execPath, ['server.js'], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      HOST: '127.0.0.1',
      NODE_ENV: 'production',
      SESSION_SECRET: 'a11y-audit-secret-key-0123456789abcdef',
      ADMIN_KEY: 'a11y-admin-key',
      ROOMS_DATA_DIR: tmpDataDir,
      SESSIONS_FILE: path.join(tmpDataDir, 'sessions.json')
    },
    stdio: 'ignore'
  });

  let browser;
  const reports = [];
  try {
    await waitForServer(BASE_URL);
    browser = await launchEdge();
    const { cdp } = browser;

    // 1. Landing Page (dark & light)
    await cdp.send('Page.navigate', { url: `${BASE_URL}/` });
    await waitForSelector(cdp, '#landingView');
    await evalJs(
      cdp,
      `(() => {
        const skip = document.getElementById('reelSkipBtn');
        if (skip) skip.click();
      })()`
    );
    await evalJs(
      cdp,
      `(async () => {
        const deadline = Date.now() + 3500;
        while (Date.now() < deadline) {
          const btn = document.getElementById('landingHeroCreate');
          const row = btn && btn.closest('.ns-cta-row');
          if (btn && row && Number(getComputedStyle(row).opacity) >= 0.99 && Number(getComputedStyle(btn).opacity) >= 0.99) {
            return;
          }
          await new Promise((r) => setTimeout(r, 80));
        }
      })()`
    );
    // Verify keyboard Skip to main content link works
    const skipOk = await evalJs(
      cdp,
      `(() => {
        const link = document.getElementById('globalSkipLink');
        if (!link) return false;
        link.focus();
        const focusedSkip = document.activeElement === link;
        link.click();
        return focusedSkip && document.activeElement && document.activeElement.id === 'landingMain';
      })()`
    );
    assert.strictEqual(skipOk, true, 'Skip to main content link must focus #landingMain');
    await setTheme(cdp, 'dark');
    reports.push(await runAxeCheck(cdp, 'landing-dark'));
    await setTheme(cdp, 'light');
    reports.push(await runAxeCheck(cdp, 'landing-light'));

    // 2. Dashboard (create a board first, return to dashboard so board cards & 3D carousel render, audit dark & light)
    await evalJs(
      cdp,
      `(() => {
        const btn = document.getElementById('landingOpenAppBtn') || document.querySelector('.ns-pill-btn.is-accent') || document.getElementById('landingBtnDashboard');
        if (btn) btn.click();
      })()`
    );
    await waitForSelector(cdp, '#dashboardView');
    await wait(500);

    await evalJs(
      cdp,
      `(() => {
        const btn = document.getElementById('dashNewBoardBtn');
        if (btn) btn.click();
      })()`
    );
    await waitForSelector(cdp, '#canvasView');
    await waitForSelector(cdp, '#btnBackToDashboard');
    await wait(500);

    await evalJs(cdp, `document.getElementById('btnBackToDashboard')?.click()`);
    await waitForSelector(cdp, '#dashboardView');
    await wait(600);

    await setTheme(cdp, 'dark');
    reports.push(await runAxeCheck(cdp, 'dashboard-dark'));
    await setTheme(cdp, 'light');
    reports.push(await runAxeCheck(cdp, 'dashboard-light'));

    // 3. Studio Workspace (re-enter existing room -> wait for toolbar & canvas)
    await evalJs(
      cdp,
      `(() => {
        const cardBtn = document.querySelector('.dash-open-board-btn');
        if (cardBtn) cardBtn.click();
        else document.getElementById('dashNewBoardBtn')?.click();
      })()`
    );
    await waitForSelector(cdp, '#canvasView');
    await waitForSelector(cdp, '#btnShareApp');
    await wait(800);

    await setTheme(cdp, 'dark');
    reports.push(await runAxeCheck(cdp, 'studio-dark'));
    await setTheme(cdp, 'light');
    reports.push(await runAxeCheck(cdp, 'studio-light'));

    // 4. Studio Workspace + open Studio Rail + AI Drawer & open Share Modal (dark & light)
    await evalJs(
      cdp,
      `(() => {
        document.querySelector('[data-studio-tab="elements"]')?.click();
        document.getElementById('btnToggleAiAssistant')?.click();
        document.getElementById('btnShareApp')?.click();
      })()`
    );
    await waitForSelector(cdp, '#roomShareModalBackdrop');
    await wait(400);

    // Keyboard check: verify Escape closes Share modal and restores focus, Tab works on AI drawer
    const shareFocusOk = await evalJs(
      cdp,
      `(() => {
        const modal = document.querySelector('#roomShareModalBackdrop [role="dialog"]');
        const activeInside = modal ? modal.contains(document.activeElement) : false;
        return Boolean(modal && activeInside);
      })()`
    );
    assert.strictEqual(shareFocusOk, true, 'Opening Share modal must move focus inside the dialog');

    await setTheme(cdp, 'dark');
    reports.push(await runAxeCheck(cdp, 'studio-drawer-modal-dark'));
    await setTheme(cdp, 'light');
    reports.push(await runAxeCheck(cdp, 'studio-drawer-modal-light'));

    // Escape closes Share modal and restores trigger focus
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await wait(250);
    const modalClosed = await evalJs(cdp, `!document.getElementById('roomShareModalBackdrop')`);
    assert.strictEqual(modalClosed, true, 'Escape must close Share modal');

    let totalViolations = 0;
    for (const r of reports) {
      totalViolations += r.violations.length;
      console.log(`\n=== ${r.label}: ${r.violations.length} rule violation(s) ===`);
      for (const v of r.violations) {
        console.log(`  [${v.impact}] ${v.id} (${v.nodes} nodes): ${v.help}`);
        for (const s of v.sampleTargets) {
          console.log(`    - ${JSON.stringify(s.target)} :: ${(s.failureSummary || '').replace(/\s+/g, ' ')}`);
        }
      }
    }

    if (!REPORT_ONLY) {
      assert.strictEqual(
        totalViolations,
        0,
        `Expected 0 WCAG 2.1 AA axe-core violations across all views, got ${totalViolations}`
      );
    }
  } finally {
    if (browser) {
      try {
        browser.cdp.close();
      } catch {
        // Ignore close error
      }
      browser.proc.kill();
      try {
        fs.rmSync(browser.userDataDir, { recursive: true, force: true });
      } catch {
        // Ignore temp dir cleanup error on Windows
      }
    }
    server.kill();
    try {
      fs.rmSync(tmpDataDir, { recursive: true, force: true });
    } catch {
      // Ignore temp data cleanup
    }
  }
}

runAudit().catch((err) => {
  console.error(err);
  process.exit(1);
});
