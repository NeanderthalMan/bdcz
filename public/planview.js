/*
  The plan view (bc-ar647.2) — one epic's plan, as a sheet over whatever opened it.

  Opened from an Effort card (public/efforts.js) and from the advocate sheet
  (public/app.js `p0AdvPlanHtml`), by `window.beadcause.planView.open(workspace, epic)`.
  Draws `GET /api/plan/view`, which lib/planview.js builds; nothing here decides anything.

  - **The head** says what the plan is in one breath: how many groups, pull requests and
    repos, whether it is waiting for you, and the planner's own reasoning when it wrote some.
  - **Stages, then lanes.** Each stage is a row of group cards; a group in a later stage
    waits on a bead in an earlier one (the `blocks` edges, nothing the planner declared).
    Groups in one stage are parallel lanes. At phone width a stage's lanes stack, so the
    page reads top to bottom in the order the work can happen; wider, they sit side by side.
  - **A group card**: its beads with their status, the pull requests it intends per repo,
    the files it expects to touch, a four-step strip for where it has got to (planned →
    dispatched → PR open → merged), and its prompt folded away — the prompt is long, and
    it is the one thing on the card you open deliberately.
  - **Revisions**: when the planner re-planned, what moved since the plan before.

  - **Controls** (bc-ar647.4): Endorse and Decline (a reason is required, because it is
    quoted to the planner, which is re-opened to revise) on the head; per group, Hold /
    Release, "ask the planner to change this" (an instruction, never an in-place edit of the
    prompt), move a bead to another group, leave a bead out, merge into another group. Each
    posts to its /api/plan/* route with the revision on screen, and a 409 (the plan moved
    under you) re-reads the plan rather than retrying.

  lib/flowchart.js was the obvious thing to reuse and is not used: it is the system's own
  hand-written map with a fixed set of node kinds and its own renderer at /flow, not a
  general graph drawer. A stage-and-lane plan is a grid, and a grid is CSS.
*/
(() => {
  'use strict';

  const token = (() => {
    try {
      return localStorage.getItem('beadcause.token') || '';
    } catch {
      return '';
    }
  })();

  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

  const STEPS = [
    ['planned', 'Planned'],
    ['dispatched', 'Dispatched'],
    ['pr', 'PR open'],
    ['merged', 'Merged'],
  ];

  const ENDORSEMENT = {
    endorsed: ['pv-ok', 'Endorsed'],
    partly: ['pv-wait', 'Partly endorsed — revised groups are waiting for you'],
    waiting: ['pv-wait', 'Waiting for you to endorse it'],
    declined: ['pv-wait', 'Declined — waiting for the planner to revise it'],
    ungated: ['pv-muted', 'This space does not wait for an endorsement'],
    untracked: ['pv-muted', 'Endorsement not tracked'],
  };

  const STATUS = { open: 'open', in_progress: 'in progress', blocked: 'blocked', closed: 'done', deferred: 'deferred' };

  let sheet = null;
  let current = null;
  let seq = 0;

  async function load(ws, epic) {
    const res = await fetch(`/api/plan/view?workspace=${encodeURIComponent(ws)}&epic=${encodeURIComponent(epic)}`, {
      headers: { 'x-beadcause-token': token },
    });
    const body = await res.json().catch(() => ({}));
    if (res.status === 404) return { ...body, plan: null, missing: true };
    if (!res.ok) throw new Error(body.error || `${res.status} ${res.statusText}`);
    return body;
  }

  function stripHtml(progress) {
    const at = STEPS.findIndex(([k]) => k === progress);
    return `<ol class="pv-strip" aria-label="${esc(`where it has got to: ${STEPS[at]?.[1] || progress}`)}">${STEPS.map(
      ([k, label], i) => `<li class="pv-step${i < at ? ' is-past' : i === at ? ' is-now' : ''}">${esc(label)}</li>`
    ).join('')}</ol>`;
  }

  function beadHtml(b) {
    const st = b.status || 'unknown';
    const title = b.title ? ` title="${esc(b.title)}"` : '';
    return `<li class="pv-bead st-${esc(st)}"${title}><span class="pill id${st === 'closed' ? ' st-closed' : ''}">${esc(b.id)}</span><span class="pv-bead-st">${esc(
      b.status ? STATUS[st] || st : 'no longer under this epic'
    )}</span>${b.title ? `<span class="pv-bead-title">${esc(b.title)}</span>` : ''}</li>`;
  }

  function prsHtml(g) {
    const intended = g.prs || [];
    const link = (x) =>
      `<a href="${esc(x.url || '#')}" target="_blank" rel="noopener" title="${esc(x.state === 'open' ? 'open, on the merge queue' : 'merged or closed')}">#${esc(x.number)}</a>${
        x.state === 'open' ? ' open' : ''
      }`;
    const rows = intended.map((p) => {
      const pulls = (g.pulls || []).filter((x) => !p.repo || !x.repo || x.repo === p.repo || x.repo.endsWith(`/${p.repo}`));
      const what = p.title || p.intent || p.summary || p.what || '';
      return `<li><span class="pv-repo">${esc(p.repo || g.repo || '—')}</span>${what ? ` ${esc(what)}` : ''}${
        pulls.length ? ` · ${pulls.map(link).join(', ')}` : ''
      }</li>`;
    });
    // A pull request nothing in `prs:` foresaw is still one this group opened.
    for (const pull of g.pulls || []) {
      if (intended.some((p) => !p.repo || !pull.repo || pull.repo === p.repo || pull.repo.endsWith(`/${p.repo}`))) continue;
      rows.push(`<li><span class="pv-repo">${esc(pull.repo || '—')}</span> ${link(pull)}</li>`);
    }
    return rows.length ? `<ul class="pv-prs">${rows.join('')}</ul>` : '<p class="pv-none">No pull request named.</p>';
  }

  /** One group's controls. Only a group that has not started is offered a structural edit. */
  function controlsHtml(g, v) {
    if (g.progress === 'merged') return '';
    const others = v.groups.filter((o) => o.name !== g.name && o.progress === 'planned');
    const idle = g.progress === 'planned';
    const opt = (o) => `<option value="${esc(o.name)}">${esc(o.name)}</option>`;
    const beadOpts = g.beads.filter((b) => b.status !== 'closed').map((b) => `<option value="${esc(b.id)}">${esc(b.id)}</option>`).join('');
    return `<details class="pv-ctl" data-pv-group="${esc(g.name)}"><summary>Change this group</summary>
      <div class="pv-ctl-row">${
        g.held
          ? `<button type="button" class="pv-btn" data-pv-act="release">Release it</button><span class="pv-muted">held — nothing opens until you release it</span>`
          : `<button type="button" class="pv-btn" data-pv-act="hold">Hold it, endorse the rest</button>`
      }</div>
      <div class="pv-ctl-row pv-ctl-col"><label class="pv-label" for="pv-ask-${esc(g.key)}">Ask the planner to change it</label>
        <textarea id="pv-ask-${esc(g.key)}" class="pv-input" rows="2" maxlength="1000" data-pv-ask placeholder="Change the prompt to say…"></textarea>
        <button type="button" class="pv-btn" data-pv-act="ask">Send to the planner</button></div>
      ${
        idle && beadOpts
          ? `<div class="pv-ctl-row"><select class="pv-input" data-pv-bead aria-label="bead">${beadOpts}</select>${
              others.length
                ? `<select class="pv-input" data-pv-to aria-label="move to">${others.map(opt).join('')}</select><button type="button" class="pv-btn" data-pv-act="move">Move</button>`
                : ''
            }<button type="button" class="pv-btn" data-pv-act="drop">Leave out</button></div>`
          : ''
      }
      ${
        idle && others.length
          ? `<div class="pv-ctl-row"><select class="pv-input" data-pv-into aria-label="merge into">${others.map(opt).join('')}</select><button type="button" class="pv-btn" data-pv-act="merge">Merge this into it</button></div>`
          : ''
      }
    </details>`;
  }

  function groupHtml(g, v) {
    const endorsed = g.held
      ? '<span class="pv-tag pv-wait">held by you</span>'
      : g.endorsed === true
      ? '<span class="pv-tag pv-ok">endorsed</span>'
      : g.endorsed === false && g.progress !== 'merged'
      ? '<span class="pv-tag pv-wait">waiting for you</span>'
      : '';
    return `<article class="pv-group pv-at-${esc(g.progress)}">
      <header class="pv-group-head">
        <span class="pv-group-name">${esc(g.name)}</span>
        <span class="pv-group-n">${g.done} of ${g.beads.length} done</span>
        ${endorsed}
      </header>
      ${stripHtml(g.progress)}
      ${g.after?.length ? `<p class="pv-after">after ${g.after.map(esc).join(', ')}</p>` : ''}
      <ul class="pv-beads">${g.beads.map(beadHtml).join('')}</ul>
      <div class="pv-label">Pull requests</div>
      ${prsHtml(g)}
      ${g.files?.length ? `<div class="pv-label">Touches</div><p class="pv-files">${g.files.map(esc).join(', ')}</p>` : ''}
      <details class="pv-prompt"><summary>Prompt <span class="pv-muted">(${plural(g.prompt.length, 'character', 'characters')})</span></summary><pre>${esc(
        g.prompt
      )}</pre></details>
      ${v ? controlsHtml(g, v) : ''}
    </article>`;
  }

  function diffHtml(v) {
    const d = v.diff;
    if (!d) return '';
    const when = d.at ? ` (the plan before was written ${esc(new Date(d.at).toLocaleString())})` : '';
    if (d.same) return `<section class="pv-diff"><div class="pv-label">Revision ${v.revisions}</div><p class="pv-none">Rewritten with no change to any group${when}.</p></section>`;
    const lines = [
      ...d.added.map((n) => `<li class="pv-add">+ ${esc(n)} — new group</li>`),
      ...d.removed.map((n) => `<li class="pv-del">− ${esc(n)} — dropped</li>`),
      ...d.changed.map(
        (c) =>
          `<li class="pv-chg">~ ${esc(c.name)} — ${c.fields.map(esc).join(', ')} changed${c.beadsIn.length ? ` · +${c.beadsIn.map(esc).join(', ')}` : ''}${
            c.beadsOut.length ? ` · −${c.beadsOut.map(esc).join(', ')}` : ''
          }</li>`
      ),
    ];
    return `<section class="pv-diff"><div class="pv-label">Revision ${v.revisions} — what changed${when}</div><ul>${lines.join('')}</ul></section>`;
  }

  /** Endorse and Decline for the whole plan. Decline needs a reason: the planner is told it. */
  function headControlsHtml(v) {
    const live = v.endorsement === 'waiting' || v.endorsement === 'partly' || v.endorsement === 'declined';
    const status = current?.status ? `<p class="pv-status${current.status.error ? ' pv-err' : ''}" role="status">${esc(current.status.text)}</p>` : '';
    if (!live) return status;
    return `<div class="pv-ctl-head">
      ${v.endorsement === 'declined' ? '' : `<button type="button" class="pv-btn pv-btn-go" data-pv-act="endorse">Endorse</button>`}
      <details class="pv-ctl"><summary>Decline…</summary><div class="pv-ctl-row pv-ctl-col">
        <label class="pv-label" for="pv-decline-why">What is wrong with it — the planner is re-opened with this</label>
        <textarea id="pv-decline-why" class="pv-input" rows="3" maxlength="500" data-pv-reason></textarea>
        <button type="button" class="pv-btn" data-pv-act="decline">Decline and re-plan</button></div></details>
    </div>${status}`;
  }

  function asksHtml(v) {
    const lines = [
      ...(v.asks || []).map(
        (a) => `<li>${esc(a.kind === 'decline' ? 'Declined' : a.group ? `“${a.group}”` : 'The plan')}: ${esc(a.ask)}</li>`
      ),
    ];
    const left = v.left?.length ? `<p class="pv-none">Left out of every group, to go on their own: ${v.left.map(esc).join(', ')}</p>` : '';
    if (!lines.length && !left) return '';
    return `<section class="pv-asks">${lines.length ? `<div class="pv-label">Waiting on the planner</div><ul>${lines.join('')}</ul>` : ''}${left}</section>`;
  }

  async function post(route, body) {
    const res = await fetch(route, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-beadcause-token': token },
      body: JSON.stringify(body),
    });
    const out = await res.json().catch(() => ({}));
    return { status: res.status, ok: res.ok, out };
  }

  const DONE = {
    endorse: 'Endorsed — its groups may dispatch.',
    decline: 'Declined — the planner will be re-opened with your reason.',
    hold: 'Held — the other groups are endorsed.',
    release: 'Released — it may dispatch.',
    ask: 'Sent — the planner will be re-opened to revise it.',
    move: 'Moved — the edited plan is endorsed.',
    drop: 'Left out — it will go on its own.',
    merge: 'Merged — the edited plan is endorsed.',
  };

  async function act(button) {
    if (!current?.view?.revision) return;
    const kind = button.dataset.pvAct;
    const box = button.closest('[data-pv-group]');
    const group = box?.dataset.pvGroup || '';
    const base = { workspace: current.ws, epic: current.epic, revision: current.view.revision };
    const val = (sel) => (box || sheet).querySelector(sel)?.value?.trim() || '';
    let route;
    let body;
    if (kind === 'endorse') [route, body] = ['/api/plan/endorse', base];
    else if (kind === 'decline') {
      const reason = sheet.querySelector('[data-pv-reason]')?.value?.trim() || '';
      if (!reason) return say('Say what is wrong with it — the planner is re-opened with your reason.', true);
      [route, body] = ['/api/plan/decline', { ...base, reason }];
    } else if (kind === 'hold' || kind === 'release') [route, body] = ['/api/plan/hold', { ...base, group, release: kind === 'release' }];
    else if (kind === 'ask') {
      const ask = val('[data-pv-ask]');
      if (!ask) return say('Say what the planner should change.', true);
      [route, body] = ['/api/plan/ask', { ...base, group, ask }];
    } else if (kind === 'move') [route, body] = ['/api/plan/adjust', { ...base, ops: [{ op: 'move', bead: val('[data-pv-bead]'), to: val('[data-pv-to]') }] }];
    else if (kind === 'drop') [route, body] = ['/api/plan/adjust', { ...base, ops: [{ op: 'drop', bead: val('[data-pv-bead]') }] }];
    else if (kind === 'merge') [route, body] = ['/api/plan/adjust', { ...base, ops: [{ op: 'merge', groups: [val('[data-pv-into]'), group] }] }];
    else return;
    button.disabled = true;
    try {
      const { status, ok, out } = await post(route, body);
      if (status === 409) say('The plan changed while you were reading it — this is the new one.', true);
      else if (!ok) say(out.error || `${status}`, true);
      else say(DONE[kind]);
    } catch (err) {
      say(`Couldn’t reach beadcause: ${err.message}`, true);
    }
    button.disabled = false;
    await open(current.ws, current.epic, { keepStatus: true });
  }

  function say(text, error = false) {
    if (!current) return;
    current.status = { text, error };
    paint();
  }

  function bodyHtml(v) {
    if (v.error && !v.groups) return `<p class="pv-err">${esc(v.error)}</p>`;
    if (v.missing || (!v.plan && !v.unreadable)) return `<p class="pv-none">No plan has been written on ${esc(v.epic)} yet.</p>`;
    if (!v.plan) return `<p class="pv-err">There is a plan on ${esc(v.epic)}, but it could not be read as one.</p>`;
    const t = v.totals;
    const [cls, said] = ENDORSEMENT[v.endorsement] || ENDORSEMENT.untracked;
    const stages = v.stages.filter((s) => s.length);
    return `
      <section class="pv-head">
        <p class="pv-totals">${plural(t.groups, 'group', 'groups')} · ${plural(t.prs, 'pull request', 'pull requests')} · ${plural(
      t.repos,
      'repo',
      'repos'
    )}${t.repoNames?.length ? ` <span class="pv-muted">(${t.repoNames.map(esc).join(', ')})</span>` : ''} · ${plural(t.beads, 'bead', 'beads')}</p>
        <p class="pv-tag ${cls}">${esc(said)}</p>
        ${v.why ? `<div class="pv-label">Why it is shaped this way</div><p class="pv-why">${esc(v.why)}</p>` : v.prose ? `<p class="pv-prose">${esc(v.prose.split('\n')[0].replace(/\*\*/g, ''))}</p>` : ''}
        ${headControlsHtml(v)}
      </section>
      ${asksHtml(v)}
      ${diffHtml(v)}
      ${stages
        .map(
          (s, i) => `<section class="pv-stage">
        <div class="pv-label">${stages.length > 1 ? `Stage ${i + 1}${i ? ' — waits on the stage before' : ''}` : 'All groups can run at once'}${
            s.length > 1 && stages.length > 1 ? ` · ${s.length} in parallel` : ''
          }</div>
        <div class="pv-lanes">${s.map((gi) => groupHtml(v.groups[gi], v)).join('')}</div>
      </section>`
        )
        .join('')}`;
  }

  function paint() {
    if (!sheet || !current) return;
    const v = current.view;
    sheet.querySelector('.pv-title').textContent = `📋 The plan on ${current.epic}`;
    sheet.querySelector('.pv-body').innerHTML = v ? bodyHtml(v) : `<p class="pv-none">Reading the plan on ${esc(current.epic)}…</p>`;
  }

  function build() {
    if (sheet) return;
    sheet = document.createElement('div');
    sheet.className = 'pv-sheet';
    sheet.hidden = true;
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-modal', 'true');
    sheet.innerHTML = `<div class="pv-top"><button type="button" class="pv-close" data-pv-close><span aria-hidden="true">‹</span> Back</button><span class="pv-title"></span><button type="button" class="pv-refresh" data-pv-refresh aria-label="Read the plan again">↻</button></div><div class="pv-body"></div>`;
    sheet.addEventListener('click', (e) => {
      if (e.target.closest('[data-pv-close]')) close();
      else if (e.target.closest('[data-pv-refresh]') && current) open(current.ws, current.epic);
      else if (e.target.closest('[data-pv-act]')) act(e.target.closest('[data-pv-act]'));
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && sheet && !sheet.hidden) close();
    });
    document.body.appendChild(sheet);
  }

  async function open(ws, epic, { keepStatus = false } = {}) {
    if (!ws || !epic) return;
    build();
    const mine = ++seq;
    const same = current && current.ws === ws && current.epic === epic;
    current = { ws, epic, view: same ? current.view : null, status: same && keepStatus ? current.status : null };
    sheet.setAttribute('aria-label', `the plan on ${epic}`);
    sheet.hidden = false;
    paint();
    try {
      const view = await load(ws, epic);
      if (mine !== seq) return;
      current.view = { epic, ...view };
    } catch (err) {
      if (mine !== seq) return;
      current.view = { epic, error: `Couldn’t read the plan: ${err.message}` };
    }
    paint();
  }

  function close() {
    if (sheet) sheet.hidden = true;
    seq += 1;
  }

  window.beadcause = window.beadcause || {};
  window.beadcause.planView = { open, close, bodyHtml };
})();
