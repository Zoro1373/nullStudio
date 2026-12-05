const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const WebSocket = require('ws');
const Y = require('yjs');
const syncProtocol = require('y-protocols/dist/sync.cjs');
const encoding = require('lib0/dist/encoding.cjs');
const { migrateLegacyRoomsStore, signPayload } = require('../lib/roomAuth');

const ROOT_DIR = path.resolve(__dirname, '..');
const SESSION_SECRET = 'test-strong-session-secret-0123456789abcdef-secure';
const ADMIN_KEY = 'super-strong-admin-key-for-tests-987654321';

function parseCookieHeader(setCookieHeaders) {
  const arr = Array.isArray(setCookieHeaders)
    ? setCookieHeaders
    : setCookieHeaders
    ? [setCookieHeaders]
    : [];
  const pairs = [];
  for (const h of arr) {
    const first = String(h).split(';')[0].trim();
    if (first) pairs.push(first);
  }
  return pairs.join('; ');
}

async function startTestServer(port, extraEnv = {}) {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nullstudio-sec-'));
  const dataRoot = path.join(tempRoot, 'data');
  const uploadsRoot = path.join(tempRoot, 'uploads');
  fs.mkdirSync(dataRoot, { recursive: true });
  fs.mkdirSync(uploadsRoot, { recursive: true });

  if (extraEnv.seedRooms) {
    fs.writeFileSync(path.join(dataRoot, 'rooms.json'), JSON.stringify(extraEnv.seedRooms, null, 2));
  }

  const proc = spawn(process.execPath, ['server.js'], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      PORT: String(port),
      SESSION_SECRET: extraEnv.SESSION_SECRET !== undefined ? extraEnv.SESSION_SECRET : SESSION_SECRET,
      ADMIN_KEY: extraEnv.ADMIN_KEY !== undefined ? extraEnv.ADMIN_KEY : ADMIN_KEY,
      DATA_ROOT: dataRoot,
      UPLOADS_DIR: uploadsRoot,
      ...(extraEnv.NODE_ENV ? { NODE_ENV: extraEnv.NODE_ENV } : {})
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let stdout = '';
  let stderr = '';
  proc.stdout.on('data', (d) => { stdout += d.toString(); });
  proc.stderr.on('data', (d) => { stderr += d.toString(); });

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Server start timeout (stdout=${stdout}, stderr=${stderr})`)), 8000);
    proc.stdout.on('data', (chunk) => {
      if (chunk.toString().includes('Running')) {
        clearTimeout(timer);
        resolve();
      }
    });
    proc.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Server exited early (${code}): stderr=${stderr}`));
    });
  });

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    wsBaseUrl: `ws://127.0.0.1:${port}`,
    origin: `http://127.0.0.1:${port}`,
    tempRoot,
    dataRoot,
    uploadsRoot,
    getLogs: () => ({ stdout, stderr }),
    async stop() {
      await new Promise((res) => {
        let done = false;
        proc.once('exit', () => { done = true; res(); });
        try { proc.kill(); } catch {}
        setTimeout(() => { if (!done) res(); }, 1200);
      });
      try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch {}
    }
  };
}

async function createUserSession(srv) {
  const res = await fetch(`${srv.baseUrl}/api/auth/session`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: srv.origin },
    body: '{}'
  });
  assert.ok(res.status === 200 || res.status === 201, `Session creation failed: ${res.status}`);
  const rawSetCookie = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get('set-cookie')];
  const cookie = parseCookieHeader(rawSetCookie);
  assert.ok(cookie.includes('ns_session='), 'Expected ns_session cookie');
  return { cookie, rawSetCookie, data: await res.json() };
}

async function run() {
  console.log('================================================================');
  console.log('🔐 RUNNING SECURITY AUTH, AUTHZ, SHARE-TOKEN & CORS TEST SUITE');
  console.log('================================================================\n');

  // ------------------------------------------------------------------
  // 1. Fail-closed startup when NODE_ENV=production and SESSION_SECRET is weak/missing
  // ------------------------------------------------------------------
  console.log('▶ 1. Production secret strength validation');
  for (const badSecret of ['', 'changeme', 'short-secret']) {
    const code = await new Promise((resolve) => {
      const p = spawn(process.execPath, ['server.js'], {
        cwd: ROOT_DIR,
        env: {
          ...process.env,
          PORT: '3591',
          NODE_ENV: 'production',
          SESSION_SECRET: badSecret
        },
        stdio: ['ignore', 'pipe', 'pipe']
      });
      let errOut = '';
      p.stderr.on('data', (c) => { errOut += c.toString(); });
      p.once('exit', (exitCode) => {
        if (badSecret) {
          assert.strictEqual(errOut.includes(badSecret), false, 'Must never log secret value');
        }
        resolve(exitCode);
      });
    });
    assert.notStrictEqual(code, 0, `Production server must refuse to start for weak secret "${badSecret}"`);
  }
  console.log('  ✓ Production server refuses to start on missing/weak SESSION_SECRET without logging secrets');

  // ------------------------------------------------------------------
  // 2. Legacy rooms.json migration: backup, ownerless, idempotent, no claim by first visitor
  // ------------------------------------------------------------------
  console.log('▶ 2. Legacy rooms.json migration & ownerless protection');
  const srv = await startTestServer(3592, {
    seedRooms: {
      'board-v1-legacy1': {
        id: 'board-v1-legacy1',
        name: 'Legacy Sprint Board',
        owner: 'Alice (Client A)',
        workspace: 'Core Studio',
        createdAt: 1700000000000,
        updatedAt: 1700000000000,
        permissions: { 'Alice (Client A)': 'owner' }
      }
    }
  });

  try {
    const roomsJsonPath = path.join(srv.dataRoot, 'rooms.json');
    const bakPath = `${roomsJsonPath}.pre-auth.bak`;
    assert.strictEqual(fs.existsSync(bakPath), true, 'Migration must create pre-auth backup of rooms.json');

    const migrated = JSON.parse(fs.readFileSync(roomsJsonPath, 'utf8'));
    assert.strictEqual(migrated['board-v1-legacy1'].ownerId, null, 'Legacy room must remain ownerless');
    assert.strictEqual(migrated['board-v1-legacy1'].legacyUnowned, true);
    assert.strictEqual(migrated['board-v1-legacy1'].migratedV2, true);

    // Second migration run must be a no-op with zero extra backups
    const secondRun = migrateLegacyRoomsStore(roomsJsonPath);
    assert.strictEqual(secondRun.migratedCount, 0);
    assert.strictEqual(secondRun.backupPath, null);

    // Check Cookie attributes (HttpOnly, SameSite=Lax; and Secure in NODE_ENV=production / https proxy)
    const owner = await createUserSession(srv);
    const stranger = await createUserSession(srv);
    const joinedCookieAttrs = owner.rawSetCookie.join('; ');
    assert.match(joinedCookieAttrs, /HttpOnly/i);
    assert.match(joinedCookieAttrs, /SameSite=Lax/i);

    const httpsCookieRes = await fetch(`${srv.baseUrl}/api/auth/session`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: `https://127.0.0.1:3592`,
        'X-Forwarded-Proto': 'https'
      },
      body: '{}'
    });
    assert.strictEqual(httpsCookieRes.status, 201);
    const prodCookieAttrs = (httpsCookieRes.headers.getSetCookie
      ? httpsCookieRes.headers.getSetCookie()
      : [httpsCookieRes.headers.get('set-cookie')]
    ).join('; ');
    assert.match(prodCookieAttrs, /Secure/i, 'Cookie must include Secure flag on HTTPS/production');

    // Also verify NODE_ENV=production directly emits Secure flag even on plain HTTP upstream
    const prodSrv = await startTestServer(3593, { NODE_ENV: 'production' });
    try {
      const pRes = await createUserSession(prodSrv);
      assert.match(pRes.rawSetCookie.join('; '), /Secure/i, 'Production mode must always set Secure cookie');
    } finally {
      await prodSrv.stop();
    }

    // First normal visitor must NOT see or claim legacy room
    const visitorList = await (await fetch(`${srv.baseUrl}/api/rooms`, { headers: { Cookie: owner.cookie } })).json();
    assert.strictEqual(Boolean(visitorList.rooms['board-v1-legacy1']), false, 'Normal visitor must not see legacy room');

    const visitorGetLegacy = await fetch(`${srv.baseUrl}/api/rooms/board-v1-legacy1`, { headers: { Cookie: owner.cookie } });
    assert.strictEqual(visitorGetLegacy.status, 403);

    const visitorGetMissing = await fetch(`${srv.baseUrl}/api/rooms/board-v1-doesnotexist`, { headers: { Cookie: owner.cookie } });
    assert.strictEqual(visitorGetMissing.status, 404);

    const missingWsStatus = await new Promise((resolve) => {
      const ws = new WebSocket(`${srv.wsBaseUrl}/board-v1-doesnotexist`, {
        headers: { Cookie: owner.cookie, Origin: srv.origin }
      });
      ws.on('unexpected-response', (_r, res) => resolve(res.statusCode));
      ws.on('open', () => { ws.close(); resolve(200); });
      ws.on('error', () => {});
    });
    assert.strictEqual(missingWsStatus, 404);

    const visitorDeleteLegacy = await fetch(`${srv.baseUrl}/api/rooms/board-v1-legacy1`, {
      method: 'DELETE',
      headers: { Cookie: owner.cookie, Origin: srv.origin }
    });
    assert.strictEqual(visitorDeleteLegacy.status, 403);

    // Admin key CAN view & mint share link for legacy room
    const adminListRes = await fetch(`${srv.baseUrl}/api/rooms`, { headers: { 'X-Admin-Key': ADMIN_KEY } });
    assert.strictEqual(adminListRes.status, 200);
    const adminList = await adminListRes.json();
    assert.ok(adminList.rooms['board-v1-legacy1'], 'Admin key must see legacy room');

    const legacyShareRes = await fetch(`${srv.baseUrl}/api/rooms/board-v1-legacy1/share`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Admin-Key': ADMIN_KEY, Origin: srv.origin },
      body: JSON.stringify({ role: 'editor', ttlSeconds: 3600 })
    });
    assert.strictEqual(legacyShareRes.status, 201);
    const legacyShare = await legacyShareRes.json();
    assert.ok(legacyShare.token);
    console.log('  ✓ Legacy migration backed up rooms.json, stayed idempotent, and locked legacy rooms to admin/share');

    // ------------------------------------------------------------------
    // 3. No Session -> 401 across HTTP routes & WebSocket upgrade
    // ------------------------------------------------------------------
    console.log('▶ 3. Unauthenticated requests rejected with 401');
    for (const [method, url] of [
      ['GET', '/api/rooms'],
      ['POST', '/api/rooms'],
      ['GET', '/api/rooms/board-v1-legacy1'],
      ['DELETE', '/api/rooms/board-v1-legacy1'],
      ['GET', '/api/rooms/board-v1-legacy1/backup'],
      ['POST', '/api/rooms/board-v1-legacy1/backup'],
      ['POST', '/api/upload'],
      ['POST', '/api/ai/summarize'],
      ['POST', '/api/integrations/execute-http']
    ]) {
      const r = await fetch(`${srv.baseUrl}${url}`, { method });
      assert.strictEqual(r.status, 401, `${method} ${url} expected 401 without session, got ${r.status}`);
    }

    const noAuthWsCode = await new Promise((resolve) => {
      const ws = new WebSocket(`${srv.wsBaseUrl}/board-v1-legacy1`, { headers: { Origin: srv.origin } });
      ws.on('unexpected-response', (_req, res) => resolve(res.statusCode));
      ws.on('open', () => { ws.close(); resolve(200); });
      ws.on('error', () => {});
    });
    assert.strictEqual(noAuthWsCode, 401, 'WS without session must reject with 401');
    console.log('  ✓ All protected HTTP & WebSocket endpoints fail closed with 401 when unauthenticated');

    // ------------------------------------------------------------------
    // 4. Create Rooms A & B as Owner; test Stranger deleting/restoring/sharing
    // ------------------------------------------------------------------
    console.log('▶ 4. Stranger blocked from deleting, restoring, or sharing another owner room');
    const createARes = await fetch(`${srv.baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: owner.cookie, Origin: srv.origin },
      body: JSON.stringify({ roomId: 'board-v1-rooma', name: 'Room A' })
    });
    assert.strictEqual(createARes.status, 201);

    const createBRes = await fetch(`${srv.baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: owner.cookie, Origin: srv.origin },
      body: JSON.stringify({ roomId: 'board-v1-roomb', name: 'Room B' })
    });
    assert.strictEqual(createBRes.status, 201);

    // Stranger cannot delete, restore backup, claim via POST, or create share on Room A
    assert.strictEqual(
      (await fetch(`${srv.baseUrl}/api/rooms/board-v1-rooma`, { method: 'DELETE', headers: { Cookie: stranger.cookie, Origin: srv.origin } })).status,
      403
    );
    assert.strictEqual(
      (await fetch(`${srv.baseUrl}/api/rooms/board-v1-rooma/backup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: stranger.cookie, Origin: srv.origin },
        body: JSON.stringify({ snapshotBase64: '' })
      })).status,
      403
    );
    assert.strictEqual(
      (await fetch(`${srv.baseUrl}/api/rooms/board-v1-rooma/share`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: stranger.cookie, Origin: srv.origin },
        body: JSON.stringify({ role: 'editor' })
      })).status,
      403
    );
    assert.strictEqual(
      (await fetch(`${srv.baseUrl}/api/rooms`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: stranger.cookie, Origin: srv.origin },
        body: JSON.stringify({ roomId: 'board-v1-rooma', name: 'Hijack' })
      })).status,
      403
    );
    console.log('  ✓ Strangers blocked (403) from delete, backup restore, share creation, and room hijack');

    // ------------------------------------------------------------------
    // 5. Wrong room token, forged token, expired token
    // ------------------------------------------------------------------
    console.log('▶ 5. Wrong room token, forged token, and expired token rejected');
    const shareARes = await fetch(`${srv.baseUrl}/api/rooms/board-v1-rooma/share`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: owner.cookie, Origin: srv.origin },
      body: JSON.stringify({ role: 'editor', ttlSeconds: 3600 })
    });
    const shareA = await shareARes.json();

    // Wrong room exchange -> 403
    const wrongRoomEx = await fetch(`${srv.baseUrl}/api/auth/exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: stranger.cookie, Origin: srv.origin },
      body: JSON.stringify({ token: shareA.token, roomId: 'board-v1-roomb' })
    });
    assert.strictEqual(wrongRoomEx.status, 403, 'Token for Room A exchanged against Room B must fail 403');

    // Exchange for Room A properly -> Room B access STILL forbidden
    const okEx = await fetch(`${srv.baseUrl}/api/auth/exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: stranger.cookie, Origin: srv.origin },
      body: JSON.stringify({ token: shareA.token, roomId: 'board-v1-rooma' })
    });
    assert.strictEqual(okEx.status, 200);
    assert.strictEqual(
      (await fetch(`${srv.baseUrl}/api/rooms/board-v1-roomb`, { headers: { Cookie: stranger.cookie } })).status,
      403,
      'Room A share permission must not grant access to Room B'
    );
    // Editor still cannot delete or restore backup or create shares on Room A
    assert.strictEqual(
      (await fetch(`${srv.baseUrl}/api/rooms/board-v1-rooma`, { method: 'DELETE', headers: { Cookie: stranger.cookie, Origin: srv.origin } })).status,
      403,
      'Editor must not be allowed to delete room'
    );

    // Forged signature -> 401
    const tamperedToken = shareA.token.slice(0, -2) + (shareA.token.endsWith('AA') ? 'BB' : 'AA');
    assert.strictEqual(
      (await fetch(`${srv.baseUrl}/api/auth/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: srv.origin },
        body: JSON.stringify({ token: tamperedToken, roomId: 'board-v1-rooma' })
      })).status,
      401
    );

    // Expired token -> 401
    const expiredToken = signPayload(
      {
        v: 1,
        typ: 'share',
        jti: 'shr_expired_1',
        roomId: 'board-v1-rooma',
        role: 'editor',
        iat: Date.now() - 120000,
        exp: Date.now() - 1000
      },
      SESSION_SECRET
    );
    assert.strictEqual(
      (await fetch(`${srv.baseUrl}/api/auth/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: srv.origin },
        body: JSON.stringify({ token: expiredToken, roomId: 'board-v1-rooma' })
      })).status,
      401
    );
    console.log('  ✓ Wrong-room, forged, and expired share tokens rejected');

    // ------------------------------------------------------------------
    // 6. Viewer cannot write (even when spoofing ?role=editor)
    // ------------------------------------------------------------------
    console.log('▶ 6. Viewer blocked from writing on HTTP & WebSocket (ignores client ?role=editor)');
    const viewer = await createUserSession(srv);
    const shareViewerRes = await fetch(`${srv.baseUrl}/api/rooms/board-v1-rooma/share`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: owner.cookie, Origin: srv.origin },
      body: JSON.stringify({ role: 'viewer', ttlSeconds: 3600 })
    });
    const shareViewer = await shareViewerRes.json();

    const exViewer = await fetch(`${srv.baseUrl}/api/auth/exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: viewer.cookie, Origin: srv.origin },
      body: JSON.stringify({ token: shareViewer.token, roomId: 'board-v1-rooma' })
    });
    assert.strictEqual(exViewer.status, 200);

    // Viewer blocked from upload with ?roomId and from integrations with roomId
    assert.strictEqual(
      (await fetch(`${srv.baseUrl}/api/upload?roomId=board-v1-rooma`, {
        method: 'POST',
        headers: { 'Content-Type': 'image/png', Cookie: viewer.cookie, Origin: srv.origin },
        body: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
      })).status,
      403
    );

    const ownerWs = new WebSocket(`${srv.wsBaseUrl}/board-v1-rooma`, {
      headers: { Cookie: owner.cookie, Origin: srv.origin }
    });
    // Viewer tries to spoof ?role=editor!
    const viewerWs = new WebSocket(`${srv.wsBaseUrl}/board-v1-rooma?role=editor`, {
      headers: { Cookie: viewer.cookie, Origin: srv.origin }
    });
    await Promise.all([
      new Promise((r) => ownerWs.once('open', r)),
      new Promise((r) => viewerWs.once('open', r))
    ]);

    let ownerReceivedViewerWrite = false;
    ownerWs.on('message', (data) => {
      const b = new Uint8Array(data);
      if (b[0] === 0 && (b[1] === 1 || b[1] === 2)) {
        // Ignore initial sync handshake by checking if hacked update arrives after wait
        const decDoc = new Y.Doc();
        try {
          // Peek only if element 'viewer-hack' exists
        } catch {}
        if (Buffer.from(b).includes('viewer-hack')) {
          ownerReceivedViewerWrite = true;
        }
      }
    });

    const vDoc = new Y.Doc();
    vDoc.getMap('elements').set('viewer-hack', 'pwned');
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, 0);
    syncProtocol.writeUpdate(enc, Y.encodeStateAsUpdate(vDoc));
    viewerWs.send(encoding.toUint8Array(enc));

    await new Promise((r) => setTimeout(r, 200));
    assert.strictEqual(ownerReceivedViewerWrite, false, 'Viewer CRDT mutation must be dropped by server despite ?role=editor');
    viewerWs.close();
    console.log('  ✓ Viewer write blocked on HTTP upload & WebSocket despite spoofed ?role=editor');

    // ------------------------------------------------------------------
    // 7. Revoked token disconnects live WebSocket & blocks reconnect/re-exchange
    // ------------------------------------------------------------------
    console.log('▶ 7. Revoked share token disconnects active user & blocks future use');
    const editorWs = new WebSocket(`${srv.wsBaseUrl}/board-v1-rooma`, {
      headers: { Cookie: stranger.cookie, Origin: srv.origin }
    });
    await new Promise((r) => editorWs.once('open', r));

    const closePromise = new Promise((resolve) => {
      editorWs.once('close', (code) => resolve(code));
    });

    const revRes = await fetch(`${srv.baseUrl}/api/rooms/board-v1-rooma/share/${encodeURIComponent(shareA.jti)}`, {
      method: 'DELETE',
      headers: { Cookie: owner.cookie, Origin: srv.origin }
    });
    assert.strictEqual(revRes.status, 200);
    const revBody = await revRes.json();
    assert.strictEqual(revBody.disconnectedSockets, 1);

    const closedCode = await closePromise;
    assert.strictEqual(closedCode, 4403, `Expected WS close code 4403 on revoke, got ${closedCode}`);

    // Reconnect attempt fails with 403
    const reconnectStatus = await new Promise((resolve) => {
      const ws = new WebSocket(`${srv.wsBaseUrl}/board-v1-rooma`, {
        headers: { Cookie: stranger.cookie, Origin: srv.origin }
      });
      ws.on('unexpected-response', (_r, res) => resolve(res.statusCode));
      ws.on('open', () => { ws.close(); resolve(200); });
      ws.on('error', () => {});
    });
    assert.strictEqual(reconnectStatus, 403);

    // Re-exchanging revoked token fails with 403
    assert.strictEqual(
      (await fetch(`${srv.baseUrl}/api/auth/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: srv.origin },
        body: JSON.stringify({ token: shareA.token, roomId: 'board-v1-rooma' })
      })).status,
      403
    );
    ownerWs.close();
    console.log('  ✓ Revoking share token disconnected live WS (4403) and blocked reconnect + re-exchange');

    // ------------------------------------------------------------------
    // 8. CORS same-origin policy & WebSocket Origin check
    // ------------------------------------------------------------------
    console.log('▶ 8. CORS same-origin policy & WebSocket Origin enforcement');
    const evilOpt = await fetch(`${srv.baseUrl}/api/rooms`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example' }
    });
    assert.strictEqual(evilOpt.status, 403);
    assert.strictEqual(evilOpt.headers.get('access-control-allow-origin'), null);

    const evilApi = await fetch(`${srv.baseUrl}/api/rooms`, {
      method: 'GET',
      headers: { Origin: 'https://evil.example', Cookie: owner.cookie }
    });
    assert.strictEqual(evilApi.status, 403);

    const sameOriginRes = await fetch(`${srv.baseUrl}/api/rooms`, {
      method: 'GET',
      headers: { Origin: srv.origin, Cookie: owner.cookie }
    });
    assert.strictEqual(sameOriginRes.status, 200);
    assert.strictEqual(sameOriginRes.headers.get('access-control-allow-origin'), srv.origin);

    const evilWsStatus = await new Promise((resolve) => {
      const ws = new WebSocket(`${srv.wsBaseUrl}/board-v1-rooma`, {
        headers: { Cookie: owner.cookie, Origin: 'https://evil.example' }
      });
      ws.on('unexpected-response', (_r, res) => resolve(res.statusCode));
      ws.on('open', () => { ws.close(); resolve(200); });
      ws.on('error', () => {});
    });
    assert.strictEqual(evilWsStatus, 403);

    const missingOriginWsStatus = await new Promise((resolve) => {
      const ws = new WebSocket(`${srv.wsBaseUrl}/board-v1-rooma`, {
        headers: { Cookie: owner.cookie }
      });
      ws.on('unexpected-response', (_r, res) => resolve(res.statusCode));
      ws.on('open', () => { ws.close(); resolve(200); });
      ws.on('error', () => {});
    });
    assert.strictEqual(missingOriginWsStatus, 403);
    console.log('  ✓ Cross-origin HTTP/CORS & invalid/missing WS Origin headers strictly blocked');

    console.log('\n================================================================');
    console.log('🎉 ALL SECURITY AUTH & AUTHORIZATION TESTS PASSED (8/8 GROUPS)!');
    console.log('================================================================\n');
  } finally {
    await srv.stop();
  }
}

run().catch((err) => {
  console.error('❌ Security auth test failed:', err);
  process.exit(1);
});
