const http = require('http');
const path = require('path');
const { spawn } = require('child_process');
const { loadDotEnvIfPresent } = require('../lib/roomAuth');

const ROOT_DIR = path.resolve(__dirname, '..');
loadDotEnvIfPresent(ROOT_DIR);

const BACKEND_PORT = Number(process.env.PORT || 3000);
const BACKEND_HOST = '127.0.0.1';
const HEALTH_URL = `http://${BACKEND_HOST}:${BACKEND_PORT}/api/health`;
const VITE_BIN = path.join(ROOT_DIR, 'node_modules', 'vite', 'bin', 'vite.js');

function checkBackendHealthy() {
  return new Promise((resolve) => {
    const req = http.get(HEALTH_URL, { timeout: 1000 }, (res) => {
      let body = '';
      res.on('data', (chunk) => {
        body += chunk;
      });
      res.on('end', () => {
        if (res.statusCode === 200) {
          try {
            const parsed = JSON.parse(body);
            resolve(parsed && parsed.status === 'ok');
            return;
          } catch (_parseErr) {
            // Backend health endpoint may return non-JSON while warming up.
          }
        }
        resolve(false);
      });
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function waitForBackend(serverProc, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (serverProc.exitCode !== null) {
      throw new Error(`Backend server exited early with code ${serverProc.exitCode}`);
    }
    if (await checkBackendHealthy()) {
      return;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for backend at ${HEALTH_URL}`);
}

async function main() {
  let serverProc = null;
  let viteProc = null;
  let shuttingDown = false;

  const shutdown = (exitCode = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    for (const child of [viteProc, serverProc]) {
      if (child && child.exitCode === null) {
        try {
          child.kill('SIGTERM');
        } catch (_killErr) {
          // Process already exited.
        }
      }
    }
    setTimeout(() => process.exit(exitCode), 150).unref();
  };

  process.on('SIGINT', () => shutdown(0));
  process.on('SIGTERM', () => shutdown(0));

  const alreadyRunning = await checkBackendHealthy();
  if (alreadyRunning) {
    console.log(`[dev] Backend already listening at http://${BACKEND_HOST}:${BACKEND_PORT}`);
  } else {
    console.log(`[dev] Starting backend server on http://${BACKEND_HOST}:${BACKEND_PORT}...`);
    serverProc = spawn(process.execPath, ['server.js'], {
      cwd: ROOT_DIR,
      env: {
        ...process.env,
        HOST: process.env.HOST || BACKEND_HOST,
        PORT: String(BACKEND_PORT)
      },
      stdio: 'inherit'
    });

    serverProc.on('exit', (code) => {
      if (!shuttingDown) {
        console.error(`[dev] Backend server exited (code ${code ?? 'unknown'}). Stopping dev environment.`);
        shutdown(typeof code === 'number' ? code : 1);
      }
    });

    await waitForBackend(serverProc);
  }

  console.log('[dev] Starting Vite dev server...');
  viteProc = spawn(process.execPath, [VITE_BIN, ...process.argv.slice(2)], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      PORT: String(BACKEND_PORT)
    },
    stdio: 'inherit'
  });

  viteProc.on('exit', (code) => {
    if (!shuttingDown) {
      shutdown(typeof code === 'number' ? code : 0);
    }
  });
}

main().catch((err) => {
  console.error('[dev] Failed to start dev environment:', err.message || err);
  process.exit(1);
});
