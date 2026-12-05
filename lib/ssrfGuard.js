const dns = require('dns');
const http = require('http');
const https = require('https');
const net = require('net');

const MAX_UPSTREAM_RESPONSE_BYTES = 5 * 1024 * 1024; // 5 MB

/**
 * Error thrown when an outbound integration target violates SSRF policy.
 */
class SsrfPolicyError extends Error {
  /**
   * @param {string} message
   * @param {number} [statusCode=403]
   */
  constructor(message, statusCode = 403) {
    super(message);
    this.name = 'SsrfPolicyError';
    this.statusCode = statusCode;
    this.blocked = statusCode === 403;
  }
}

function isBlockedIpv4Bytes(a, b, c, _d) {
  if (a === 0) return true; // 0.0.0.0/8 ("this" network)
  if (a === 10) return true; // 10.0.0.0/8 (RFC1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local & cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC1918)
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 (IETF protocol)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC1918)
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 (benchmarking)
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved/broadcast
  return false;
}

function parseIpv6ToHextets(ip) {
  let clean = String(ip || '').split('%')[0].toLowerCase();
  if (!clean) return null;

  // Handle embedded IPv4 tail if present (e.g. ::ffff:127.0.0.1)
  const lastColon = clean.lastIndexOf(':');
  let embeddedIpv4Hextets = null;
  if (lastColon !== -1 && clean.slice(lastColon + 1).includes('.')) {
    const ipv4Part = clean.slice(lastColon + 1);
    if (!net.isIPv4(ipv4Part)) return null;
    const octs = ipv4Part.split('.').map(Number);
    embeddedIpv4Hextets = [((octs[0] << 8) | octs[1]) & 0xffff, ((octs[2] << 8) | octs[3]) & 0xffff];
    clean = clean.slice(0, lastColon);
    if (clean.endsWith(':')) {
      clean = `${clean}0`; // preserve trailing :: before trimming placeholder later
    }
  }

  const dblIdx = clean.indexOf('::');
  if (dblIdx !== -1 && clean.indexOf('::', dblIdx + 2) !== -1) return null;

  const targetLen = embeddedIpv4Hextets ? 6 : 8;
  let hextets;

  if (dblIdx !== -1) {
    const leftRaw = clean.slice(0, dblIdx);
    let rightRaw = clean.slice(dblIdx + 2);
    if (embeddedIpv4Hextets && rightRaw === '0' && clean.endsWith('::0')) {
      rightRaw = '';
    }
    const left = leftRaw ? leftRaw.split(':') : [];
    const right = rightRaw ? rightRaw.split(':') : [];
    const fill = targetLen - (left.length + right.length);
    if (fill < 0) return null;
    const leftNums = left.map((h) => parseInt(h, 16));
    const rightNums = right.map((h) => parseInt(h, 16));
    if ([...leftNums, ...rightNums].some((n) => !Number.isInteger(n) || n < 0 || n > 0xffff)) return null;
    hextets = [...leftNums, ...new Array(fill).fill(0), ...rightNums];
  } else {
    const parts = clean.split(':');
    if (parts.length !== targetLen) return null;
    hextets = parts.map((h) => parseInt(h, 16));
    if (hextets.some((n) => !Number.isInteger(n) || n < 0 || n > 0xffff)) return null;
  }

  if (embeddedIpv4Hextets) {
    hextets.push(...embeddedIpv4Hextets);
  }
  return hextets.length === 8 ? hextets : null;
}

/**
 * Checks whether an IP address falls inside private, loopback, link-local, or reserved ranges.
 * @param {string} rawIp
 * @returns {boolean}
 */
function isBlockedIp(rawIp) {
  const clean = String(rawIp || '').trim().replace(/^\[|\]$/g, '').split('%')[0];
  const ipVersion = net.isIP(clean);
  if (ipVersion === 4) {
    const [a, b, c, d] = clean.split('.').map(Number);
    return isBlockedIpv4Bytes(a, b, c, d);
  }
  if (ipVersion === 6) {
    const h = parseIpv6ToHextets(clean);
    if (!h) return true;
    const allZero = h.every((x) => x === 0);
    const isLoopback = h.slice(0, 7).every((x) => x === 0) && h[7] === 1;
    if (allZero || isLoopback) return true; // :: and ::1
    if ((h[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
    if ((h[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((h[0] & 0xffc0) === 0xfec0) return true; // fec0::/10 deprecated site-local
    if ((h[0] & 0xff00) === 0xff00) return true; // ff00::/8 multicast

    // IPv4-mapped (::ffff:w.x.y.z) or IPv4-compatible (::w.x.y.z) or NAT64 (64:ff9b::/96)
    const isIpv4Mapped = h.slice(0, 5).every((x) => x === 0) && (h[5] === 0xffff || h[5] === 0);
    const isNat64 = h[0] === 0x0064 && h[1] === 0xff9b && h.slice(2, 6).every((x) => x === 0);
    if (isIpv4Mapped || isNat64) {
      const a = (h[6] >> 8) & 0xff;
      const b = h[6] & 0xff;
      const c = (h[7] >> 8) & 0xff;
      const d = h[7] & 0xff;
      return isBlockedIpv4Bytes(a, b, c, d);
    }
    return false;
  }
  return true; // Unknown/invalid IP string is blocked by default
}

/**
 * Checks whether a hostname targets localhost, `.local`, `.internal`, or `.arpa` domains.
 * @param {string} hostname
 * @returns {boolean}
 */
function isBlockedHostname(hostname) {
  const lower = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!lower) return true;
  return (
    lower === 'localhost' ||
    lower === 'ip6-localhost' ||
    lower === 'ip6-loopback' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower.endsWith('.arpa')
  );
}

/**
 * Validates an outbound URL against SSRF policy and resolves a pinned public IP address.
 * @param {string} rawUrl
 * @returns {Promise<{ parsed: URL, pinned: { address: string, family: number } }>}
 */
async function resolveAndPinUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl));
  } catch {
    throw new SsrfPolicyError('Invalid target URL', 400);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new SsrfPolicyError('Only http and https protocols are allowed', 400);
  }

  if (parsed.username || parsed.password) {
    throw new SsrfPolicyError('URLs with embedded credentials are not allowed', 400);
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, '');
  if (!hostname || isBlockedHostname(hostname)) {
    throw new SsrfPolicyError(`Blocked target host "${hostname || '(empty)'}" by SSRF policy`, 403);
  }

  let pinned;
  const literalFamily = net.isIP(hostname);
  if (literalFamily) {
    if (isBlockedIp(hostname)) {
      throw new SsrfPolicyError(`Blocked internal/private IP "${hostname}" by SSRF policy`, 403);
    }
    pinned = { address: hostname.split('%')[0], family: literalFamily };
  } else {
    let records;
    try {
      records = await dns.promises.lookup(hostname, { all: true, verbatim: true });
    } catch (err) {
      console.warn(`[ssrf] DNS lookup failed for "${hostname}":`, err && err.message ? err.message : err);
      const lookupErr = new Error('DNS resolution failed for target host');
      lookupErr.statusCode = 502;
      throw lookupErr;
    }
    if (!records || records.length === 0) {
      const emptyErr = new Error(`No DNS records resolved for "${hostname}"`);
      emptyErr.statusCode = 502;
      throw emptyErr;
    }
    for (const rec of records) {
      if (isBlockedIp(rec.address)) {
        throw new SsrfPolicyError(
          `Blocked target "${hostname}" because resolved IP "${rec.address}" is internal/private`,
          403
        );
      }
    }
    pinned = { address: records[0].address, family: records[0].family };
  }

  return { parsed, pinned };
}

/**
 * Performs an SSRF-hardened HTTP(S) request using pinned DNS resolution and no redirects.
 * @param {object} options
 * @param {string} options.targetUrl
 * @param {string} [options.method='GET']
 * @param {Record<string, string>} [options.headers={}]
 * @param {unknown} [options.body=null]
 * @param {number} [options.timeoutMs=8000]
 * @returns {Promise<{ status: number, statusText: string, ok: boolean, text: string, pinnedIp: string }>}
 */
async function safePinnedHttpRequest({ targetUrl, method = 'GET', headers = {}, body = null, timeoutMs = 8000 }) {
  const { parsed, pinned } = await resolveAndPinUrl(targetUrl);
  const safeTimeout = Math.min(Math.max(Number(timeoutMs) || 8000, 500), 30000);
  const upperMethod = String(method || 'GET').toUpperCase();

  const sanitizedHeaders = {};
  if (headers && typeof headers === 'object') {
    for (const [k, v] of Object.entries(headers)) {
      const lk = String(k).toLowerCase();
      if (lk === 'host' || lk === 'content-length' || lk === 'connection' || lk === 'transfer-encoding') {
        continue;
      }
      if (v !== undefined && v !== null) {
        sanitizedHeaders[k] = String(v);
      }
    }
  }
  if (!sanitizedHeaders['User-Agent'] && !sanitizedHeaders['user-agent']) {
    sanitizedHeaders['User-Agent'] = 'CollabCanvas-Engine/2.0';
  }

  let bodyBuffer = null;
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(upperMethod) && body !== null && body !== undefined) {
    const rawStr = typeof body === 'string' ? body : JSON.stringify(body);
    bodyBuffer = Buffer.from(rawStr, 'utf8');
    if (!sanitizedHeaders['Content-Type'] && !sanitizedHeaders['content-type']) {
      sanitizedHeaders['Content-Type'] = 'application/json';
    }
    sanitizedHeaders['Content-Length'] = String(bodyBuffer.length);
  }

  const transport = parsed.protocol === 'https:' ? https : http;
  const pinnedLookup = (_hostname, optsOrCb, maybeCb) => {
    const cb = typeof optsOrCb === 'function' ? optsOrCb : maybeCb;
    const opts = typeof optsOrCb === 'function' ? {} : (optsOrCb || {});
    if (opts && opts.all) {
      return cb(null, [{ address: pinned.address, family: pinned.family }]);
    }
    return cb(null, pinned.address, pinned.family);
  };

  return new Promise((resolve, reject) => {
    let settled = false;
    const finishErr = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    const req = transport.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname.replace(/^\[|\]$/g, ''),
        port: parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80,
        path: `${parsed.pathname}${parsed.search}`,
        method: upperMethod,
        headers: sanitizedHeaders,
        lookup: pinnedLookup,
        autoSelectFamily: false,
        agent: false,
        timeout: safeTimeout
      },
      (upstreamRes) => {
        const status = upstreamRes.statusCode || 0;
        if (status >= 300 && status < 400) {
          upstreamRes.resume();
          req.destroy();
          return finishErr(
            new SsrfPolicyError(`Blocked HTTP ${status} redirect by SSRF policy`, 403)
          );
        }

        const chunks = [];
        let totalBytes = 0;
        upstreamRes.on('data', (chunk) => {
          totalBytes += chunk.length;
          if (totalBytes > MAX_UPSTREAM_RESPONSE_BYTES) {
            upstreamRes.destroy();
            const sizeErr = new Error('Upstream response exceeded 5 MB limit');
            sizeErr.statusCode = 502;
            return finishErr(sizeErr);
          }
          chunks.push(chunk);
        });
        upstreamRes.on('end', () => {
          if (settled) return;
          settled = true;
          resolve({
            status,
            statusText: upstreamRes.statusMessage || '',
            ok: status >= 200 && status < 300,
            text: Buffer.concat(chunks).toString('utf8'),
            pinnedIp: pinned.address
          });
        });
        upstreamRes.on('error', (err) => finishErr(err));
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('Request timed out'));
    });

    req.on('error', (err) => {
      if (err && err.message === 'Request timed out') {
        err.name = 'AbortError';
      }
      finishErr(err);
    });

    if (bodyBuffer) {
      req.write(bodyBuffer);
    }
    req.end();
  });
}

module.exports = {
  MAX_UPSTREAM_RESPONSE_BYTES,
  SsrfPolicyError,
  isBlockedIp,
  isBlockedHostname,
  resolveAndPinUrl,
  safePinnedHttpRequest
};
