function normalizeIp(rawIp) {
  let clean = String(rawIp || '').trim();
  if (!clean) return 'unknown';
  const zoneIdx = clean.indexOf('%');
  if (zoneIdx !== -1) clean = clean.slice(0, zoneIdx);
  if (clean.startsWith('::ffff:')) {
    clean = clean.slice('::ffff:'.length);
  }
  return clean || 'unknown';
}

function parseBooleanFlag(val) {
  const s = String(val || '').trim().toLowerCase();
  return s === 'true' || s === '1' || s === 'yes';
}

function parsePositiveInt(val, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.floor(n);
}

/**
 * Loads rate-limiting thresholds and proxy trust settings from environment variables.
 * @param {NodeJS.ProcessEnv} [env=process.env]
 */
function loadRateLimitConfig(env = process.env) {
  const trustProxy = parseBooleanFlag(env.TRUST_PROXY);
  const trustedProxies = new Set(
    String(env.TRUSTED_PROXY_IPS || '')
      .split(',')
      .map((s) => normalizeIp(s))
      .filter((s) => s && s !== 'unknown')
  );

  return {
    trustProxy,
    trustedProxies,
    windowMs: parsePositiveInt(env.RATE_LIMIT_WINDOW_MS, 60 * 1000),
    limits: {
      authAdmin: parsePositiveInt(env.RATE_LIMIT_AUTH_ADMIN_MAX, 10),
      authSession: parsePositiveInt(env.RATE_LIMIT_AUTH_SESSION_MAX, 30),
      authExchange: parsePositiveInt(env.RATE_LIMIT_AUTH_EXCHANGE_MAX, 20),
      roomsMutate: parsePositiveInt(env.RATE_LIMIT_ROOMS_MUTATE_MAX, 30),
      upload: parsePositiveInt(env.RATE_LIMIT_UPLOAD_MAX, 20),
      ai: parsePositiveInt(env.RATE_LIMIT_AI_MAX, 20),
      integrations: parsePositiveInt(env.RATE_LIMIT_INTEGRATIONS_MAX, 20),
      wsUpgrade: parsePositiveInt(env.RATE_LIMIT_WS_MAX, 60)
    }
  };
}

/**
 * Resolves the client IP address, ignoring `X-Forwarded-For` unless `TRUST_PROXY=true`.
 * @param {import('http').IncomingMessage} req
 * @param {ReturnType<typeof loadRateLimitConfig>} config
 * @returns {string}
 */
function getClientIp(req, config) {
  const remoteIp = normalizeIp(req && req.socket ? req.socket.remoteAddress : '');
  if (!config || !config.trustProxy) {
    return remoteIp;
  }
  if (config.trustedProxies && config.trustedProxies.size > 0 && !config.trustedProxies.has(remoteIp)) {
    return remoteIp;
  }
  const xff = req && req.headers ? req.headers['x-forwarded-for'] : undefined;
  if (typeof xff === 'string' && xff.trim()) {
    const parts = xff
      .split(',')
      .map((p) => normalizeIp(p))
      .filter((p) => p && p !== 'unknown');
    if (parts.length > 0) {
      if (config.trustedProxies && config.trustedProxies.size > 0) {
        // Walk from right to left and pick the first IP that is not a configured trusted proxy
        for (let i = parts.length - 1; i >= 0; i--) {
          if (!config.trustedProxies.has(parts[i])) {
            return parts[i];
          }
        }
      }
      return parts[0];
    }
  }
  return remoteIp;
}

/**
 * Creates a bounded, periodically pruned in-memory sliding-window rate limiter.
 * @param {{ windowMs?: number, maxEntries?: number }} [options]
 */
function createRateLimiter({ windowMs = 60000, maxEntries = 10000 } = {}) {
  const buckets = new Map();

  function sweepExpired(now = Date.now()) {
    for (const [key, entry] of buckets.entries()) {
      if (!entry || now >= entry.resetAt) {
        buckets.delete(key);
      }
    }
  }

  const sweepIntervalMs = Math.min(Math.max(windowMs, 10000), 60000);
  const timer = setInterval(() => sweepExpired(Date.now()), sweepIntervalMs);
  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  function consume(bucketName, clientIp, maxRequests, overrideWindowMs) {
    const now = Date.now();
    const effectiveWindowMs = parsePositiveInt(overrideWindowMs, windowMs);
    const effectiveMax = parsePositiveInt(maxRequests, 1);
    const key = `${bucketName}:${clientIp || 'unknown'}`;

    let entry = buckets.get(key);
    if (!entry || now >= entry.resetAt) {
      if (!entry && buckets.size >= maxEntries) {
        sweepExpired(now);
        while (buckets.size >= maxEntries) {
          const oldestKey = buckets.keys().next().value;
          if (oldestKey === undefined) break;
          buckets.delete(oldestKey);
        }
      }
      entry = { count: 0, resetAt: now + effectiveWindowMs };
    }

    entry.count += 1;
    // Refresh insertion order so active keys stay hot when evicting
    buckets.delete(key);
    buckets.set(key, entry);

    const retryAfterSeconds = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
    const remaining = Math.max(0, effectiveMax - entry.count);
    const allowed = entry.count <= effectiveMax;

    return {
      allowed,
      limit: effectiveMax,
      remaining,
      retryAfterSeconds
    };
  }

  function dispose() {
    clearInterval(timer);
    buckets.clear();
  }

  return {
    consume,
    sweepExpired,
    size: () => buckets.size,
    dispose
  };
}

module.exports = {
  normalizeIp,
  loadRateLimitConfig,
  getClientIp,
  createRateLimiter
};
