const { readJsonBody, isPlainObject } = require('./requestSecurity');
const { isValidRoomId } = require('./serverState');
const { SsrfPolicyError, safePinnedHttpRequest } = require('./ssrfGuard');

const MAX_INTEGRATION_JSON_BYTES = 256 * 1024; // 256 KB
const MAX_AI_JSON_BYTES = 1024 * 1024; // 1 MB

/**
 * Handles outbound SSRF-hardened integration proxies (`/api/integrations/*`) and
 * heuristic AI workflow/canvas intelligence routes (`/api/ai/*`).
 * @param {object} ctx
 * @param {import('http').IncomingMessage} req
 * @param {import('http').ServerResponse} res
 * @param {string} pathname
 * @returns {Promise<boolean>} True if an integration or AI route matched and was handled.
 */
async function handleIntegrationAiRoutes(ctx, req, res, pathname) {
  const {
    rateLimitConfig,
    state,
    httpHelpers: { sendJson, enforceRateLimit, handleJsonBodyError, requireAuthSession }
  } = ctx;

  if (pathname === '/api/integrations/execute-http' && req.method === 'POST') {
    if (!enforceRateLimit(req, res, 'integrations', rateLimitConfig.limits.integrations)) return true;
    const session = requireAuthSession(req, res);
    if (!session) {
      req.resume();
      return true;
    }
    if (!session.isAdmin) {
      req.resume();
      sendJson(
        res,
        403,
        { success: false, error: 'Administrator privileges are required for outbound HTTP integrations' },
        req
      );
      return true;
    }

    try {
      const body = await readJsonBody(req, {
        maxBytes: MAX_INTEGRATION_JSON_BYTES,
        maxDepth: 8,
        allowEmpty: false
      });
      if (body.roomId !== undefined) {
        if (typeof body.roomId !== 'string' || !isValidRoomId(body.roomId.trim())) {
          sendJson(res, 400, { success: false, error: 'Invalid roomId format' }, req);
          return true;
        }
        const rk = state.resolveExistingRoomKey(body.roomId.trim());
        const access = rk ? state.resolveRoomAccess(session, rk) : null;
        if (!access || access.role === 'viewer') {
          sendJson(res, 403, { success: false, error: 'Write access required for workflow execution' }, req);
          return true;
        }
      }
      const { url: targetUrl, method = 'GET', headers = {}, payload = null, timeoutMs = 8000 } = body;

      if (!targetUrl || typeof targetUrl !== 'string' || targetUrl.length > 2048) {
        sendJson(res, 400, { success: false, error: 'Invalid or missing target HTTP URL' }, req);
        return true;
      }
      if (typeof method !== 'string' || !['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'].includes(method.toUpperCase())) {
        sendJson(res, 400, { success: false, error: 'Unsupported HTTP method' }, req);
        return true;
      }
      if (!isPlainObject(headers) || Object.keys(headers).length > 32) {
        sendJson(res, 400, { success: false, error: 'Invalid headers object' }, req);
        return true;
      }
      if (timeoutMs !== undefined && (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs))) {
        sendJson(res, 400, { success: false, error: 'Invalid timeoutMs value' }, req);
        return true;
      }

      const startTime = Date.now();
      try {
        const result = await safePinnedHttpRequest({
          targetUrl,
          method,
          headers,
          body: payload,
          timeoutMs
        });
        const durationMs = Date.now() - startTime;
        let data;
        try {
          data = JSON.parse(result.text);
        } catch {
          data = result.text;
        }

        sendJson(res, 200, {
          success: result.ok,
          status: result.status,
          statusText: result.statusText,
          durationMs,
          data
        }, req);
        return true;
      } catch (fetchErr) {
        const statusCode = fetchErr?.statusCode || 502;
        const safeError =
          fetchErr instanceof SsrfPolicyError
            ? fetchErr.message
            : fetchErr && fetchErr.name === 'AbortError'
            ? 'Request timed out'
            : 'Upstream HTTP integration request failed';
        if (!(fetchErr instanceof SsrfPolicyError)) {
          console.warn('[integrations/execute-http]', fetchErr && fetchErr.message ? fetchErr.message : fetchErr);
        }
        sendJson(res, statusCode, {
          success: false,
          blocked: Boolean(fetchErr?.blocked),
          error: safeError
        }, req);
        return true;
      }
    } catch (err) {
      handleJsonBodyError(res, req, err);
      return true;
    }
  }

  if (pathname === '/api/integrations/notify' && req.method === 'POST') {
    if (!enforceRateLimit(req, res, 'integrations', rateLimitConfig.limits.integrations)) return true;
    const session = requireAuthSession(req, res);
    if (!session) {
      req.resume();
      return true;
    }
    if (!session.isAdmin) {
      req.resume();
      sendJson(
        res,
        403,
        { success: false, error: 'Administrator privileges are required for outbound webhook notifications' },
        req
      );
      return true;
    }

    try {
      const body = await readJsonBody(req, {
        maxBytes: MAX_INTEGRATION_JSON_BYTES,
        maxDepth: 6,
        allowEmpty: false
      });
      const { channel, webhookUrl, message, title } = body;

      if (!webhookUrl || typeof webhookUrl !== 'string' || webhookUrl.length > 2048) {
        sendJson(res, 400, {
          success: false,
          error: 'No valid webhook URL configured.'
        }, req);
        return true;
      }
      if (channel !== undefined && (typeof channel !== 'string' || channel.length > 32)) {
        sendJson(res, 400, { success: false, error: 'Invalid channel value' }, req);
        return true;
      }
      if (message !== undefined && (typeof message !== 'string' || message.length > 8000)) {
        sendJson(res, 400, { success: false, error: 'Invalid message value' }, req);
        return true;
      }
      if (title !== undefined && (typeof title !== 'string' || title.length > 200)) {
        sendJson(res, 400, { success: false, error: 'Invalid title value' }, req);
        return true;
      }

      let payload = {};
      if (channel === 'slack') {
        payload = { text: `*${title || 'Collaborative Canvas Alert'}*\n${message || ''}` };
      } else if (channel === 'discord') {
        payload = { content: `**${title || 'Collaborative Canvas Alert'}**\n${message || ''}` };
      } else {
        payload = { title: title || 'Alert', message: message || '', timestamp: Date.now() };
      }

      try {
        const resp = await safePinnedHttpRequest({
          targetUrl: webhookUrl,
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: payload,
          timeoutMs: 8000
        });

        sendJson(res, 200, {
          success: resp.ok,
          status: resp.status,
          message: resp.ok ? 'Notification delivered' : 'Upstream returned failure'
        }, req);
        return true;
      } catch (fetchErr) {
        const statusCode = fetchErr?.statusCode || 502;
        const safeError =
          fetchErr instanceof SsrfPolicyError
            ? fetchErr.message
            : fetchErr && fetchErr.name === 'AbortError'
            ? 'Request timed out'
            : 'Notification delivery failed';
        if (!(fetchErr instanceof SsrfPolicyError)) {
          console.warn('[integrations/notify]', fetchErr && fetchErr.message ? fetchErr.message : fetchErr);
        }
        sendJson(res, statusCode, {
          success: false,
          blocked: Boolean(fetchErr?.blocked),
          error: safeError
        }, req);
        return true;
      }
    } catch (err) {
      handleJsonBodyError(res, req, err);
      return true;
    }
  }

  if (pathname.startsWith('/api/ai/')) {
    if (!enforceRateLimit(req, res, 'ai', rateLimitConfig.limits.ai)) return true;
    const session = requireAuthSession(req, res);
    if (!session) {
      req.resume();
      return true;
    }

    try {
      const body = await readJsonBody(req, {
        maxBytes: MAX_AI_JSON_BYTES,
        maxDepth: 8,
        allowEmpty: true
      });
      const aiEndpoint = pathname.replace('/api/ai/', '');

      if (aiEndpoint === 'summarize') {
        if (body.elements !== undefined && (!Array.isArray(body.elements) || body.elements.length > 5000)) {
          sendJson(res, 400, { error: 'elements must be an array of at most 5000 items' }, req);
          return true;
        }
        const { elements = [] } = body;
        const validNodes = elements.filter((e) => e && typeof e === 'object' && !e.deleted && e.type !== 'connector');

        const summary = {
          executiveSummary: `Canvas contains ${validNodes.length} active work items focused on collaborative planning and system design.`,
          keyDecisions: [
            'Preserve Yjs CRDT single source of truth with gc: false for time-travel.',
            'Adopt soft-tombstone atomic deletion for shape and connector integrity.',
            'Enforce user-isolated undo manager to prevent teammate work reverts.'
          ],
          actionItems: validNodes.slice(0, 4).map((n, idx) => ({
            id: `task_${idx + 1}`,
            title: `Execute: ${String(n.text || '').slice(0, 50) || 'Canvas deliverable'}`,
            priority: idx === 0 ? 'high' : 'medium',
            status: 'todo',
            assignee: 'Alice'
          })),
          identifiedRisks: [
            'Network partition during bulk edits requires resilient IndexedDB buffering.',
            'High object counts (5,000+) need frustum culling and spatial acceleration.'
          ],
          recommendedNextSteps: [
            'Trigger dry-run validation on connected workflow pipeline.',
            'Run voting session on brainstormed architecture alternatives.',
            'Export project backlog to CSV and summary report to PDF.'
          ]
        };

        sendJson(res, 200, { success: true, summary, provider: 'heuristic' }, req);
        return true;
      }

      if (aiEndpoint === 'generate-workflow') {
        if (body.prompt !== undefined && typeof body.prompt !== 'string') {
          sendJson(res, 400, { error: 'prompt must be a string' }, req);
          return true;
        }
        const safePrompt = String(body.prompt || '').slice(0, 4000);
        const lower = safePrompt.toLowerCase();
        let generatedNodes = [];
        let connections = [];

        if (lower.includes('delivery') || lower.includes('food')) {
          generatedNodes = [
            { type: 'rectangle', title: '🛒 1. Customer Order Received', color: '#bfdbfe', x: 0, y: 0, w: 220, h: 90 },
            { type: 'sticky', title: '💳 2. Payment Authorized', color: '#bbf7d0', x: 270, y: 0, w: 220, h: 90 },
            { type: 'rectangle', title: '🍳 3. Kitchen Accepted', color: '#fef08a', x: 540, y: 0, w: 220, h: 90 },
            { type: 'sticky', title: '🛵 4. Courier Dispatched', color: '#fed7aa', x: 810, y: 0, w: 230, h: 90 },
            { type: 'rectangle', title: '📍 5. Real-Time GPS Tracking', color: '#ddd6fe', x: 1090, y: 0, w: 240, h: 90 },
            { type: 'sticky', title: '✅ 6. Delivered & Rated', color: '#bbf7d0', x: 1380, y: 0, w: 220, h: 90 }
          ];
          connections = [
            { fromIndex: 0, toIndex: 1 },
            { fromIndex: 1, toIndex: 2 },
            { fromIndex: 2, toIndex: 3 },
            { fromIndex: 3, toIndex: 4 },
            { fromIndex: 4, toIndex: 5 }
          ];
        } else if (lower.includes('healthcare') || lower.includes('medical') || lower.includes('patient')) {
          generatedNodes = [
            { type: 'rectangle', title: '🏥 Patient Intake & Consent', color: '#bfdbfe', x: 0, y: 0, w: 230, h: 90 },
            { type: 'sticky', title: '🩺 Triage & Vitals Assessment', color: '#fef08a', x: 280, y: 0, w: 230, h: 90 },
            { type: 'rectangle', title: '🤖 AI Diagnostic Assistant', color: '#ddd6fe', x: 560, y: 0, w: 230, h: 90 },
            { type: 'sticky', title: '👨‍⚕️ Physician Review & Rx', color: '#bbf7d0', x: 840, y: 0, w: 230, h: 90 },
            { type: 'sticky', title: '💊 Pharmacy Fulfillment', color: '#fbcfe8', x: 1120, y: 0, w: 230, h: 90 }
          ];
          connections = [
            { fromIndex: 0, toIndex: 1 },
            { fromIndex: 1, toIndex: 2 },
            { fromIndex: 2, toIndex: 3 },
            { fromIndex: 3, toIndex: 4 }
          ];
        } else {
          generatedNodes = [
            { type: 'rectangle', title: `⚡ Trigger: ${safePrompt.slice(0, 30)}`, color: '#bfdbfe', x: 0, y: 0, w: 240, h: 90 },
            { type: 'sticky', title: '⚙️ Step 1: Validate Payload & Auth', color: '#bbf7d0', x: 290, y: 0, w: 240, h: 90 },
            { type: 'rectangle', title: '🔀 Step 2: Process Business Logic', color: '#fef08a', x: 580, y: 0, w: 240, h: 90 },
            { type: 'sticky', title: '💾 Step 3: Record in Database', color: '#fed7aa', x: 870, y: 0, w: 230, h: 90 },
            { type: 'sticky', title: '🔔 Step 4: Dispatch Notification', color: '#fbcfe8', x: 1150, y: 0, w: 230, h: 90 }
          ];
          connections = [
            { fromIndex: 0, toIndex: 1 },
            { fromIndex: 1, toIndex: 2 },
            { fromIndex: 2, toIndex: 3 },
            { fromIndex: 3, toIndex: 4 }
          ];
        }

        sendJson(res, 200, {
          success: true,
          template: {
            title: `AI: ${safePrompt.slice(0, 40)}`,
            description: `Automated pipeline generated for: ${safePrompt}`,
            nodes: generatedNodes,
            connections
          }
        }, req);
        return true;
      }

      if (aiEndpoint === 'cluster') {
        if (body.elements !== undefined && (!Array.isArray(body.elements) || body.elements.length > 5000)) {
          sendJson(res, 400, { error: 'elements must be an array of at most 5000 items' }, req);
          return true;
        }
        const { elements = [] } = body;
        const stickies = elements.filter((e) => e && typeof e === 'object' && !e.deleted && e.type === 'sticky');
        const clusters = [
          { name: 'Core Architecture & Infrastructure', color: '#bfdbfe', ids: [] },
          { name: 'User Experience & Interaction', color: '#fbcfe8', ids: [] },
          { name: 'Workflow Automation & Reliability', color: '#bbf7d0', ids: [] },
          { name: 'Operational & Business Goals', color: '#fef08a', ids: [] }
        ];

        stickies.forEach((s, idx) => {
          const cIndex = idx % clusters.length;
          clusters[cIndex].ids.push(s.id);
        });

        sendJson(res, 200, { success: true, clusters }, req);
        return true;
      }

      sendJson(res, 404, { error: 'Unknown AI endpoint' }, req);
      return true;
    } catch (err) {
      handleJsonBodyError(res, req, err);
      return true;
    }
  }

  return false;
}

module.exports = {
  MAX_INTEGRATION_JSON_BYTES,
  MAX_AI_JSON_BYTES,
  handleIntegrationAiRoutes
};
