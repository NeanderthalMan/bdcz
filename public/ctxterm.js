/* "Open a terminal here" — one floating button on every screen (bc-6e2xt).
 *
 * Wherever you are — a bead's card, a bead in the drawer, a pull request on the board,
 * the merge queue, the advocate roster, any view — the ⌨ button opens a Claude Code
 * session already told what that screen is showing. Two places it can open:
 *
 *   - **On this phone**: the in-app pty, /terminal. The page goes there.
 *   - **In tmux on the daemon's host**: a real window of `bc-<workspace>`, selected in the
 *     tmux you are attached to, with the ssh line that shows it anywhere else.
 *
 * Tapping the button shows a small sheet with what it read ("PR #42 · beadcause") and
 * both choices; the one that suits this device is first and focused, so on either a phone
 * or a desktop it is two taps. What it reads is a *description* (a kind and ids), never
 * text for a command line — lib/contextsession.js checks every field and writes the brief.
 *
 * **Every card's ⋮ opens the same sheet** (bc-9z15f), through `beadcause.ctxterm.openKey`
 * with that card's key, so a bead in a list can be asked about without opening it. And
 * the desktop choice is one button per machine: this daemon's host first, then every
 * other machine connected to it — a Mac whose watcher has polled `/api/waiting` in the
 * last two minutes (lib/showqueue.js). Choosing one opens the session here, in tmux, and
 * that Mac shows it as a tab of the workspace's watch on its next poll.
 *
 * Not drawn on /terminal (you are in one), inside a drawer's iframe (the page around it
 * has its own button, and reads the drawer's context from there) or before sign-in.
 */
(() => {
  'use strict';
  if (window.top !== window || document.documentElement.classList.contains('in-drawer')) return;
  if (/^\/(terminal|term\.html|login)/.test(location.pathname)) return;

  const bc = (window.beadcause = window.beadcause || {});
  const token = () => {
    try {
      return localStorage.getItem('beadcause.token') || '';
    } catch {
      return '';
    }
  };

  /** Phone or desktop, for which choice goes first. The APK shell is always a phone. */
  function isPhone() {
    if (window.BeadcauseNative) return true;
    let label = '';
    try {
      label = localStorage.getItem('beadcause.device.label') || '';
    } catch {}
    if (/iphone|ipad|android/i.test(label)) return true;
    return Boolean(window.matchMedia?.('(pointer: coarse)').matches && Math.min(window.screen.width, window.screen.height) < 820);
  }

  /** `ws/id`, `pr:ws#n`, `jira:ws/KEY` — the three card key shapes public/hashroute.js names. */
  function fromKey(key) {
    if (!key) return null;
    let m = /^pr:([^#]+)#(\d+)$/.exec(key);
    if (m) return { workspace: m[1], context: { kind: 'pr', number: Number(m[2]) } };
    m = /^jira:([^/]+)\/(.+)$/.exec(key);
    if (m) return { workspace: m[1], context: { kind: 'jira', key: m[2] } };
    m = /^([^/:#]+)\/([^/]+)$/.exec(key);
    if (m) return { workspace: m[1], context: { kind: 'bead', id: m[2] } };
    return null;
  }

  /** A page whose URL names a bead: `?ws=`/`?workspace=` and `?id=`. */
  function fromParams(search, page) {
    const q = new URLSearchParams(search);
    const ws = q.get('ws') || q.get('workspace') || '';
    const id = q.get('id') || q.get('seed') || '';
    if (ws && /^[a-z][a-z0-9]*-[a-z0-9.]+$/i.test(id)) return { workspace: ws, context: { kind: 'bead', id, page } };
    return ws ? { workspace: ws, context: { kind: 'view', page } } : null;
  }

  const pageName = (p) => (p.replace(/^\/+|\.html$/g, '').split('/')[0] || 'home').slice(0, 64);

  /** The view name and its query, as the pane host or the path says it. */
  function viewHere() {
    const view = bc.panes?.showing?.() || bc.route?.viewOfPath?.(location.pathname) || null;
    const query = bc.panes?.query?.() ?? bc.route?.parse?.(location.hash)?.query ?? '';
    return { view, query: query || '' };
  }

  /** The workspace the space bar is narrowed to, when it is narrowed to exactly one. */
  function spaceWorkspace() {
    const f = bc.space?.filter;
    if (f?.workspace && f.workspace !== 'all' && f.workspace !== bc.space?.ALL) return f.workspace;
    const inside = bc.space?.inside?.();
    if (Array.isArray(inside) && inside.length === 1) return typeof inside[0] === 'string' ? inside[0] : inside[0]?.name;
    return bc.route?.scopeOfPath?.(location.pathname)?.workspace || null;
  }

  /**
   * What this screen is showing, most specific first: the drawer's page, the open card,
   * the expanded PR row, the merge queue or the advocate roster, the page's own URL, and
   * last just the view. `{ workspace, context }`; `workspace` may be null.
   */
  function readContext() {
    const { view, query } = viewHere();
    const page = view ? null : pageName(location.pathname);
    const stamp = (got) => got && { ...got, context: { view: view || undefined, page: got.context.page || page || undefined, query, ...got.context } };

    // A drawer's same-origin frame: its URL is the detail it shows.
    const frame = document.querySelector('.drawer-wrap.open .drawer-frame');
    try {
      const loc = frame?.contentWindow?.location;
      if (loc?.pathname) {
        const got = fromParams(loc.search, pageName(loc.pathname));
        if (got) return stamp(got);
      }
    } catch {}

    // The open card on Home, or the card the hash names.
    const open = document.querySelector('#list .card.open')?.dataset?.key;
    const hashed = bc.route?.parse?.(location.hash);
    const card = fromKey(open || (hashed?.kind === 'card' ? hashed.key : ''));
    if (card) return stamp(card);

    // The advocates pane: roster, open PRs (with a row unfolded, or not), merge queue.
    if (view === 'advocates') {
      const tab = bc.monTabs?.active?.();
      if (tab === 'prs') {
        if (bc.prsTabs?.active?.() === 'queue') return stamp({ workspace: spaceWorkspace(), context: { kind: 'merge' } });
        const row = document.querySelector('#prs-open button.board-row[aria-expanded="true"]')?.dataset?.pr;
        const pr = row && /^([^#]+)#(\d+)$/.exec(row);
        if (pr) return stamp({ workspace: pr[1], context: { kind: 'pr', number: Number(pr[2]) } });
      }
      if (tab !== 'mirror') return stamp({ workspace: spaceWorkspace(), context: { kind: tab === 'prs' ? 'view' : 'advocate' } });
    }

    const params = fromParams(location.search, page || view);
    if (params) return stamp(params);
    return stamp({ workspace: spaceWorkspace(), context: { kind: 'view' } });
  }

  /** The pane ids people never see, as the pills name them. */
  const VIEW_NAMES = { epics: 'Inbox', efforts: 'Work', history: 'Beads', advocates: 'Advocates', releases: 'Releases', config: 'Config' };

  /** One line saying what the session will be told about. */
  function describe(c) {
    const x = c.context;
    const what =
      x.kind === 'bead'
        ? x.id
        : x.kind === 'pr'
          ? `PR #${x.number}`
          : x.kind === 'jira'
            ? x.key
            : x.kind === 'advocate'
              ? 'the advocate'
              : x.kind === 'merge'
                ? 'the merge queue'
                : `${VIEW_NAMES[x.view] || x.view || x.page || 'this view'}${x.query ? ` (${x.query})` : ''}`;
    return c.workspace ? `${what} · ${c.workspace}` : what;
  }

  async function api(path, body) {
    const res = await fetch(path, {
      method: body ? 'POST' : 'GET',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', 'x-beadcause-token': token() },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  /* ------------------------------------------------------------------ the sheet */

  const css = `
  .ctxterm-fab{position:fixed;left:calc(env(safe-area-inset-left,0px) + 14px);bottom:calc(var(--ctxterm-lift,env(safe-area-inset-bottom,0px)) + 14px);z-index:24;
    width:44px;height:44px;border-radius:50%;border:1px solid var(--line,#263140);
    background:color-mix(in srgb,var(--surface,#141a22) 92%,transparent);backdrop-filter:blur(10px);
    color:var(--text,#e6edf5);font:600 15px/1 ui-monospace,SFMono-Regular,Menlo,monospace;cursor:pointer;
    box-shadow:0 4px 14px rgba(0,0,0,.28);display:flex;align-items:center;justify-content:center}
  .ctxterm-fab:hover,.ctxterm-fab:focus-visible{border-color:var(--accent,#5eead4)}
  .ctxterm-sheet{position:fixed;left:calc(env(safe-area-inset-left,0px) + 14px);bottom:calc(var(--ctxterm-lift,env(safe-area-inset-bottom,0px)) + 66px);z-index:65;
    width:min(340px,calc(100vw - 32px));background:var(--surface,#141a22);color:var(--text,#e6edf5);
    border:1px solid var(--line,#263140);border-radius:var(--radius,14px);padding:12px;box-shadow:0 10px 30px rgba(0,0,0,.35);
    font:14px/1.4 system-ui,sans-serif}
  .ctxterm-sheet[hidden]{display:none}
  .ctxterm-what{color:var(--muted,#8ba0b6);font-size:12px;margin:0 0 10px;overflow-wrap:anywhere}
  .ctxterm-what b{color:var(--text,#e6edf5);font-weight:600}
  .ctxterm-sheet button.ctxterm-go{display:block;width:100%;min-height:44px;margin:0 0 8px;border-radius:10px;cursor:pointer;
    border:1px solid var(--line,#263140);background:transparent;color:var(--text,#e6edf5);font:inherit;text-align:left;padding:8px 12px}
  .ctxterm-sheet button.ctxterm-go.primary{background:var(--accent,#5eead4);color:var(--accent-ink,#06231f);border-color:transparent;font-weight:600}
  .ctxterm-sheet button.ctxterm-go:disabled{opacity:.55;cursor:progress}
  .ctxterm-ws{width:100%;margin:0 0 10px;min-height:36px;background:var(--bg,#0b0f14);color:var(--text,#e6edf5);
    border:1px solid var(--line,#263140);border-radius:8px;font:inherit}
  .ctxterm-msg{font-size:13px;margin:4px 0 0;overflow-wrap:anywhere}
  .ctxterm-msg.err{color:var(--danger,#f87171)}
  .ctxterm-msg code{display:block;margin-top:6px;padding:6px 8px;border-radius:6px;background:var(--bg,#0b0f14);
    font:12px/1.35 ui-monospace,SFMono-Regular,Menlo,monospace;white-space:pre-wrap;word-break:break-all}
  .ctxterm-copy{margin-top:6px;min-height:32px;border-radius:8px;border:1px solid var(--line,#263140);background:transparent;
    color:var(--text,#e6edf5);font:inherit;font-size:12px;cursor:pointer;padding:4px 10px}`;

  let sheet, fab, current, workspaces = null;

  function el(tag, props = {}, kids = []) {
    const n = Object.assign(document.createElement(tag), props);
    for (const k of kids) n.append(k);
    return n;
  }

  function mount() {
    if (fab) return;
    document.head.append(el('style', { textContent: css }));
    fab = el('button', {
      className: 'ctxterm-fab',
      type: 'button',
      textContent: '>_',
      title: 'Open a terminal on what this screen shows',
    });
    fab.setAttribute('aria-label', 'Open a terminal on what this screen shows');
    fab.setAttribute('aria-expanded', 'false');
    fab.addEventListener('click', toggle);
    sheet = el('div', { className: 'ctxterm-sheet', hidden: true });
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-label', 'Open a terminal');
    document.body.append(fab, sheet);
    // Clear of the pill row when the pill row is the foot of the screen (a phone's Home),
    // measured rather than assumed: the row is in flow, and how tall it is depends on the page.
    const place = () => {
      const bar = document.querySelector('.viewbar');
      const r = bar?.getBoundingClientRect();
      const atFoot = r && r.height > 0 && r.bottom >= window.innerHeight - 2 && r.top > window.innerHeight / 2;
      document.documentElement.style.setProperty('--ctxterm-lift', atFoot ? `${Math.round(window.innerHeight - r.top)}px` : '');
      if (!atFoot) document.documentElement.style.removeProperty('--ctxterm-lift');
    };
    place();
    window.addEventListener('resize', place);
    const bar = document.querySelector('.viewbar');
    if (bar && window.ResizeObserver) new ResizeObserver(place).observe(bar);
    setTimeout(place, 1500);
    document.addEventListener('keydown', (e) => e.key === 'Escape' && !sheet.hidden && close());
    document.addEventListener('pointerdown', (e) => {
      if (!sheet.hidden && !sheet.contains(e.target) && !fab.contains(e.target)) close();
    });
  }

  function close() {
    sheet.hidden = true;
    fab.setAttribute('aria-expanded', 'false');
  }

  /**
   * The other machines this daemon can show a window on, and its own name. Asked each
   * time the sheet opens — the list is a two-minute window and goes stale on its own.
   */
  async function showHosts() {
    try {
      return await api('/api/show-hosts');
    } catch {
      return { here: null, showable: false, hosts: [] };
    }
  }

  /** The short form a person calls a host by: `adams-macbook-pro-m4` stays as it is. */
  const hostLabel = (h) => String(h || '');

  async function knownWorkspaces() {
    if (workspaces) return workspaces;
    try {
      const d = await api('/api/terminals');
      workspaces = (d.workspaces || []).map((w) => (typeof w === 'string' ? w : w?.name)).filter(Boolean);
    } catch {
      workspaces = [];
    }
    return workspaces;
  }

  async function toggle() {
    if (!sheet.hidden) return close();
    return show(readContext());
  }

  /**
   * Open the sheet on a given context rather than on what the screen shows — a card's ⋮.
   * `key` is a card key (`fromKey`); false when it is not one, so the caller can say so.
   */
  function openKey(key) {
    const got = fromKey(key);
    if (!got) return false;
    mount();
    show(got);
    return true;
  }

  async function show(ctx) {
    current = ctx;
    sheet.replaceChildren();
    const what = el('p', { className: 'ctxterm-what' });
    what.append('Terminal on ', el('b', { textContent: describe(current) }));
    sheet.append(what);

    // No workspace to be had from the screen: ask, from the list this daemon serves.
    let pick = null;
    if (!current.workspace) {
      const list = await knownWorkspaces();
      if (list.length === 1) current.workspace = list[0];
      else if (list.length) {
        pick = el('select', { className: 'ctxterm-ws' });
        pick.setAttribute('aria-label', 'Workspace');
        for (const w of list) pick.append(el('option', { value: w, textContent: w }));
        sheet.append(pick);
      }
    }

    const phone = isPhone();
    const hosts = await showHosts();
    const here = el('button', { type: 'button', className: 'ctxterm-go', textContent: phone ? '📱 On this phone' : '📱 In the browser (phone terminal)' });
    const desk = el('button', {
      type: 'button',
      className: 'ctxterm-go',
      textContent: hosts.here && hosts.showable ? `🖥 In tmux on ${hostLabel(hosts.here)}` : '🖥 In tmux on the desktop',
    });
    // Every other connected machine, after the default — the session still runs here.
    const others = (hosts.hosts || []).map((h) =>
      el('button', { type: 'button', className: 'ctxterm-go', textContent: `💻 On ${hostLabel(h.host)}`, title: `Opens in tmux here and shows it on ${h.host}` })
    );
    const all = [here, desk, ...others];
    here.addEventListener('click', () => go('phone', all, pick));
    desk.addEventListener('click', () => go('desktop', all, pick));
    others.forEach((b, i) => b.addEventListener('click', () => go('desktop', all, pick, hosts.hosts[i].host)));
    const [first, second] = phone ? [here, desk] : [desk, here];
    first.classList.add('primary');
    const msg = el('p', { className: 'ctxterm-msg' });
    sheet.append(first, second, ...others, msg);
    sheet.hidden = false;
    fab.setAttribute('aria-expanded', 'true');
    first.focus();
  }

  async function go(target, buttons, pick, showOn = null) {
    const msg = sheet.querySelector('.ctxterm-msg');
    const workspace = current.workspace || pick?.value || '';
    if (!workspace) {
      msg.className = 'ctxterm-msg err';
      msg.textContent = 'No workspace to open it in.';
      return;
    }
    for (const b of buttons) b.disabled = true;
    msg.className = 'ctxterm-msg';
    msg.textContent = 'Opening…';
    try {
      const out = await api('/api/context-terminal', {
        workspace,
        target,
        context: current.context,
        show: showOn || undefined,
        cols: Math.max(40, Math.floor(window.innerWidth / 9)),
        rows: Math.max(16, Math.floor(window.innerHeight / 19)),
      });
      if (target === 'phone') {
        location.href = `/terminal?id=${encodeURIComponent(out.terminal.id)}`;
        return;
      }
      msg.replaceChildren(
        out.showOn
          ? `Opened in tmux (${out.session} ${out.window}) — ${out.showOn} shows it within half a minute. Or attach with:`
          : out.shown
          ? out.window
            ? `Opened in tmux (${out.session} ${out.window}) and brought to the front of your attached view.`
            : 'Opened in a new terminal tab.'
          : `Opened in tmux (${out.session || 'detached'} ${out.window || ''}). Nothing is attached to it; attach with:`
      );
      if (out.attach) {
        const code = el('code', { textContent: out.attach });
        const copy = el('button', { type: 'button', className: 'ctxterm-copy', textContent: 'Copy attach command' });
        copy.addEventListener('click', async () => {
          try {
            await navigator.clipboard.writeText(out.attach);
            copy.textContent = 'Copied';
          } catch {
            copy.textContent = 'Copy failed — select it above';
          }
        });
        msg.append(code, copy);
      }
    } catch (err) {
      msg.className = 'ctxterm-msg err';
      msg.textContent = err.message;
    } finally {
      for (const b of buttons) b.disabled = false;
    }
  }

  // For tests and for anything else on the page that wants to know.
  bc.ctxterm = { readContext, describe, fromKey, fromParams, isPhone, openKey };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();
