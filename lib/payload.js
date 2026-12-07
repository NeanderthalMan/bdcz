/**
 * Which `/api/*` routes a page fetches, and an eyeball payload for them built by the
 * server's own functions — the work under `bin/b7e-payload`.
 *
 *     import { pageRoutes, buildPayload } from './payload.js';
 *     const found = pageRoutes(root, '/settings?p=space');
 *     const { routes, payload } = await buildPayload(root, found, { space: 'Personal' });
 *
 * bc-ip8t0.80. `b7e-eyeball --payload` serves any top-level `"/api/…"` key, but nothing
 * said which keys a page needs or what shape they answer, so four UI sessions in a row
 * (bc-ip8t0.26, .56, .9, .8) each worked it out by hand, four different ways: grepping
 * `public/*.js` for fetch calls, hand-writing JSON and re-reading the renderer when the
 * section did not draw, writing an HTML fixture instead, mounting one module. The worst
 * of it was the settings card: it is on `/settings?p=space`, not `/config`, and it needs
 * *both* `/api/space` (from `spaceDetail`) and `/api/spaces` with a `filter` naming that
 * space, or it draws "Pick a space in the bar above".
 *
 * ## Which scripts a page runs
 *
 * Read from source, never from a browser, the way lib/pagealias.js reads `serveStatic`:
 *
 * - the path goes through the app's own alias table and view hops (lib/pagealias.js), so
 *   `/skills` is `skills.html` and `/settings` is the shell landing on its `config` view;
 * - every local `<script src>` in that document, plus its inline scripts;
 * - for a view of the shell, the scripts public/panelazy.js injects for that view (its
 *   `PANES` table), because those are not in index.html at all — `config.js` is one;
 * - every `import … from '…'` and `import('…')` those reach, transitively.
 *
 * ## Which routes they fetch
 *
 * Every string, template or quoted literal that starts `/api/`, with the comments stripped
 * first (the headers here name routes in backticks constantly). That over-reaches on
 * purpose: a route a script *could* fetch costs one `{}` in the payload, and a route it
 * missed is the "matched nothing" this exists to end. A literal whose path stops at a `${`
 * right after a `/` (`/api/bead/${id}`) is a family, not a route — it is listed as
 * `unknown`, because no single key can answer it.
 *
 * ## What each one is answered with
 *
 * - `built` — a builder below produced it, calling the `--dir` tree's own lib/ functions
 *   (`spaceDetail`, `summarise`, `skillsView`) against the daemon's config, the same calls
 *   the handler in lib/server.js makes. Importing from the tree under test rather than from
 *   this file's own checkout is the point: a session changing lib/spaces.js eyeballs its
 *   own shape.
 * - `live` — copied from the running daemon (`--live <workspace>`), with its token.
 * - `empty-{}` — a GET route the server has and nothing here builds; answered `{}`, which
 *   is what b7e-eyeball does for every unnamed route anyway. Listed so you know.
 * - `unknown` — a family (above), or a path lib/server.js's route table does not have.
 *
 * Write-only routes (no GET in the route table) are listed and left out of the payload:
 * eyeball answers every non-GET with `{ ok: true }` already.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { pageAliases, viewHops, hopLocation, aliasPage } from './pagealias.js';

/* ------------------------------------------------------------ the scripts */

/**
 * `{ urlPath, search, view, file }` for a page argument — `/skills`, `/settings?p=space`,
 * `/#config`, `skills.html`. `file` is relative to `public/`; `view` is the shell view it
 * lands on, or null.
 */
export function resolvePage(page, serverSrc = '') {
  const raw = String(page || '/').trim();
  const u = new URL(raw.startsWith('/') ? raw : `/${raw}`, 'http://x');
  let view = null;
  let file;
  const loc = hopLocation(u.pathname, u.search.slice(1), viewHops(serverSrc));
  if (loc) {
    view = loc.split('#')[1].split('?')[0];
    file = 'index.html';
  } else {
    file = aliasPage(u.pathname, pageAliases(serverSrc)).replace(/^\/+/, '');
    if (!path.extname(file)) file = `${file}.html`;
  }
  if (!view && file === 'index.html' && u.hash) view = u.hash.slice(1).split('?')[0] || null;
  return { urlPath: u.pathname, search: u.search, view, file };
}

/** The scripts public/panelazy.js injects for each view: `{ config: ['/config.js'], … }`. */
export function lazyPanes(src) {
  const out = {};
  for (const m of String(src || '').matchAll(/\['([a-z]+)',\s*\[([^\]]*)\]\]/g)) {
    out[m[1]] = [...m[2].matchAll(/'([^']+\.m?js)'/g)].map((s) => s[1]);
  }
  return out;
}

/**
 * Source with its comments blanked to spaces — line numbers and columns survive, so a
 * route can still be cited as `file:line`. Strings and templates are walked so that a
 * `//` inside `'http://…'` is not a comment. Regex literals are not recognised; one with
 * `//` or `/*` in it would be misread, and none in public/ has either.
 */
export function stripComments(src) {
  const s = String(src);
  let out = '';
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    const n = s[i + 1];
    if (c === '/' && n === '/') {
      while (i < s.length && s[i] !== '\n') (out += ' '), i++;
    } else if (c === '/' && n === '*') {
      const end = s.indexOf('*/', i + 2);
      const stop = end < 0 ? s.length : end + 2;
      for (; i < stop; i++) out += s[i] === '\n' ? '\n' : ' ';
    } else if (c === "'" || c === '"' || c === '`') {
      out += c;
      i++;
      while (i < s.length && s[i] !== c) {
        if (s[i] === '\\') (out += s[i]), i++;
        if (i < s.length) (out += s[i]), i++;
      }
      if (i < s.length) (out += s[i]), i++;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/**
 * `{ page, file, view, scripts, missing }` — every source the page runs, as paths under
 * `public/` (`index.html` itself stands for its inline scripts). `missing` is a script
 * named and not on disk: the 404 bc-ip8t0.8 met with a wrong `--mount` path.
 */
export function pageScripts(root, page) {
  const pub = path.join(root, 'public');
  const read = (rel) => {
    try {
      return fs.readFileSync(path.join(root, rel), 'utf8');
    } catch {
      return null;
    }
  };
  const serverSrc = read('lib/server.js') || '';
  const where = resolvePage(page, serverSrc);
  const html = read(path.join('public', where.file));
  if (html === null) return { ...where, page, html: false, scripts: [], missing: [] };

  const queue = [];
  for (const m of html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/gi)) queue.push(m[1]);
  if (where.view) queue.push(...(lazyPanes(read('public/panelazy.js'))[where.view] || []));
  for (const m of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
    for (const i of imports(m[1])) queue.push(i);
  }

  const seen = new Set();
  const scripts = [];
  const missing = [];
  while (queue.length) {
    const ref = queue.shift();
    if (/^[a-z]+:|^\/\//i.test(ref)) continue;
    const rel = ref.replace(/^\/+/, '').split(/[?#]/)[0];
    if (seen.has(rel)) continue;
    seen.add(rel);
    const file = path.join(pub, rel);
    if (!file.startsWith(pub + path.sep) || !fs.existsSync(file)) {
      missing.push(rel);
      continue;
    }
    scripts.push(rel);
    const dir = path.posix.dirname(`/${rel}`);
    for (const i of imports(fs.readFileSync(file, 'utf8'))) {
      queue.push(i.startsWith('/') ? i : path.posix.join(dir, i));
    }
  }
  return { ...where, page, html: true, scripts: [where.file, ...scripts], missing };
}

/** The module specifiers a script imports, static and dynamic, local ones only. */
function imports(src) {
  const s = stripComments(src);
  const out = [];
  for (const m of s.matchAll(/\b(?:import|export)\s[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]/g)) out.push(m[1]);
  for (const m of s.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) out.push(m[1]);
  for (const m of s.matchAll(/^\s*import\s*['"]([^'"]+)['"]/gm)) out.push(m[1]);
  return out.filter((i) => i.startsWith('/') || i.startsWith('.'));
}

/* ------------------------------------------------------------- the routes */

/**
 * `[{ route, family, from: ['public/x.js:12', …] }]` — every `/api/` literal in these
 * sources, sorted by route. `family` is the `/api/bead/${id}` case, which no one key
 * can answer.
 */
export function fetchedRoutes(root, scripts) {
  const byRoute = new Map();
  for (const rel of scripts) {
    let text;
    try {
      text = fs.readFileSync(path.join(root, 'public', rel), 'utf8');
    } catch {
      continue;
    }
    // An HTML document's own markup can carry `/api/` in an href; only its scripts count.
    if (rel.endsWith('.html')) text = [...text.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]).join('\n');
    const lines = stripComments(text).split('\n');
    lines.forEach((line, n) => {
      for (const m of line.matchAll(/['"`](\/api\/[A-Za-z0-9_\-/.]*)(\$\{)?/g)) {
        let route = m[1];
        const family = Boolean(m[2]) && route.endsWith('/');
        if (!family) route = route.replace(/\/+$/, '') || route;
        const key = family ? `${route}*` : route;
        if (!byRoute.has(key)) byRoute.set(key, { route: key, family, from: [] });
        const cite = `public/${rel}:${n + 1}`;
        const row = byRoute.get(key);
        if (!row.from.includes(cite)) row.from.push(cite);
      }
    });
  }
  return [...byRoute.values()].sort((a, b) => a.route.localeCompare(b.route));
}

/**
 * `Map(path → Set(method))` from lib/server.js's source — the same two `if` shapes
 * `routeTable` there reads off the handler, read off the file so nothing is started.
 */
export function serverRoutes(serverSrc) {
  const out = new Map();
  const add = (p, m) => (out.get(p) || out.set(p, new Set()).get(p)).add(m);
  for (const m of String(serverSrc).matchAll(/p === '([^']+)'\s*&&\s*req\.method === '([A-Z]+)'/g)) add(m[1], m[2]);
  for (const m of String(serverSrc).matchAll(/req\.method === '([A-Z]+)'\s*&&\s*p === '([^']+)'/g)) add(m[2], m[1]);
  return out;
}

/** Both halves at once: `{ ...pageScripts, routes }`. */
export function pageRoutes(root, page) {
  const found = pageScripts(root, page);
  return { ...found, routes: fetchedRoutes(root, found.scripts) };
}

/* ----------------------------------------------------------- the builders */

/**
 * The routes something here can build, each from the same lib/ calls its handler in
 * lib/server.js makes. `ctx` is `{ cfg, state, space, bd, lib }` — `lib(name)` imports
 * that module from the `--dir` tree.
 *
 * Add a route here when a page needs a real shape to draw at all; a route whose `{}`
 * draws an honest empty state does not need one.
 */
export const BUILDERS = {
  /** The picker's payload — the `filter` is what tells the settings card which space. */
  async '/api/spaces'(ctx) {
    const { summarise, reconcileFilter } = await ctx.lib('spaces.js');
    const { activeAccount, accountSpaces, accountWorkspaces } = await ctx.lib('accounts.js');
    const account = activeAccount(ctx.cfg, ctx.state);
    const spaces = accountSpaces(account, summarise(ctx.cfg, []));
    const workspaces = accountWorkspaces(account, (ctx.cfg.workspaces || []).map((w) => w.name));
    const filter = reconcileFilter(spaces, workspaces, { space: ctx.space || 'all', workspace: 'all' });
    return { spaces, workspaces, filter };
  },

  /** One space's settings, `observing` spread on the way the handler does. */
  async '/api/space'(ctx) {
    if (!ctx.space) throw new Error('no space configured, so no /api/space to build');
    const { spaceDetail } = await ctx.lib('spaces.js');
    const found = spaceDetail(ctx.cfg, ctx.space);
    if (!found) throw new Error(`no space called ${ctx.space}`);
    return { ...found, observing: false };
  },

  /** The skills page, for the chosen space's workspaces — one `bd list` per workspace. */
  async '/api/skills'(ctx) {
    const { skillsView } = await ctx.lib('skills.js');
    const configured = (ctx.cfg.spaces || []).find((s) => s.name === ctx.space);
    const names = configured ? configured.workspaces || [] : (ctx.cfg.workspaces || []).map((w) => w.name);
    const picked = (ctx.cfg.workspaces || []).filter((w) => names.includes(w.name));
    const body = await skillsView(await ctx.bd(), ctx.cfg, picked);
    return { workspace: '', space: ctx.space || 'all', ...body, errors: body.errors || [] };
  },
};

/** The query a live fetch carries for a route that needs one. */
const LIVE_QUERY = { '/api/space': (ctx) => (ctx.space ? `?space=${encodeURIComponent(ctx.space)}` : '') };

/**
 * The space a payload is about: `--space`, else the saved picker's, else the first
 * configured space that holds `workspace`, else the first configured space.
 */
export function chooseSpace(cfg, state, { space = '', workspace = '' } = {}) {
  const spaces = cfg?.spaces || [];
  if (space) return space;
  const saved = state?.filter?.space;
  if (saved && saved !== 'all' && spaces.some((s) => s.name === saved)) return saved;
  const holding = workspace && spaces.find((s) => (s.workspaces || []).includes(workspace));
  return (holding || spaces[0])?.name || '';
}

/**
 * `{ routes: [{ route, status, from, note }], payload }`.
 *
 * `opts`: `cfg`, `state` (the daemon's, for the account and picker), `space`,
 * `bd` (a factory, so a page that builds nothing never constructs one), `live`
 * (`{ base, token }` — copy responses from a running daemon) and `fetch`.
 */
export async function buildPayload(root, found, opts = {}) {
  const serverSrc = (() => {
    try {
      return fs.readFileSync(path.join(root, 'lib', 'server.js'), 'utf8');
    } catch {
      return '';
    }
  })();
  const table = serverRoutes(serverSrc);
  const ctx = {
    cfg: opts.cfg || {},
    state: opts.state || {},
    space: opts.space || '',
    bd: opts.bd || (() => Promise.reject(new Error('no bd here'))),
    lib: (name) => import(pathToFileURL(path.join(root, 'lib', name)).href),
  };
  const doFetch = opts.fetch || globalThis.fetch;
  const payload = {};
  const routes = [];

  for (const r of found.routes || []) {
    const row = { route: r.route, status: 'unknown', from: r.from, note: '' };
    routes.push(row);
    if (r.family) {
      row.note = 'a family of paths — no single key answers it';
      continue;
    }
    const methods = table.get(r.route);
    if (!methods) {
      row.note = 'lib/server.js has no route at exactly this path';
      continue;
    }
    if (!methods.has('GET')) {
      row.status = 'empty-{}';
      row.note = `write only (${[...methods].join(', ')}) — eyeball answers { ok: true }, left out`;
      continue;
    }
    if (opts.live) {
      try {
        const q = LIVE_QUERY[r.route] ? LIVE_QUERY[r.route](ctx) : '';
        const res = await doFetch(`${opts.live.base}${r.route}${q}`, {
          headers: { 'x-beadcause-token': opts.live.token || '' },
          signal: AbortSignal.timeout(opts.liveTimeoutMs || 30_000),
        });
        if (!res.ok) throw new Error(`http ${res.status}`);
        payload[r.route] = await res.json();
        row.status = 'live';
        continue;
      } catch (err) {
        row.note = `live fetch failed: ${String(err?.message || err).split('\n')[0]}`;
      }
    }
    const build = BUILDERS[r.route];
    if (build) {
      try {
        payload[r.route] = await build(ctx);
        row.status = 'built';
        continue;
      } catch (err) {
        row.note = [row.note, `builder failed: ${String(err?.message || err).split('\n')[0]}`].filter(Boolean).join('; ');
      }
    }
    payload[r.route] = {};
    row.status = 'empty-{}';
  }
  return { routes, payload };
}
