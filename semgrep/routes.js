// Fixtures for semgrep/routes.yml — `npm run semgrep` runs these with `semgrep --test`.
// A `ruleid:` line must be reported and an `ok:` line must not. Never served. The shape
// is lib/server.js's `handler` and lib/termsocket.js's `onUpgrade`, cut down.

export function makeHandler(hasToken, sessionOf, json, serveStatic) {
  const handler = async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;

    // Not /api/, so not this rule's: sign-in has to be reachable without a credential.
    // ok: api-route-before-auth-gate
    if (p === '/auth' || p.startsWith('/auth/')) return json(res, 200, {});

    // ok: api-route-before-auth-gate
    if (!p.startsWith('/api/')) return serveStatic(req, res, url, p);

    // ruleid: api-route-before-auth-gate
    if (p === '/api/health') return json(res, 200, { ok: true });

    // ruleid: api-route-before-auth-gate
    if (p.startsWith('/api/beads/') && req.method === 'GET') {
      return json(res, 200, []);
    }

    if (!hasToken(req, url) && !sessionOf(req)) {
      return json(res, 401, { error: 'bad or missing token' });
    }

    try {
      // ok: api-route-before-auth-gate
      if (p === '/api/views' && req.method === 'GET') return json(res, 200, []);

      // ok: api-route-before-auth-gate
      if (p.startsWith('/api/views/') && p.endsWith('/data')) {
        return json(res, 200, {});
      }
    } catch (err) {
      return json(res, 500, { error: err.message });
    }
    return json(res, 404, {});
  };
  return handler;
}

export function onUpgrade(cfg, wss, req, socket, head, timingSafeEqual, deny) {
  const supplied = req.headers['sec-websocket-protocol'];
  if (!timingSafeEqual(supplied, cfg.token)) {
    return deny(socket, 401, 'Unauthorized');
  }
  // ok: websocket-upgrade-without-token
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
}

export function onUpgradeOpen(wss, req, socket, head) {
  // ruleid: websocket-upgrade-without-token
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
}
