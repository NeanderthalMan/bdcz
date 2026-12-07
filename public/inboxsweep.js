/*
  The inbox sweep — bc-ip8t0.8.

  The inbox had become a backlog: 81 cards on 2026-11-29, 47 of them over a month old, and
  44 with no `decision` block, so nothing to tap. Opening each one to end it is how a stale
  card stays for a quarter. The sweep is one more section on the Inbox's inner rail that
  holds every question older than an age you pick, grouped by the answers they offer, so
  thirteen "Close it / Not finished" cards are one group with one pair of buttons over them.

  Each card can be ended in one or two taps — an option, *Defer* then a date, *Close* then a
  reason — and the same three work on every ticked card in a group at once, because the
  cards in a group offer the same options. A card with no options cannot be answered by a
  tap at all, so it is not pretended to be: it is in its own group, flagged as needing
  shaping, and *Send back* hands it to an agent to re-ask with options and a
  recommendation (`/api/sweep`, lib/inboxsweep.js).

  This file is what the sweep *is* — which rows, how they group, what they look like — and
  holds no state and makes no request. public/app.js owns the selection, the open panel and
  the writes, and calls in here to draw. Rows are the inbox's own question objects.
*/
(() => {
  /** The ages the picker offers, in days. The default is a week. */
  const AGES = [2, 7, 30, 90];
  const DEFAULT_AGE = 7;
  const AGE_KEY = 'beadcause.sweepAge';
  const DAY = 24 * 60 * 60 * 1000;

  /** The reasons *Close* offers before the box. Each is the whole sentence written. */
  const REASONS = ['No longer needed', 'Done elsewhere', 'Superseded by later work', 'Too old to act on'];

  /** And the dates *Defer* offers before the picker, in days from today. */
  const DEFERS = [
    { days: 7, label: '1 week' },
    { days: 30, label: '1 month' },
    { days: 90, label: '3 months' },
  ];

  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  function age() {
    try {
      const n = Number(localStorage.getItem(AGE_KEY));
      return AGES.includes(n) ? n : DEFAULT_AGE;
    } catch {
      return DEFAULT_AGE;
    }
  }

  function setAge(days) {
    const n = Number(days);
    if (!AGES.includes(n)) return age();
    try {
      localStorage.setItem(AGE_KEY, String(n));
    } catch {
      /* private mode: the picker still works, it just does not survive a reload */
    }
    return n;
  }

  /** Whole days since the bead was filed. `createdAt` because `updatedAt` moves on every label. */
  function ageDays(q, now = Date.now()) {
    const t = Date.parse(q?.createdAt || q?.created_at || '');
    return Number.isFinite(t) ? Math.max(0, Math.floor((now - t) / DAY)) : 0;
  }

  /**
   * A question the sweep may end. Pull requests, chats, tickets, plans and held beads all
   * have their own sections and their own endings, and an agent's live bead is not asking
   * anybody anything.
   */
  const sweepable = (q) => Boolean(q) && !q.agent && !q.session && !q.pr && !q.jira && !q.planWaiting && !q.held;

  /** Nothing to tap: no block, or a block with no options. */
  const needsShaping = (q) => !(q?.decision?.options || []).length;

  /** The stale rows, oldest first. */
  function stale(rows, days = age(), now = Date.now()) {
    return (rows || [])
      .filter((q) => sweepable(q) && ageDays(q, now) >= days)
      .sort((a, b) => ageDays(b, now) - ageDays(a, now) || String(a.key).localeCompare(String(b.key)));
  }

  /** What makes two cards answerable together: the same options, by id and by label. */
  const signature = (q) =>
    needsShaping(q) ? '@shape' : q.decision.options.map((o) => `${o.id}=${o.label}`).join('|');

  /** A short id for a group, stable across renders — it goes into `data-target`. */
  function groupId(sig) {
    let h = 5381;
    for (let i = 0; i < sig.length; i += 1) h = ((h << 5) + h + sig.charCodeAt(i)) >>> 0;
    return sig === '@shape' ? 'shape' : `g${h.toString(36)}`;
  }

  /**
   * The rows in groups. Biggest group first, because that is where one tap ends the most
   * cards; the group that needs shaping last whatever its size, because nothing in it can
   * be answered here and it should not push the answerable ones down the screen. A card
   * whose options nobody else shares is a group of one, which is still a card you can end.
   */
  function groups(rows) {
    const by = new Map();
    for (const q of rows) {
      const sig = signature(q);
      if (!by.has(sig)) by.set(sig, { id: groupId(sig), shape: sig === '@shape', options: q.decision?.options || [], rows: [] });
      by.get(sig).rows.push(q);
    }
    return [...by.values()].sort(
      (a, b) => Number(a.shape) - Number(b.shape) || b.rows.length - a.rows.length || a.id.localeCompare(b.id)
    );
  }

  /** `YYYY-MM-DD`, local — what the server's `deferDate` reads. */
  function dayOf(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  const daysFromNow = (n, now = Date.now()) => dayOf(new Date(now + n * DAY));

  /* ------------------------------------------------------------------ drawing */

  /** The head: how old counts as stale, and what the last run did. */
  function headHtml({ days, total, said }) {
    const chips = AGES.map(
      (n) =>
        `<button type="button" class="sweep-age${n === days ? ' on' : ''}" data-act="sw-age" data-days="${n}"${
          n === days ? ' aria-pressed="true"' : ' aria-pressed="false"'
        }>${n}d</button>`
    ).join('');
    return `<section class="sweep-head">
      <div class="sweep-head-row">
        <span class="sweep-head-n">${total} ${total === 1 ? 'card' : 'cards'} older than</span>
        <span class="sweep-ages" role="group" aria-label="Older than">${chips}</span>
      </div>
      <p class="sweep-hint">Grouped by the answers they offer — tick several in a group to answer, defer or close them together.</p>
      ${said ? `<div class="board-said${said.bad ? ' bad' : ''}">${esc(said.text)}</div>` : ''}
    </section>`;
  }

  /** The panel under a row or a group once *Defer* or *Close* was tapped. */
  function panelHtml(kind, target) {
    if (kind === 'defer') {
      const presets = DEFERS.map(
        (d) =>
          `<button type="button" class="board-btn" data-act="sw-defer-to" data-target="${esc(target)}" data-until="${daysFromNow(d.days)}">${esc(d.label)}</button>`
      ).join('');
      return `<div class="sweep-panel">
        <span class="sweep-panel-label">Back on</span>${presets}
        <input class="sweep-date" type="date" min="${daysFromNow(1)}" data-role="sw-date" data-target="${esc(target)}" aria-label="Back on a date">
      </div>`;
    }
    if (kind === 'close') {
      const reasons = REASONS.map(
        (r) =>
          `<button type="button" class="board-btn" data-act="sw-close-why" data-target="${esc(target)}" data-reason="${esc(r)}">${esc(r)}</button>`
      ).join('');
      return `<div class="sweep-panel">
        <span class="sweep-panel-label">Close because</span>${reasons}
        <span class="sweep-why"><input class="sweep-why-box" type="text" data-role="sw-why" data-target="${esc(target)}"
          placeholder="or say why…" aria-label="Reason for closing"><button type="button" class="board-btn" data-act="sw-close-typed"
          data-target="${esc(target)}">Close</button></span>
      </div>`;
    }
    return '';
  }

  /** The buttons that end a card, or every ticked card in a group. */
  function actsHtml(g, target, n) {
    const many = n > 1 ? ` ${n}` : '';
    const opts = g.shape
      ? `<button type="button" class="board-btn primary" data-act="sw-shape" data-target="${esc(target)}"
          title="Hand it to an agent to re-ask with options and a recommendation">Send back to shape${many}</button>`
      : g.options
          .map(
            (o) =>
              `<button type="button" class="board-btn${o.recommended ? ' primary' : ''}" data-act="sw-answer" data-target="${esc(
                target
              )}" data-option="${esc(o.id)}"${o.hint ? ` title="${esc(o.hint)}"` : ''}>${o.recommended ? '★ ' : ''}${esc(o.label)}${many}</button>`
          )
          .join('');
    return `<div class="sweep-acts">${opts}
      <button type="button" class="board-btn link" data-act="sw-defer" data-target="${esc(target)}">Defer${many}…</button>
      <button type="button" class="board-btn link" data-act="sw-close" data-target="${esc(target)}">Close${many}…</button>
    </div>`;
  }

  function rowHtml(q, g, { ticked, panel, now }) {
    const on = ticked.has(q.key);
    const target = `k:${q.key}`;
    const d = ageDays(q, now);
    const asked = q.decision?.question || q.question || q.title || q.id;
    return `<article class="sweep-row${on ? ' on' : ''}" data-key="${esc(q.key)}">
      <div class="sweep-row-top">
        <button class="eq-pick" type="button" data-act="sw-tick" data-key="${esc(q.key)}" aria-pressed="${on}"
          aria-label="Select ${esc(asked)}"><span aria-hidden="true">${on ? '✓' : ''}</span></button>
        <div class="sweep-row-text">
          <a class="sweep-row-title" href="#${esc(q.key)}" data-act="sw-open" data-key="${esc(q.key)}">${esc(asked)}</a>
          <span class="sweep-row-meta">${esc(q.workspace)} · ${esc(q.id)} · ${d}d old${
            g.shape ? ' · <span class="sweep-flag">needs shaping</span>' : ''
          }</span>
          ${q.failed ? `<span class="sweep-row-failed">${esc(q.failed.reason)}</span>` : ''}
        </div>
      </div>
      ${actsHtml(g, target, 1)}
      ${panel?.target === target ? panelHtml(panel.kind, target) : ''}
    </article>`;
  }

  function groupHeadHtml(g, { ticked, panel }) {
    const picked = g.rows.filter((q) => ticked.has(q.key)).length;
    const all = picked === g.rows.length;
    const target = `g:${g.id}`;
    const title = g.shape
      ? 'Needs shaping — nothing to tap'
      : g.options.map((o) => o.label).join(' · ');
    return `<header class="sweep-group${g.shape ? ' shape' : ''}">
      <div class="sweep-group-row">
        <h3 class="sweep-group-title">${esc(title)}</h3>
        <span class="sweep-group-n">${g.rows.length}</span>
        ${
          g.rows.length > 1
            ? `<button type="button" class="board-btn link" data-act="sw-tick-group" data-group="${esc(g.id)}">${all ? 'Clear' : 'Select all'}</button>`
            : ''
        }
      </div>
      ${
        g.shape
          ? '<p class="sweep-hint">These reached the inbox without options. Send one back and an agent re-asks it with choices and a recommendation.</p>'
          : ''
      }
      ${picked ? `<div class="sweep-group-bulk"><span class="sweep-group-picked">${picked} selected</span>${actsHtml(g, target, picked)}</div>` : ''}
      ${picked && panel?.target === target ? panelHtml(panel.kind, target) : ''}
    </header>`;
  }

  /**
   * Everything the section draws, as the keyed chunks public/app.js paints. Keys are the
   * sweep's own (`@sweep…`), so a card is never two chunks with one key when the same row
   * is also drawn in another section — the rail draws one section at a time anyway.
   */
  function chunks(rows, { days = age(), ticked = new Set(), panel = null, said = null, now = Date.now() } = {}) {
    const out = [{ key: '@sweep-head', html: headHtml({ days, total: rows.length, said }) }];
    if (!rows.length) {
      out.push({ key: '@sweep-empty', html: `<div class="empty">Nothing older than ${days} days. </div>` });
      return out;
    }
    for (const g of groups(rows)) {
      out.push({ key: `@sweep-${g.id}`, html: groupHeadHtml(g, { ticked, panel }) });
      for (const q of g.rows) out.push({ key: `@sweep-row-${q.key}`, html: rowHtml(q, g, { ticked, panel, now }) });
    }
    return out;
  }

  /** Who a `data-target` means: one row, or the ticked rows of one group. */
  function resolve(target, rows, ticked) {
    const t = String(target || '');
    if (t.startsWith('k:')) return rows.filter((q) => q.key === t.slice(2));
    if (t.startsWith('g:')) {
      const g = groups(rows).find((x) => x.id === t.slice(2));
      return g ? g.rows.filter((q) => ticked.has(q.key)) : [];
    }
    return [];
  }

  window.beadcause = window.beadcause || {};
  window.beadcause.inboxSweep = {
    AGES,
    DEFAULT_AGE,
    REASONS,
    age,
    setAge,
    ageDays,
    sweepable,
    needsShaping,
    stale,
    groups,
    chunks,
    resolve,
    daysFromNow,
  };
})();
