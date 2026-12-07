/*
  Efforts (bc-kaxkj) — one of Work's details panes. Written as the page a fresh tab
  lands on; Adam's answer on #320 ("Work holds the Effort cards") folded it into Work.

  Adam: "a simple home page with cards for each effort assigned/owned by selected user
  (defaults to self, but includes all active git users in the org). Each effort card
  shows a summary. On expand, effort detail shows a chronological representation of the
  work done — the beads, the sessions for each agent bead, the questions answered for
  each human bead … an indication of overall effort completed vs expected/remaining."

  So, three things and nothing else:

  - **Whose.** One picker: you (every handle this Mac answers to, folded into one), each
    other owner and recent git author, the unowned bucket, everyone. Remembered on this
    device. lib/efforts.js decides what an effort is and who owns it.
  - **The card.** Title, where it lives, a bar split by state (done / in progress /
    open / waiting on a person), the counts in words, and the pace — closes in the last
    fortnight and, where there is a pace, roughly how long the remainder takes at it.
    Labelled a pace and never a forecast: one bead can be an afternoon or a fortnight.
  - **The timeline.** Tapping a card opens it in place off `/api/docket` — the read model
    the full docket page already uses, so nothing new is swept. What needs a person sits
    on top (the latest session, questions still waiting, what is in progress); under it a
    condensed graph left to right: the burn-up of beads filed and done, and a row of
    nodes for every session, question, bead, PR, review and note, each one a tap from its
    detail. The section that draws it says why it is shaped that way.

  Follows the space picker like History does, and reads again (quietly) when shown after
  the shell's poll said something moved.
*/
(() => {
  'use strict';

  const VIEW = 'efforts';
  const PICK_KEY = 'beadcause.effortsOwner';
  const CLOSED_KEY = 'beadcause.effortsClosed';
  const ALL = 'all';

  const root = document.querySelector('[data-pane="efforts"]');
  if (!root) return;
  const bar = document.getElementById('eff-bar');
  const list = document.getElementById('eff-list');
  const panes = window.beadcause?.panes;

  const token = (() => {
    try {
      return localStorage.getItem('beadcause.token') || '';
    } catch {
      return '';
    }
  })();
  const remembered = (key, fallback) => {
    try {
      return localStorage.getItem(key) ?? fallback;
    } catch {
      return fallback;
    }
  };
  const remember = (key, value) => {
    try {
      localStorage.setItem(key, value);
    } catch {
      /* a convenience only */
    }
  };

  const state = {
    owner: remembered(PICK_KEY, 'me'),
    closed: remembered(CLOSED_KEY, '0') === '1',
    scope: null,
    data: null,
    error: '',
    loading: false,
    open: new Set(),
    dockets: new Map(),
    taking: new Set(),
    /** card key → the dot opened under its graph (`f12` / `d40`: line and column). */
    picked: new Map(),
    seq: 0,
  };
  let built = false;
  let dirty = false;

  /* ---------------------------------------------------------------- helpers */

  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

  function ago(iso) {
    if (!iso) return '';
    const ms = Date.now() - new Date(iso).getTime();
    if (!Number.isFinite(ms)) return '';
    const m = Math.round(ms / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return `${m}m ago`;
    const h = Math.round(m / 60);
    if (h < 24) return `${h}h ago`;
    const d = Math.round(h / 24);
    if (d < 14) return `${d}d ago`;
    const w = Math.round(d / 7);
    if (w < 9) return `${w}w ago`;
    return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  }
  const day = (iso) =>
    iso ? new Date(iso).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }) : '';
  const shortDay = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '');
  const time = (iso) => (iso ? new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : '');

  function span(days) {
    if (days == null) return '';
    if (days <= 1) return 'about a day';
    if (days < 14) return `about ${days} days`;
    const w = Math.round(days / 7);
    if (w < 9) return `about ${w} weeks`;
    return `about ${Math.round(days / 30)} months`;
  }
  function duration(from, to) {
    if (!from || !to) return '';
    const h = (new Date(to) - new Date(from)) / 3600000;
    if (!Number.isFinite(h) || h < 0) return '';
    if (h < 1) return `${Math.max(1, Math.round(h * 60))}m`;
    if (h < 48) return `${Math.round(h)}h`;
    return `${Math.round(h / 24)}d`;
  }
  const short = (handle) => String(handle || '').split('@')[0];

  async function api(path, opts = {}) {
    const res = await fetch(path, {
      ...opts,
      headers: { 'x-beadcause-token': token, ...(opts.body ? { 'content-type': 'application/json' } : {}), ...(opts.headers || {}) },
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `${res.status} ${res.statusText}`);
    return body;
  }

  function scopeNow() {
    const f = window.beadcause?.space?.filter || null;
    const space = f?.space || ALL;
    const workspace = f?.workspace || ALL;
    if (workspace !== ALL) return { workspace };
    if (space !== ALL) return { space };
    return {};
  }

  /* ---------------------------------------------------------------- loading */

  async function load({ refresh = false, quiet = false } = {}) {
    if (!token) {
      state.error = 'Sign in to see efforts.';
      paint();
      return;
    }
    const seq = ++state.seq;
    state.loading = true;
    if (!quiet) paint();
    const q = new URLSearchParams({ ...(state.scope || {}), owner: state.owner });
    if (state.closed) q.set('closed', '1');
    if (refresh) q.set('refresh', '1');
    try {
      const data = await api(`/api/efforts?${q}`);
      if (seq !== state.seq) return;
      state.data = data;
      state.error = '';
      if (refresh) state.dockets.clear();
    } catch (err) {
      if (seq !== state.seq) return;
      state.error = String(err.message || err);
    }
    state.loading = false;
    paint();
    // Cards that were open stay open, and their timelines are read again on a refresh.
    for (const key of state.open) if (!state.dockets.has(key)) loadDocket(key);
  }

  async function loadDocket(key, refresh = false) {
    const row = state.data?.rows?.find((r) => r.key === key);
    if (!row) return;
    state.dockets.set(key, { loading: true });
    paintCard(key);
    try {
      const q = new URLSearchParams({ workspace: row.workspace, id: row.id });
      if (refresh) q.set('refresh', '1');
      const d = await api(`/api/docket?${q}`);
      state.dockets.set(key, { data: d });
    } catch (err) {
      state.dockets.set(key, { error: String(err.message || err) });
    }
    paintCard(key);
  }

  async function take(key) {
    const row = state.data?.rows?.find((r) => r.key === key);
    if (!row || !row.takeAs || state.taking.has(key)) return;
    state.taking.add(key);
    paintCard(key);
    try {
      await api('/api/bead/owner', {
        method: 'POST',
        body: JSON.stringify({ workspace: row.workspace, id: row.id, owner: row.takeAs }),
      });
      state.taking.delete(key);
      await load({ refresh: true, quiet: true });
    } catch (err) {
      state.taking.delete(key);
      row.takeError = String(err.message || err);
      paintCard(key);
    }
  }

  /* ---------------------------------------------------------------- the bar */

  function paintBar() {
    const people = state.data?.people || [];
    const opt = (value, label) =>
      `<option value="${esc(value)}"${value === state.owner ? ' selected' : ''}>${esc(label)}</option>`;
    const count = (p) => (p.open || p.closed ? ` · ${p.open} open${p.closed ? `, ${p.closed} done` : ''}` : '');
    const others = people.filter((p) => p.handle !== 'me' && p.handle !== 'unowned');
    const owners = others.filter((p) => p.open || p.closed);
    const committers = others.filter((p) => !p.open && !p.closed);
    const me = people.find((p) => p.handle === 'me');
    const unowned = people.find((p) => p.handle === 'unowned');
    let options = opt('me', `You${me ? count(me) : ''}`);
    if (owners.length) options += `<optgroup label="Owners">${owners.map((p) => opt(p.handle, `${p.name || short(p.handle)}${count(p)}`)).join('')}</optgroup>`;
    if (committers.length) options += `<optgroup label="Active in git, owns nothing yet">${committers.map((p) => opt(p.handle, p.name || short(p.handle))).join('')}</optgroup>`;
    options += opt('unowned', `Unowned${unowned ? count(unowned) : ''}`);
    options += opt('all', 'Everyone');
    // A handle remembered from another space may not be in this one's list; keep it
    // selectable rather than silently showing somebody else's work.
    if (!people.some((p) => p.handle === state.owner) && !['me', 'unowned', 'all'].includes(state.owner)) {
      options += opt(state.owner, short(state.owner));
    }
    bar.innerHTML = `
      <label class="eff-who"><span class="eff-who-label">Efforts of</span>
        <select id="eff-owner" aria-label="Whose efforts">${options}</select></label>
      <label class="eff-toggle"><input type="checkbox" id="eff-closed"${state.closed ? ' checked' : ''}> Finished too</label>`;
  }

  bar.addEventListener('change', (e) => {
    if (e.target.id === 'eff-owner') {
      state.owner = e.target.value;
      remember(PICK_KEY, state.owner);
      state.open.clear();
      load();
    } else if (e.target.id === 'eff-closed') {
      state.closed = e.target.checked;
      remember(CLOSED_KEY, state.closed ? '1' : '0');
      load();
    }
  });

  /* ---------------------------------------------------------------- the list */

  function summaryHtml(rows) {
    const open = rows.filter((r) => r.status !== 'closed');
    const total = open.reduce((n, r) => n + r.counts.total, 0);
    const done = open.reduce((n, r) => n + r.counts.closed, 0);
    const asking = open.reduce((n, r) => n + r.counts.asking, 0);
    const recent = open.reduce((n, r) => n + r.pace.closed, 0);
    const bits = [
      `<strong>${plural(open.length, 'effort')}</strong> in progress`,
      total ? `${done} of ${total} beads done` : '',
      recent ? `${recent} closed in the last ${rows[0]?.pace?.days || 14} days` : '',
      asking ? `<span class="eff-ask">${asking} waiting on a person</span>` : '',
    ].filter(Boolean);
    return `<p class="eff-summary">${bits.join(' · ')}</p>`;
  }

  function barHtml(c) {
    const total = c.total || 0;
    if (!total) return '<div class="eff-progress eff-progress-empty" aria-hidden="true"></div>';
    const waiting = Math.min(c.asking + c.held, total - c.closed - c.in_progress);
    const open = Math.max(0, total - c.closed - c.in_progress - waiting);
    const seg = (n, cls) => (n > 0 ? `<span class="eff-seg ${cls}" style="flex:${n}"></span>` : '');
    return `<div class="eff-progress" role="img" aria-label="${c.closed} of ${total} done">${seg(c.closed, 'eff-seg-done')}${seg(
      c.in_progress,
      'eff-seg-doing'
    )}${seg(waiting, 'eff-seg-waiting')}${seg(open, 'eff-seg-open')}</div>`;
  }

  function paceHtml(r) {
    if (r.status === 'closed') return `Finished ${ago(r.closedAt)}${r.firstAt ? `, ${duration(r.firstAt, r.closedAt)} after it was filed` : ''}`;
    if (!r.counts.total) return 'No beads under it yet';
    if (!r.remaining) return 'Every bead is done — the effort itself is still open';
    if (!r.pace.closed) return `Nothing closed in the last ${r.pace.days} days`;
    return `${r.pace.closed} closed in the last ${r.pace.days} days · ${r.remaining} left, ${span(r.pace.etaDays)} at that pace`;
  }

  function cardHtml(r) {
    const c = r.counts;
    const isOpen = state.open.has(r.key);
    const working = (r.inProgressMine || []).length
      ? `<span class="eff-tag eff-owner">you're working on ${(r.inProgressMine || []).map(esc).join(', ')}</span>`
      : '';
    const owners =
      // Owner tags hide only on an effort that is yours by label (mine with nothing in
      // progress); one you are merely working in still says whose it is.
      (r.owners.length && !(r.mine && !working)
        ? r.owners.map((h) => `<span class="eff-tag eff-owner">${esc(short(h))}</span>`).join('')
        : !r.owners.length && !working
          ? '<span class="eff-tag eff-unowned">unowned</span>'
          : '') + working;
    const counts = [
      `<strong>${c.closed}</strong> of ${c.total} done`,
      c.in_progress ? `${c.in_progress} in progress` : '',
      c.blocked ? `${c.blocked} blocked` : '',
      c.asking ? `<span class="eff-ask">${c.asking} asking</span>` : '',
      c.held ? `${c.held} awaiting endorsement` : '',
    ].filter(Boolean);
    const last = r.lastClosed && r.status !== 'closed' ? `<p class="eff-last">Last done: ${esc(r.lastClosed.title)} · ${esc(ago(r.lastClosed.at))}</p>` : '';
    // The plan (bc-ar647.2): a way into it on any planned effort, and a marker when its
    // advocate is holding it for your endorsement (bc-ar647.1's `plansWaiting`).
    const planBits =
      (r.planWaiting
        ? `<span class="eff-tag eff-plan-wait">plan waiting for you${r.planWaiting.groups > 1 ? ` · ${r.planWaiting.groups} groups` : ''}</span>`
        : '') +
      (r.planned || r.planWaiting
        ? `<button type="button" class="eff-plan" data-plan="${esc(r.id)}" data-plan-ws="${esc(r.workspace)}">📋 Plan</button>`
        : '');
    const takeBtn =
      !r.owners.length && r.takeAs
        ? `<button type="button" class="eff-take" data-take="${esc(r.key)}"${state.taking.has(r.key) ? ' disabled' : ''}>${state.taking.has(r.key) ? 'Taking…' : 'Take it'}</button>`
        : '';
    return `
      <article class="card eff-card${isOpen ? ' eff-card-open' : ''}${r.status === 'closed' ? ' eff-card-done' : ''}" data-key="${esc(r.key)}">
        <button type="button" class="eff-head" data-toggle="${esc(r.key)}" aria-expanded="${isOpen}">
          <span class="eff-meta">${esc(r.workspace)} · ${esc(r.id)}${r.priority != null ? ` · P${esc(r.priority)}` : ''} · moved ${esc(ago(r.lastAt))}</span>
          <span class="eff-title">${esc(r.title)}</span>
          ${barHtml(c)}
          <span class="eff-counts">${counts.join(' · ')}</span>
          <span class="eff-pace">${esc(paceHtml(r))}</span>
          <span class="eff-caret" aria-hidden="true">${isOpen ? '▾' : '▸'}</span>
        </button>
        ${owners || takeBtn || planBits ? `<div class="eff-owners">${owners}${planBits}${takeBtn}${r.takeError ? `<span class="eff-err">${esc(r.takeError)}</span>` : ''}</div>` : ''}
        ${last}
        ${isOpen ? `<div class="eff-detail">${detailHtml(r)}</div>` : ''}
      </article>`;
  }

  function paint() {
    if (!built) return;
    paintBar();
    if (state.error && !state.data) {
      list.innerHTML = `<div class="empty"><strong>Couldn’t read efforts</strong>${esc(state.error)}</div>`;
      return;
    }
    if (!state.data) {
      list.innerHTML = '<div class="empty">Reading the tracker…</div>';
      return;
    }
    const rows = state.data.rows || [];
    const errs = (state.data.errors || [])
      .map((e) => `<p class="eff-warn">${esc(e.workspace)}: ${esc(e.error)}${e.stale ? ' (showing the last good read)' : ''}</p>`)
      .join('');
    if (!rows.length) {
      list.innerHTML = `${errs}<div class="empty">${emptyHtml()}</div>`;
      return;
    }
    list.innerHTML = `${summaryHtml(rows)}${errs}${rows.map(cardHtml).join('')}${state.loading ? '<p class="eff-loading">Refreshing…</p>' : ''}`;
  }

  function emptyHtml() {
    const me = state.data?.people?.find((p) => p.handle === 'me');
    const unowned = state.data?.people?.find((p) => p.handle === 'unowned');
    if (state.owner === 'me' && me && !me.handles?.length) {
      return '<strong>This Mac doesn’t know who you are</strong>Set <code>me</code> in config.json to your git email(s) and your efforts will show here.';
    }
    const who = state.owner === 'me' ? 'You don’t' : state.owner === 'unowned' ? 'Nothing unowned —' : `${esc(short(state.owner))} doesn’t`;
    const tail =
      state.owner === 'unowned'
        ? ' every effort here has an owner.'
        : ` own any ${state.closed ? '' : 'open '}efforts here.${unowned?.open ? ` ${plural(unowned.open, 'effort is', 'efforts are')} unowned. Pick <em>Unowned</em> to take one.` : ''}`;
    return `<strong>No efforts</strong>${who}${tail}`;
  }

  function paintCard(key) {
    const el = list.querySelector(`[data-key="${CSS.escape(key)}"]`);
    const row = state.data?.rows?.find((r) => r.key === key);
    if (!el || !row) return;
    el.outerHTML = cardHtml(row);
  }

  list.addEventListener('click', (e) => {
    const plan = e.target.closest('[data-plan]');
    if (plan) {
      window.beadcause?.planView?.open(plan.dataset.planWs, plan.dataset.plan);
      return;
    }
    const take_ = e.target.closest('[data-take]');
    if (take_) {
      take(take_.dataset.take);
      return;
    }
    if (e.target.closest('.eff-detail')) return;
    const toggle = e.target.closest('[data-toggle]');
    if (!toggle) return;
    const key = toggle.dataset.toggle;
    if (state.open.has(key)) {
      state.open.delete(key);
      paintCard(key);
    } else {
      state.open.add(key);
      if (state.dockets.has(key)) paintCard(key);
      else loadDocket(key);
    }
  });

  /* ---------------------------------------------------------------- the timeline */

  /*
    Adam turned down the first cut, a list of every bead and what happened to it: "the
    chronological presentation should be visual. i dont want a wall of text. i want a line
    graph showing each prompt/session/ticket/review/comment/etc in the effort time moving
    left to right. highly condensed of course, with each node in the visualization being
    clickable to take you to details. the most recent session/unanswered questions/other
    pertinent info is still displayed above the chrono visual".

    Then, on the first graph (#320): "the graph lines should have dots where events
    happened and those dots are clickable. the clicked item opens below the graph. by
    default all the items are not visible below the graph - only if they're clicked in the
    graph."

    So an open card has two parts. First the **summary**: the latest agent session, every
    question still waiting on a person, what is in progress, how many are held, and the
    last pull request. Then the **graph**, a burn-up with the events on its lines
    (bc-kaxkj.1):

    - Two step lines over time: beads filed and beads done. The gap between them is the
      work still left, which is the "completed vs expected/remaining" the card is for.
    - The events sit on those lines where they happened: a filing on the filed line, and
      everything else (sessions, questions and answers, PRs and reviews, closes, notes) on
      the done line. A 161-bead effort has about 1,000 events, so each line is binned into
      columns a few pixels wide. A dot draws the most telling kind its column holds
      (waiting question, delivery, session, answered question, bead, note).
    - Nothing is listed under the graph until a dot is clicked. Then what that dot holds
      opens there, each line a link to its detail, until it is closed or another dot is
      picked. Tapping the same dot again closes it.
    - Kind is shape as well as colour (diamond, square, circle, ring, dot), so it is never
      colour alone. The legend under the graph turns kinds off and on.

    Then the shape itself went to Adam as bc-kaxkj.1 — "one rising 'done' line with event
    dots on it, separate lanes per kind, or a single strip of dots?" — and he wanted to try
    all three before choosing. So a toggle over the graph draws it as any of them, and is
    remembered per viewer: **Burn-up** (above, the default), **Lanes** (a row per kind on one
    time axis, the bead row also carrying a filed→closed bar per bead) and **Strip** (every
    event on one line). All three bin into the same BIN-pixel columns and open a clicked
    node's events in the same place; public/effortshapes.js has their layout.
  */

  /** The kinds a node can be, in the order a column picks its face. */
  const KINDS = [
    { key: 'ask', label: 'Questions', glyph: '◆' },
    { key: 'pr', label: 'PRs & reviews', glyph: '■' },
    { key: 'session', label: 'Sessions', glyph: '●' },
    { key: 'bead', label: 'Beads', glyph: '○' },
    { key: 'note', label: 'Notes', glyph: '·' },
  ];
  const RANK = Object.fromEntries(KINDS.map((k, i) => [k.key, i]));
  /** Pixel width of one column of the node row. */
  const BIN = 10;
  /*
    Which of the three shapes the graph is drawn as (bc-kaxkj.1 — Adam is trying all three
    before he picks one). public/effortshapes.js holds their layout; a shell that somehow
    has this file without that one gets the burn-up and no toggle, rather than no graph.
  */
  const SHAPE_KEY = 'beadcause.effortsShape';
  const shapes = window.beadcause?.effortShapes || null;
  let shape = shapes && shapes.isShape(remembered(SHAPE_KEY, '')) ? remembered(SHAPE_KEY, '') : 'burnup';
  const hiddenKinds = new Set(
    (() => {
      try {
        return JSON.parse(localStorage.getItem('beadcause.effortsHidden') || '[]');
      } catch {
        return [];
      }
    })()
  );

  function kindOf(e, humanIds) {
    switch (e.kind) {
      case 'ruled':
      case 'replied':
        return 'ask';
      case 'filed':
        return humanIds.has(e.bead) ? 'ask' : 'bead';
      case 'closed':
        return 'bead';
      case 'session':
      case 'claimed':
        return 'session';
      case 'pr-opened':
      case 'pr-merged':
      case 'deployed':
      case 'reviewed':
        return 'pr';
      default:
        return 'note';
    }
  }

  const clipText = (s, n = 90) => {
    const t = String(s || '').replace(/\s+/g, ' ').trim();
    return t.length > n ? `${t.slice(0, n - 1)}…` : t;
  };

  /** Where a node goes when you follow it. Sessions and PRs open a tab; a bead opens its card. */
  function linkOf(e, ws) {
    if (e.kind === 'session') {
      return {
        href: `/bead-session?ws=${encodeURIComponent(ws)}&id=${encodeURIComponent(e.bead)}${e.commit ? `&commit=${encodeURIComponent(e.commit)}` : ''}`,
        tab: true,
      };
    }
    if ((e.kind === 'pr-opened' || e.kind === 'pr-merged') && e.url) return { href: e.url, tab: true };
    return { href: `/#${encodeURIComponent(`${ws}/${e.bead}`)}`, tab: false };
  }

  /** One short sentence for an event, as the node list reads it. */
  function sentence(e, humanIds) {
    switch (e.kind) {
      case 'filed':
        return humanIds.has(e.bead) ? 'Question asked' : 'Filed';
      case 'claimed':
        return `Started${e.who ? ` by ${short(e.who)}` : ''}`;
      case 'session':
        return `Agent session${e.text ? ` — ${clipText(e.text, 70)}` : ''}`;
      case 'ruled':
        return `Answered${e.text ? `: ${clipText(e.text, 70)}` : ''}`;
      case 'replied':
        return `Replied${e.text ? `: ${clipText(e.text, 70)}` : ''}`;
      case 'commented':
        return `Comment${e.who ? ` (${e.voice === 'agent' ? 'agent' : short(e.who)})` : ''}${e.text ? `: ${clipText(e.text, 60)}` : ''}`;
      case 'planned':
        return `Planned ${plural((e.groups || []).length, 'phase')}`;
      case 'reviewed':
        return e.approved ? 'Review approved' : `Review asked for changes${e.text ? `: ${clipText(e.text, 60)}` : ''}`;
      case 'pr-opened':
        return `PR #${e.number} opened`;
      case 'pr-merged':
        return `PR #${e.number} merged`;
      case 'deployed':
        return `Deployed${e.repo ? ` (${e.repo})` : ''}`;
      case 'closed':
        return e.ruled ? 'Closed by the answer' : `Closed${e.reason ? ` — ${clipText(e.reason, 60)}` : ''}`;
      default:
        return e.kind;
    }
  }

  /** Everything the summary and the graph need, worked out once per docket. */
  function shapeOf(d, r) {
    const family = d.family || [];
    const byId = new Map(family.map((b) => [b.id, b]));
    const humanIds = new Set(family.filter((b) => (b.labels || []).includes('human')).map((b) => b.id));
    const events = (d.events || [])
      .map((e) => ({ ...e, t: Date.parse(e.at) }))
      .filter((e) => Number.isFinite(e.t))
      .sort((a, b) => a.t - b.t);
    for (const e of events) e.k = kindOf(e, humanIds);
    const beads = family.filter((b) => b.depth > 0);
    const t0 = Math.min(Date.parse(r.firstAt) || Infinity, events[0]?.t ?? Infinity, ...beads.map((b) => Date.parse(b.createdAt) || Infinity));
    const last = events.length ? events[events.length - 1].t : t0;
    const t1 = r.status === 'closed' ? Math.max(last, Date.parse(r.closedAt) || 0) : Math.max(Date.now(), last);
    return { family, byId, humanIds, events, beads, t0, t1: t1 - t0 < 3600000 ? t0 + 3600000 : t1 };
  }

  function summaryBlock(d, r, sh) {
    const ws = d.workspace;
    const card = (id) => `/#${encodeURIComponent(`${ws}/${id}`)}`;
    const beadLink = (b) => `<a href="${card(b.id)}">${esc(b.id)}</a> ${esc(clipText(b.title, 80))}`;
    const parts = [];

    const session = [...sh.events].reverse().find((e) => e.kind === 'session');
    if (session) {
      const l = linkOf(session, ws);
      parts.push(`<div class="eff-sum-row"><span class="eff-sum-k">Latest session</span>
        <span><a href="${esc(l.href)}" target="_blank" rel="noopener">${esc(ago(session.at))}</a> on ${beadLink(sh.byId.get(session.bead) || { id: session.bead, title: '' })}${
          session.text ? `<span class="eff-sum-sub">${esc(clipText(session.text, 120))}</span>` : ''
        }</span></div>`);
    }

    const asking = sh.beads.filter((b) => b.status !== 'closed' && sh.humanIds.has(b.id));
    if (asking.length) {
      parts.push(`<div class="eff-sum-row eff-sum-ask"><span class="eff-sum-k">${plural(asking.length, 'question')} waiting</span>
        <ul class="eff-sum-list">${asking
          .slice(0, 4)
          .map((b) => `<li>${beadLink(b)} <span class="eff-sum-sub">asked ${esc(ago(b.createdAt))}</span></li>`)
          .join('')}${asking.length > 4 ? `<li class="eff-sum-sub">and ${asking.length - 4} more — every one is a ◆ in the graph</li>` : ''}</ul></div>`);
    }

    const doing = sh.beads.filter((b) => b.status === 'in_progress');
    if (doing.length) {
      parts.push(`<div class="eff-sum-row"><span class="eff-sum-k">In progress</span>
        <ul class="eff-sum-list">${doing
          .slice(0, 4)
          .map((b) => `<li>${beadLink(b)}</li>`)
          .join('')}${doing.length > 4 ? `<li class="eff-sum-sub">and ${doing.length - 4} more</li>` : ''}</ul></div>`);
    }

    const pr = [...sh.events].reverse().find((e) => e.kind === 'pr-merged' || e.kind === 'pr-opened');
    const bits = [
      pr ? `Last PR <a href="${esc(pr.url || '#')}" target="_blank" rel="noopener">#${esc(pr.number)}</a> ${pr.kind === 'pr-merged' ? 'merged' : 'opened'} ${esc(ago(pr.at))}` : '',
      r.counts.held ? `${plural(r.counts.held, 'bead')} awaiting endorsement` : '',
      r.counts.blocked ? `${r.counts.blocked} blocked` : '',
    ].filter(Boolean);
    if (bits.length) parts.push(`<p class="eff-sum-line">${bits.join(' · ')}</p>`);
    return parts.length ? `<div class="eff-sum">${parts.join('')}</div>` : '';
  }

  /** How wide the graph is drawn: the card's inner width, read off the list it sits in. */
  const graphWidth = () => Math.max(260, Math.round((list.clientWidth || 600) - 30));

  function graphSvg(d, r, sh, W) {
    const H = 112;
    const padL = 6;
    const padR = 62;
    const top = 10;
    const base = 90;
    const plotW = W - padL - padR;
    const x = (t) => padL + ((t - sh.t0) / (sh.t1 - sh.t0)) * plotW;
    const total = Math.max(1, sh.beads.length);
    const y = (n) => base - (n / total) * (base - top);

    // The burn-up: a step up at every filing, and at every close. `at(t)` is the line's
    // height at an instant, which is where an event on that line sits.
    const step = (times) => {
      const ts = times.filter(Number.isFinite).sort((a, b) => a - b);
      let path = `M${x(sh.t0).toFixed(1)},${base}`;
      ts.forEach((t, i) => {
        path += `H${x(Math.max(t, sh.t0)).toFixed(1)}V${y(i + 1).toFixed(1)}`;
      });
      const at = (t) => {
        let n = 0;
        while (n < ts.length && ts[n] <= t) n += 1;
        return y(n);
      };
      return { path: `${path}H${x(sh.t1).toFixed(1)}`, n: ts.length, at };
    };
    const filed = step(sh.beads.map((b) => Date.parse(b.createdAt)));
    const done = step(sh.beads.filter((b) => b.closedAt).map((b) => Date.parse(b.closedAt)));
    const right = x(sh.t1);
    let yf = y(filed.n);
    let yd = y(done.n);
    if (yd - yf < 12) yf = Math.max(top + 4, yd - 12);
    if (yd - yf < 12) yd = yf + 12;

    // The dots: each event on its line, binned into columns per line. A filing of a bead
    // in this family sits on the filed line; everything else on the done line.
    const onFiled = (e) => e.kind === 'filed' && sh.byId.get(e.bead)?.depth > 0;
    const shown = sh.events.filter((e) => !hiddenKinds.has(e.k));
    const bins = new Map();
    for (const e of shown) {
      const line = onFiled(e) ? 'f' : 'd';
      const col = Math.min(Math.floor((x(e.t) - padL) / BIN), Math.floor(plotW / BIN));
      const id = `${line}${col}`;
      if (!bins.has(id)) bins.set(id, { line, col, evs: [] });
      bins.get(id).evs.push(e);
    }
    const picked = state.picked.get(r.key);
    const dots = [];
    // Filed line first, so a done-line dot (the busier one) is on top where they meet.
    const order = [...bins.values()].sort((a, b) => (a.line === b.line ? a.col - b.col : a.line === 'f' ? -1 : 1));
    for (const { line, col, evs } of order) {
      const cx = padL + col * BIN + BIN / 2;
      const cy = (line === 'f' ? filed : done).at(evs[evs.length - 1].t);
      dots.push(nodeSvg(`${line}${col}`, evs, cx, cy, sh, picked));
    }

    return {
      bins,
      svg: `<svg class="eff-svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="group" aria-label="${esc(
        `${done.n} of ${filed.n} beads done; ${shown.length} events from ${shortDay(new Date(sh.t0).toISOString())}`
      )}">
        <line x1="${padL}" x2="${right}" y1="${base}" y2="${base}" class="eff-base"/>
        <path d="${done.path}V${base}H${x(sh.t0).toFixed(1)}Z" class="eff-done-area"/>
        <path d="${filed.path}" class="eff-filed-line"/>
        <path d="${done.path}" class="eff-done-line"/>
        <text x="${(right + 6).toFixed(1)}" y="${(yf + 4).toFixed(1)}" class="eff-end">${filed.n} filed</text>
        <text x="${(right + 6).toFixed(1)}" y="${(yd + 4).toFixed(1)}" class="eff-end eff-end-done">${done.n} done</text>
        ${dots.join('')}
        ${axisSvg(sh, r, x, plotW, right, H)}
      </svg>`,
    };
  }

  /* ---- what all three shapes share: one node, and the time axis under it */

  // A question still waiting wins its dot; an answered one gives way to deliveries and
  // sessions, or an effort that asks a lot (one content repo files hundreds) draws nothing else.
  const isOpenAsk = (e, sh) => e.k === 'ask' && e.kind === 'filed' && sh.byId.get(e.bead)?.status !== 'closed';
  const FACE = { pr: 1, session: 2, ask: 3, bead: 4, note: 5 };
  const faceRank = (e, sh) => (isOpenAsk(e, sh) ? 0 : FACE[e.k]);

  /** One clickable node for a column of events: the most telling kind draws its face. */
  function nodeSvg(id, evs, cx, cy, sh, picked) {
    const face = evs.reduce((best, e) => (faceRank(e, sh) < faceRank(best, sh) ? e : best), evs[0]);
    const s = evs.length > 1 ? 5 : 4;
    let mark;
    if (face.k === 'ask') mark = `<path d="M${cx},${cy - s - 1}L${cx + s + 1},${cy}L${cx},${cy + s + 1}L${cx - s - 1},${cy}Z" class="eff-n eff-n-ask${isOpenAsk(face, sh) ? ' eff-n-open' : ''}"/>`;
    else if (face.k === 'pr') mark = `<rect x="${cx - s}" y="${cy - s}" width="${s * 2}" height="${s * 2}" rx="2" class="eff-n eff-n-pr"/>`;
    else if (face.k === 'session') mark = `<circle cx="${cx}" cy="${cy}" r="${s}" class="eff-n eff-n-session"/>`;
    else if (face.k === 'bead') mark = `<circle cx="${cx}" cy="${cy}" r="${s - 0.5}" class="eff-n eff-n-bead${face.kind === 'closed' ? ' eff-n-done' : ''}"/>`;
    else mark = `<circle cx="${cx}" cy="${cy}" r="3" class="eff-n eff-n-note"/>`;
    const label = `${evs.length === 1 ? sentence(face, sh.humanIds) : `${evs.length} events`}, ${shortDay(face.at)}`;
    const on = picked === id;
    return `<g class="eff-node${on ? ' eff-node-on' : ''}" data-pick="${esc(id)}" tabindex="0" role="button" aria-pressed="${on}" aria-label="${esc(label)}"><title>${esc(label)}</title><rect class="eff-hit" x="${cx - BIN / 2}" y="${cy - 9}" width="${BIN}" height="18" rx="3"/>${mark}</g>`;
  }

  function axisSvg(sh, r, x, plotW, right, H) {
    const tick = (t, anchor) => `<text x="${x(t).toFixed(1)}" y="${H - 4}" text-anchor="${anchor}" class="eff-axis">${esc(shortDay(new Date(t).toISOString()))}</text>`;
    const mid = sh.t1 - sh.t0 > 4 * 86400000 && plotW > 360 ? tick(sh.t0 + (sh.t1 - sh.t0) / 2, 'middle') : '';
    const endLabel = r.status === 'closed' ? tick(sh.t1, 'end') : `<text x="${right.toFixed(1)}" y="${H - 4}" text-anchor="end" class="eff-axis">now</text>`;
    return `${tick(sh.t0, 'start')}${mid}${endLabel}`;
  }

  /* ---- Lanes: one row per kind on one time axis; beads also get a filed→closed bar */

  function lanesSvg(d, r, sh, W) {
    const padL = 74;
    const padR = 10;
    const plotW = W - padL - padR;
    const x = (t) => padL + ((t - sh.t0) / (sh.t1 - sh.t0)) * plotW;
    const right = x(sh.t1);
    const shown = sh.events.filter((e) => !hiddenKinds.has(e.k));
    const present = new Set(sh.events.map((e) => e.k));
    const packed = present.has('bead') && !hiddenKinds.has('bead') ? shapes.packBars(sh.beads, sh.t0, sh.t1, 6) : { bars: [], rows: 0 };
    const { lanes, bottom } = shapes.laneLayout(present, { barRows: packed.rows });
    const H = bottom + 22;
    const laneBy = new Map(lanes.map((l) => [l.key, l]));
    const bins = shapes.binEvents(shown, { x, padL, bin: BIN, plotW, lineOf: (e) => e.k });
    const picked = state.picked.get(r.key);

    const rows = lanes
      .map(
        (l, i) =>
          `${i ? `<line x1="${padL}" x2="${right.toFixed(1)}" y1="${l.y}" y2="${l.y}" class="eff-lane-sep"/>` : ''}<line x1="${padL}" x2="${right.toFixed(1)}" y1="${l.mid}" y2="${l.mid}" class="eff-lane-line"/><text x="${padL - 8}" y="${l.mid + 4}" text-anchor="end" class="eff-lane-label">${esc(l.label)}</text>`
      )
      .join('');
    const beadLane = laneBy.get('bead');
    const bars = beadLane
      ? packed.bars
          .map((b) => {
            const x1 = x(b.from);
            const w = Math.max(2, x(b.to) - x1);
            const y = beadLane.mid + 9 + b.row * 4;
            const bead = sh.byId.get(b.id);
            return `<rect x="${x1.toFixed(1)}" y="${y}" width="${w.toFixed(1)}" height="2.5" rx="1" class="eff-span${b.open ? ' eff-span-open' : ''}"><title>${esc(`${b.id} ${clipText(bead?.title, 60)} — ${b.open ? 'open' : `done in ${duration(new Date(b.from).toISOString(), new Date(b.to).toISOString())}`}`)}</title></rect>`;
          })
          .join('')
      : '';
    const dots = [...bins.values()].map(({ line, col, evs }) => {
      const l = laneBy.get(line);
      return nodeSvg(`${line}:${col}`, evs, padL + col * BIN + BIN / 2, l.mid, sh, picked);
    });
    return {
      bins,
      svg: `<svg class="eff-svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="group" aria-label="${esc(
        `${shown.length} events in ${plural(lanes.length, 'lane')} from ${shortDay(new Date(sh.t0).toISOString())}`
      )}">
        ${rows}${bars}${dots.join('')}
        ${axisSvg(sh, r, x, plotW, right, H)}
      </svg>`,
    };
  }

  /* ---- Strip: every event on one line, and nothing else */

  function stripSvg(d, r, sh, W) {
    const padL = 6;
    const padR = 10;
    const plotW = W - padL - padR;
    const x = (t) => padL + ((t - sh.t0) / (sh.t1 - sh.t0)) * plotW;
    const right = x(sh.t1);
    const mid = 16;
    const H = 52;
    const shown = sh.events.filter((e) => !hiddenKinds.has(e.k));
    const bins = shapes.binEvents(shown, { x, padL, bin: BIN, plotW, lineOf: () => 's' });
    const picked = state.picked.get(r.key);
    const dots = [...bins.values()].map(({ line, col, evs }) => nodeSvg(`${line}:${col}`, evs, padL + col * BIN + BIN / 2, mid, sh, picked));
    return {
      bins,
      svg: `<svg class="eff-svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="group" aria-label="${esc(
        `${shown.length} events from ${shortDay(new Date(sh.t0).toISOString())}`
      )}">
        <line x1="${padL}" x2="${right.toFixed(1)}" y1="${mid}" y2="${mid}" class="eff-lane-line"/>
        ${dots.join('')}
        ${axisSvg(sh, r, x, plotW, right, H)}
      </svg>`,
    };
  }

  const DRAW = { burnup: graphSvg, lanes: lanesSvg, strip: stripSvg };

  function shapeBarHtml() {
    return `<div class="eff-shape" role="group" aria-label="Graph shape">${shapes.SHAPES.map(
      (s) => `<button type="button" class="eff-shape-btn" data-shape="${s.key}" aria-pressed="${s.key === shape}">${esc(s.label)}</button>`
    ).join('')}</div>`;
  }

  function legendHtml(sh) {
    const count = Object.fromEntries(KINDS.map((k) => [k.key, 0]));
    for (const e of sh.events) count[e.k] += 1;
    const lines =
      shape === 'burnup'
        ? `<span class="eff-leg-line"><span class="eff-sw eff-sw-done"></span>done</span>
      <span class="eff-leg-line"><span class="eff-sw eff-sw-filed"></span>filed</span>`
        : '';
    return `<div class="eff-legend">
      ${lines}
      ${KINDS.filter((k) => count[k.key])
        .map(
          (k) =>
            `<button type="button" class="eff-leg eff-leg-${k.key}" data-kind="${k.key}" aria-pressed="${!hiddenKinds.has(k.key)}"><span class="eff-glyph" aria-hidden="true">${k.glyph}</span>${esc(k.label)} ${count[k.key]}</button>`
        )
        .join('')}
    </div>`;
  }

  /* ---- what a clicked dot holds, opened under the graph and nowhere else */

  const PICK_MAX = 20;

  function pickedHtml(r, sh, ws, bins) {
    const id = state.picked.get(r.key);
    const bin = id && bins.get(id);
    if (!bin) return '';
    const evs = bin.evs;
    const first = evs[0];
    const last = evs[evs.length - 1];
    const when = day(first.at) === day(last.at) ? day(first.at) : `${shortDay(first.at)} – ${shortDay(last.at)}`;
    const rows = evs
      .slice(-PICK_MAX)
      .reverse()
      .map((e) => {
        const l = linkOf(e, ws);
        const b = sh.byId.get(e.bead);
        const title = b && e.kind !== 'pr-opened' && e.kind !== 'pr-merged' ? ` · ${clipText(b.title, 70)}` : '';
        return `<li class="eff-pick-${e.k}"><span class="eff-glyph" aria-hidden="true">${KINDS[RANK[e.k]].glyph}</span>
          <a href="${esc(l.href)}"${l.tab ? ' target="_blank" rel="noopener"' : ''}>${esc(sentence(e, sh.humanIds))}</a>
          <span class="eff-pick-sub">${esc(e.bead)}${esc(title)} · ${esc(day(e.at) === day(last.at) ? time(e.at) : `${shortDay(e.at)}, ${time(e.at)}`)}</span></li>`;
      })
      .join('');
    return `<div class="eff-pick" aria-live="polite">
      <div class="eff-pick-head"><span>${esc(when)} · ${plural(evs.length, 'event')}</span>
        <button type="button" class="eff-more" data-unpick="${esc(r.key)}" aria-label="Close">Close ✕</button></div>
      <ul>${rows}</ul>${evs.length > PICK_MAX ? `<div class="eff-pick-sub">${evs.length - PICK_MAX} earlier ones are in the full docket</div>` : ''}
    </div>`;
  }

  /** The graph's last drawing per card, so a resize knows whether to draw it again. */
  const drawn = new Map();

  function detailHtml(r) {
    const got = state.dockets.get(r.key);
    if (!got || got.loading) return '<p class="eff-loading">Reading the timeline…</p>';
    if (got.error) return `<p class="eff-warn">${esc(got.error)}</p>`;
    const d = got.data;
    const sh = shapeOf(d, r);
    const W = graphWidth();
    const g = sh.events.length ? (DRAW[shape] || graphSvg)(d, r, sh, W) : null;
    drawn.set(r.key, { W });
    return `
      ${summaryBlock(d, r, sh)}
      ${
        g
          ? `${shapes ? shapeBarHtml() : ''}<div class="eff-graph eff-graph-${shape}" data-graph="${esc(r.key)}">${g.svg}</div>${legendHtml(sh)}${pickedHtml(r, sh, d.workspace, g.bins)}`
          : '<p class="eff-loading">Nothing dated on this effort yet.</p>'
      }
      <p class="eff-links">
        <a href="/docket?ws=${encodeURIComponent(d.workspace)}&id=${encodeURIComponent(r.id)}" target="_blank" rel="noopener">Full docket</a>
        · <a href="/graph?ws=${encodeURIComponent(d.workspace)}&id=${encodeURIComponent(r.id)}" target="_blank" rel="noopener">Graph</a>
        · <button type="button" class="eff-more" data-redocket="${esc(r.key)}">Refresh timeline</button>
      </p>`;
  }

  /** Pick a dot (or put it down again), and draw the card, keeping focus on that dot. */
  function pick(key, id) {
    if (state.picked.get(key) === id || id == null) state.picked.delete(key);
    else state.picked.set(key, id);
    paintCard(key);
    const card = list.querySelector(`[data-key="${CSS.escape(key)}"]`);
    if (id != null) card?.querySelector(`[data-pick="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
  }

  list.addEventListener('click', (e) => {
    const re = e.target.closest('[data-redocket]');
    if (re) {
      loadDocket(re.dataset.redocket, true);
      return;
    }
    const un = e.target.closest('[data-unpick]');
    if (un) {
      pick(un.dataset.unpick, null);
      return;
    }
    const sb = e.target.closest('[data-shape]');
    if (sb) {
      if (sb.dataset.shape === shape || !shapes?.isShape(sb.dataset.shape)) return;
      shape = sb.dataset.shape;
      remember(SHAPE_KEY, shape);
      // Each shape bins its own columns, so a dot picked in one names nothing in another.
      state.picked.clear();
      for (const key of state.open) paintCard(key);
      list.querySelector(`[data-shape="${shape}"]`)?.focus({ preventScroll: true });
      return;
    }
    const leg = e.target.closest('[data-kind]');
    if (leg) {
      const k = leg.dataset.kind;
      if (hiddenKinds.has(k)) hiddenKinds.delete(k);
      else hiddenKinds.add(k);
      remember('beadcause.effortsHidden', JSON.stringify([...hiddenKinds]));
      // A kind turned off can take the picked dot's column with it; the panel then closes.
      for (const key of state.open) paintCard(key);
      return;
    }
    const dot = e.target.closest('[data-pick]');
    const graph = dot?.closest('[data-graph]');
    if (dot && graph) pick(graph.dataset.graph, dot.dataset.pick);
  });
  list.addEventListener('keydown', (e) => {
    const dot = e.target.closest?.('[data-pick]');
    const graph = dot?.closest('[data-graph]');
    if (dot && graph && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      pick(graph.dataset.graph, dot.dataset.pick);
    } else if (graph && e.key === 'Escape' && state.picked.has(graph.dataset.graph)) {
      pick(graph.dataset.graph, null);
    }
  });

  // The graph is drawn at the card's width, so a resize draws open cards again.
  let drawnAt = 0;
  window.addEventListener('resize', () => {
    clearTimeout(drawnAt);
    drawnAt = setTimeout(() => {
      for (const key of state.open) {
        if (Math.abs((drawn.get(key)?.W || 0) - graphWidth()) > 16) paintCard(key);
      }
    }, 150);
  });

  /* ---------------------------------------------------------------- the pane's life */

  function follow() {
    const scope = scopeNow();
    if (state.scope && JSON.stringify(scope) === JSON.stringify(state.scope)) return;
    state.scope = scope;
    state.open.clear();
    load();
  }

  function build() {
    if (built) return;
    built = true;
    paint();
    window.beadcause?.space?.onChange?.(follow);
    follow();
  }

  /** The shell's one poll: remember that something moved, read again next time we're up. */
  function wake(w) {
    const stream = window.beadcause?.stream;
    if (!w || (!w.resync && !(stream && stream.moved?.(w.events)))) return;
    dirty = true;
    if (panes?.showing?.() === VIEW) shown();
  }

  function shown() {
    if (!built) build();
    if (!dirty) return;
    dirty = false;
    load({ quiet: true });
  }

  document.getElementById('refresh')?.addEventListener('click', () => {
    if (panes?.showing?.() !== VIEW) return;
    load({ refresh: true });
  });

  if (!window.beadcause?.stage?.register?.(VIEW, { build, wake })) build();
  panes?.onShow?.((view) => view === VIEW && shown());
})();
