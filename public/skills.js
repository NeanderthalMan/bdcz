/* The skill library, its candidates, and whether anything uses it — bc-dgx7.5.
 *
 * One screen for the whole of the epic's loop: a session ends, an audit agent reads its
 * archive next to the ones before it and files what repeats as a candidate bead, an
 * endorsed candidate ships as a `b7e-<verb>` command, and agents call it instead of doing
 * the work by hand. Everything on the page comes from `/api/skills`, which reads three
 * things that already exist and stores nothing of its own (lib/skills.js).
 *
 * ## What is untracked is the first thing drawn, not the last
 *
 * Four of the six numbers this view was asked for — calls per skill, time to adopt, dead
 * skills, prompt bytes removed — are downstream of one fact the first version of this page
 * had no record of: that a skill was called. bc-dgx7.6 records it now (lib/skillcall.js),
 * so each library row carries its calls, distinct sessions and last call, and dead skills
 * are a list once the log is thirty days old; what is still unmeasured stays drawn. A screen with a candidate list, an audit count and a library on it,
 * and no adoption section at all, is not a screen that is missing something; it is a
 * screen that says adoption is fine. So the lede counts them, the section names each one
 * with why it cannot be measured and which bead would measure it, and no number anywhere
 * else on the page is drawn unless something actually recorded it.
 *
 * The one adoption number that *is* real is the miss — a session that hand-rolled work a
 * shipped command already covers, which the audit agent records on its run rather than
 * filing. It carries a caveat worth stating out loud on the screen whenever the library is
 * empty: then there can be no misses **by construction**, so zero is not evidence of
 * anything until something has shipped. `renderAudit` states it only in that case.
 *
 * ## Every workspace, and no picker
 *
 * The other read-only pages take the space picker's selection. This one does not, and
 * deliberately: the programme is one thing across this Mac — one audit agent, one library,
 * one backlog of candidates — and narrowing it to a space would answer "is the library
 * working *in acme*", which is a question nobody has. The rows carry their workspace and
 * their checkout, so a multi-repo install still reads correctly. `/api/skills` does take
 * `?workspace=` and `?space=` for a caller that wants them.
 *
 * Nothing here writes. A candidate is endorsed on the endorsement queue, which every
 * waiting row links to; the bead itself opens in the graph, which is the one destination
 * that works for a candidate in any of the four states.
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

  const out = document.getElementById('skills');
  const refreshBtn = document.getElementById('skills-refresh');

  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  const state = { data: null, loading: false };

  /** How a candidate's state reads on a chip, and the order the counts are drawn in. */
  const STATES = [
    { id: 'waiting', label: 'waiting on you' },
    { id: 'accepted', label: 'accepted' },
    { id: 'declined', label: 'declined' },
    { id: 'superseded', label: 'superseded' },
  ];

  const plural = (n, one, many) => `${n} ${n === 1 ? one : many || `${one}s`}`;

  /* The bead's title opens `<command> — …`, which is exactly what the pill beside it says.
     Both drawn, the phone spends a line and a half repeating a word; so the pill keeps the
     command and the title drops its own copy. A title somebody rewrote is left alone. */
  const said = (r) =>
    r.command && r.title.startsWith(`${r.command} — `) ? r.title.slice(r.command.length + 3) : r.title;

  /** A date as something a person reads. Absolute past a week — "34 days ago" is not a date. */
  function ago(iso) {
    if (!iso) return '';
    const then = Date.parse(iso);
    if (!Number.isFinite(then)) return '';
    const mins = Math.round((Date.now() - then) / 60000);
    if (mins < 1) return 'just now';
    if (mins < 60) return `${plural(mins, 'minute')} ago`;
    const hours = Math.round(mins / 60);
    if (hours < 24) return `${plural(hours, 'hour')} ago`;
    const days = Math.round(hours / 24);
    if (days <= 7) return `${plural(days, 'day')} ago`;
    return new Date(then).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  }

  /** The bead, wherever it is in its life. `/graph` takes any id in any state. */
  const beadHref = (row) => `/graph?ws=${encodeURIComponent(row.workspace)}&id=${encodeURIComponent(row.id)}`;

  /** Where a held candidate is acted on — the queue, opened on that row. */
  const queueHref = (row) => `/endorse?bead=${encodeURIComponent(`${row.workspace}/${row.id}`)}`;

  /**
   * The state of the loop in one paragraph, with the size of the hole in it.
   *
   * The count of untracked metrics is in the first sentence on purpose. It is the one
   * number that stops the rest of the page being read as the whole picture.
   */
  function renderLede(d) {
    const lib = d.library || [];
    const c = d.candidates?.counts || {};
    const untracked = (d.untracked || []).length;
    const shipped = lib.length
      ? `<strong>${plural(lib.length, 'skill')}</strong> in the library.`
      : '<strong>Nothing has shipped yet</strong> — the library is empty, so every finding is still a candidate.';
    const filed = c.filed
      ? `${plural(c.filed, 'candidate')} filed${c.waiting ? `, <strong>${c.waiting} waiting on you</strong>` : ''}.`
      : 'No candidate has been filed.';
    const ran = d.audit?.runs
      ? `${plural(d.audit.runs, 'audit run')} over ${plural(d.audit.audited || 0, 'archived session')}.`
      : 'The audit agent has not run yet.';
    const u = d.usage;
    const called = !u
      ? ''
      : u.since
        ? ` ${plural(u.total || 0, 'call')} by ${plural(u.sessions || 0, 'session')} recorded since ${esc(ago(u.since))}.`
        : ' No skill call has been recorded yet.';
    const caveat = untracked
      ? `<p class="lede skill-caveat">${plural(untracked, 'number')} below ${
          untracked === 1 ? 'is' : 'are'
        } <strong>not tracked</strong> — they need something the call log does not record.
        They are drawn rather than omitted so this screen cannot be read as the whole picture.</p>`
      : '';
    return `
      <h2 class="section-label">The loop</h2>
      <p class="lede">${shipped} ${filed} ${ran}${called}</p>
      ${caveat}`;
  }

  /**
   * The library. When it is empty — a checkout with no `b7e-` commands of its own — that
   * gets a sentence rather than a blank, because an empty list under a heading reads as a
   * failed fetch.
   */
  function renderLibrary(d) {
    const lib = d.library || [];
    if (!lib.length) {
      return `<h2 class="section-label">The library</h2>
        <div class="empty"><strong>No <code>b7e-</code> command exists yet.</strong>
          A skill is an executable in <code>bin/</code>, registered in both bin maps, tested and
          documented — bc-dgx7.2 is that definition. Until one lands here there is nothing to
          adopt, which is why the misses below are zero by construction rather than by
          measurement.</div>`;
    }
    const rows = lib
      .map(
        (s) => `<div class="skill-row">
          <span class="skill-top">
            <span class="pill id">${esc(s.command)}</span>
            <span class="skill-meta">${esc(s.where.join(', '))}</span>
          </span>
          <span class="skill-meta">${
            s.candidate
              ? `proposed by <a href="/graph?ws=${encodeURIComponent(s.candidate.workspace)}&id=${encodeURIComponent(
                  s.candidate.id
                )}">${esc(s.candidate.id)}</a>`
              : 'no candidate bead names it — written by hand rather than through the pipeline'
          }</span>
          <span class="skill-meta skill-usage">${esc(usageLine(s.usage))}</span>
          ${s.shippedAt ? `<span class="skill-meta">${esc(adoptLine(s))}</span>` : ''}
        </div>`
      )
      .join('');
    return `<h2 class="section-label">The library</h2>${renderDead(d)}<div class="skill-list">${rows}</div>`;
  }

  /** When a command reached main, and how long until somebody other than its builder called it. */
  function adoptLine(s) {
    const shipped = `merged ${String(s.shippedAt).slice(0, 10)}`;
    const a = s.adoption || {};
    if (a.adoptDays != null) return `${shipped} · first called by another session after ${a.adoptDays} day(s)`;
    if (!a.covered) return `${shipped} · before the call log began, so its time to adopt is not known`;
    return `${shipped} · not yet called by a session that did not build it`;
  }

  /** One command's calls, distinct sessions and last call, off the call log. */
  function usageLine(u) {
    if (!u || !u.calls) return 'no call recorded';
    return `${plural(u.calls, 'call')} · ${plural(u.sessions || 0, 'session')} · last ${ago(u.lastAt)}`;
  }

  /**
   * Dead skills — no call in thirty days, said only once the log is that old. Before then
   * a command with no calls is one the log has not been running long enough to see.
   */
  function renderDead(d) {
    const u = d.usage;
    if (!u) return '';
    if (!u.since) return '<p class="lede skill-caveat">No call recorded yet, so no skill can be called dead.</p>';
    if (!u.deadReady) {
      return `<p class="lede skill-caveat">Dead skills need ${u.deadDays} days of calls on record; recording began ${esc(
        ago(u.since)
      )}.</p>`;
    }
    if (!u.dead.length) return `<p class="lede">No dead skills — every one was called in the last ${u.deadDays} days.</p>`;
    return `<p class="lede"><strong>${plural(u.dead.length, 'dead skill')}</strong> — no call in ${u.deadDays} days: ${esc(
      u.dead.join(', ')
    )}.</p>`;
  }

  /** The four counts as chips, then every candidate newest first. */
  function renderCandidates(d) {
    const rows = d.candidates?.rows || [];
    const counts = d.candidates?.counts || {};
    const chips = STATES.map(
      (s) => `<span class="skill-chip is-${s.id}">${counts[s.id] || 0} ${esc(s.label)}</span>`
    ).join('');
    if (!rows.length) {
      return `<h2 class="section-label">Candidates</h2>
        <div class="empty"><strong>Nothing filed yet.</strong>
          The audit agent files a candidate when the same hand-rolled shape turns up in
          ${d.audit?.minSessions || 3} sessions or more. ${
            d.audit?.runs
              ? 'It has run and found nothing worth a command.'
              : 'It has not run yet — see the agent below.'
          }</div>`;
    }
    /* The row is a `<div>` and the *title* is the link, rather than the whole row being
       one. A waiting candidate has two places worth going — the bead, and the queue where
       it is taken off hold — and a link inside a link is not markup a browser owes us
       anything for, so the row that has two destinations cannot be one of them itself. */
    const list = rows
      .map((r) => {
        const state = STATES.find((s) => s.id === r.state);
        const why = r.state === 'superseded' && r.supersededBy ? ` by ${esc(r.supersededBy)}` : '';
        const reason = r.closeReason ? `<span class="skill-meta">${esc(r.closeReason)}</span>` : '';
        return `<div class="skill-row">
          <span class="skill-top">
            ${r.command ? `<span class="pill id">${esc(r.command)}</span>` : ''}
            <span class="skill-chip is-${esc(r.state)}">${esc(state?.label || r.state)}${why}</span>
          </span>
          <a class="skill-title skill-open" href="${esc(beadHref(r))}">${esc(said(r))}</a>
          ${reason}
          <span class="skill-meta">${esc(r.id)} · ${esc(r.workspace)} · filed ${esc(ago(r.at))}${
            r.state === 'waiting' ? ` · <a class="skill-act" href="${esc(queueHref(r))}">endorse it</a>` : ''
          }</span>
        </div>`;
      })
      .join('');
    const waiting = rows.find((r) => r.state === 'waiting');
    const queue = waiting
      ? `<p class="lede">${
          counts.waiting === 1 ? 'One is' : `${counts.waiting} are`
        } held for endorsement — <a class="skill-act" href="${esc(
          queueHref(waiting)
        )}">the queue</a> is where they are taken off hold.</p>`
      : '';
    return `<h2 class="section-label">Candidates</h2>
      <div class="skill-chips">${chips}</div>
      ${queue}
      <div class="skill-list">${list}</div>`;
  }

  /* The weekly outcome rollup — bc-ip8t0.3, lib/outcomes.js. One row per metric: a line
     over the last WEEKS weeks with a break wherever a week was not covered (a gap is not
     a zero), the latest covered value, and that week's split by model and by tier. The
     definitions come from the payload, so the page and the rollup cannot disagree. */
  const WEEKS = 12;
  const pct = (v) => `${Math.round(v * 100)}%`;
  const num = (v, places = 1) => (Math.abs(v) >= 100 ? String(Math.round(v)) : String(Math.round(v * 10 ** places) / 10 ** places));
  const tokensFmt = (v) => (v >= 1e6 ? `${num(v / 1e6)}M` : v >= 1e3 ? `${num(v / 1e3)}k` : String(Math.round(v)));
  const hoursFmt = (v) => (v >= 48 ? `${num(v / 24)}d` : `${num(v)}h`);
  const METRICS = [
    { id: 'deliveries', label: 'Deliveries', get: (c) => c.deliveries, fmt: (v) => String(v), better: 'up' },
    { id: 'handbackRate', label: 'Handback rate', get: (c) => c.handbackRate, fmt: pct, better: 'down' },
    { id: 'declineRate', label: 'Declined pull requests', get: (c) => c.declineRate, fmt: pct, better: 'down' },
    { id: 'attemptsPerMergedBead', label: 'Attempts per merged bead', get: (c) => c.attemptsPerMergedBead, fmt: (v) => num(v, 2), better: 'down' },
    { id: 'firstPassRate', label: 'First-pass merges', get: (c) => c.firstPassRate, fmt: pct, better: 'up' },
    { id: 'readyToMerge', label: 'Open to merge, median', get: (c) => c.readyToMerge?.medianHours, fmt: hoursFmt, better: 'down', def: 'readyToMerge' },
    { id: 'readyToMergeP90', label: 'Open to merge, p90', get: (c) => c.readyToMerge?.p90Hours, fmt: hoursFmt, better: 'down', def: 'readyToMerge' },
    { id: 'questionsPerBead', label: 'Questions per bead', get: (c) => c.questionsPerBead, fmt: (v) => num(v, 2), better: 'down' },
    { id: 'retiredAtCap', label: 'Retired at the attempt cap', get: (c) => c.retiredAtCap, fmt: (v) => String(v), better: 'down' },
    { id: 'tokensPerMergedBead', label: 'Tokens per merged bead', get: (c) => c.tokensPerMergedBead, fmt: tokensFmt, better: 'down' },
    { id: 'falseRedRate', label: 'False reds', get: (c) => c.falseRedRate, fmt: pct, better: 'down' },
  ];

  /** A line over the weeks, broken at every null — drawn as separate runs, never bridged. */
  function sparkline(values) {
    const W = 120;
    const H = 28;
    const pad = 3;
    const ok = values.filter((v) => v != null && Number.isFinite(v));
    if (!ok.length) return `<svg class="outcome-spark" viewBox="0 0 ${W} ${H}" aria-hidden="true"></svg>`;
    const lo = Math.min(...ok);
    const hi = Math.max(...ok);
    const x = (i) => pad + (values.length > 1 ? (i * (W - 2 * pad)) / (values.length - 1) : (W - 2 * pad) / 2);
    const y = (v) => (hi === lo ? H / 2 : H - pad - ((v - lo) * (H - 2 * pad)) / (hi - lo));
    const runs = [];
    let cur = [];
    values.forEach((v, i) => {
      if (v == null || !Number.isFinite(v)) {
        if (cur.length) runs.push(cur);
        cur = [];
      } else cur.push(`${x(i).toFixed(1)},${y(v).toFixed(1)}`);
    });
    if (cur.length) runs.push(cur);
    const lines = runs.map((r) => (r.length > 1 ? `<polyline points="${r.join(' ')}"/>` : '')).join('');
    const dots = values
      .map((v, i) => (v == null || !Number.isFinite(v) ? '' : `<circle cx="${x(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="1.6"/>`))
      .join('');
    const gaps = values
      .map((v, i) => (v == null ? `<line class="outcome-gap" x1="${x(i).toFixed(1)}" x2="${x(i).toFixed(1)}" y1="${pad}" y2="${H - pad}"/>` : ''))
      .join('');
    return `<svg class="outcome-spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">${gaps}${lines}${dots}</svg>`;
  }

  function splitLine(m, week) {
    const part = (by) =>
      Object.entries(by || {})
        .map(([name, c]) => [name, m.get(c)])
        .filter(([, v]) => v != null && Number.isFinite(v))
        .map(([name, v]) => `${esc(name)} ${esc(m.fmt(v))}`)
        .join(' · ');
    const models = part(week.byModel);
    const tiers = part(week.byTier);
    return [models && `by model: ${models}`, tiers && `by tier: ${tiers}`].filter(Boolean).join('<br>');
  }

  function renderOutcome(o) {
    const d = o.data;
    const weeks = (d.weeks || []).slice(-WEEKS);
    if (!weeks.length) return '';
    const rows = METRICS.map((m) => {
      const values = weeks.map((w) => (w.gap ? null : m.get(w.total ?? {}) ?? null));
      const at = [...weeks.keys()].reverse().find((i) => values[i] != null);
      const latest = at == null ? null : weeks[at];
      const value = at == null ? '—' : m.fmt(values[at]);
      const def = d.definitions?.[m.def || m.id] || '';
      return `<div class="skill-row outcome-row">
        <span class="skill-top"><span class="skill-title">${esc(m.label)}</span>
          <span class="outcome-value">${esc(value)}</span></span>
        ${sparkline(values)}
        <span class="skill-meta">${latest ? (latest === weeks[weeks.length - 1] ? `this week so far (from ${esc(latest.week)})` : `week of ${esc(latest.week)}`) : 'no week covers this yet'}${
          latest ? ` · ${m.better === 'up' ? 'higher' : 'lower'} is better` : ''
        }</span>
        ${latest ? `<span class="skill-meta">${splitLine(m, latest)}</span>` : ''}
        ${def ? `<span class="skill-meta skill-caveat">${esc(def)}</span>` : ''}
      </div>`;
    }).join('');
    const src = d.sources || {};
    const cover = ['sessions', 'prs', 'beads']
      .map((k) => {
        const s = src[k];
        const name = { sessions: 'session archive', prs: 'pull requests', beads: 'tracker' }[k];
        return s && s.from ? `${name} from ${esc(String(s.from).slice(0, 10))} (${s.n})` : `${name}: unreadable`;
      })
      .join(' · ');
    const gaps = weeks.filter((w) => w.missing?.length).length;
    return `<h2 class="section-label">Outcomes · ${esc(o.workspace)}</h2>
      <p class="lede">Week by week, the last ${plural(weeks.length, 'week')}. A break in a line is a week
        a source did not cover — not a week where nothing happened${
          gaps ? ` (${plural(gaps, 'week')} here miss at least one source)` : ''
        }. Computed ${esc(ago(d.computedAt))}.</p>
      <p class="lede skill-caveat">${cover}</p>
      <div class="skill-list">${rows}</div>`;
  }

  /**
   * bc-ip8t0.16 — the effectiveness checks the rollup carries: per shipped candidate
   * command, its first window's calls against the sessions still seen doing it by hand,
   * and the cost of a session either side of the merge.
   */
  function renderEffect(o) {
    const k = o.data?.skills;
    if (!k) return '';
    if (k.problem && !k.checks) return `<p class="lede skill-caveat">Skill checks: ${esc(k.problem)}</p>`;
    const checks = k.checks || [];
    const next = (k.adoption || []).filter((a) => !a.checked && a.dueAt).map((a) => a.dueAt).sort()[0];
    const s = k.summary || {};
    const v = s.verdicts || {};
    const pair = (p, fmt) => (p?.n ? `${fmt(p.before)} before, ${fmt(p.after)} after (median over ${plural(p.n, 'check')})` : 'not enough sessions either side yet');
    const head = checks.length
      ? `<p class="lede">${plural(checks.length, 'command')} checked ${k.checkAfterDays} days after merging:
          ${v.adopted || 0} adopted, ${v['still-by-hand'] || 0} still done by hand, ${v.unused || 0} unused.</p>
        <p class="lede skill-caveat">Tokens per session: ${esc(pair(s.tokens, tokensFmt))}. Prompt bytes: ${esc(
          pair(s.promptBytes, (n) => `${tokensFmt(n)}B`)
        )}.</p>`
      : `<p class="lede skill-caveat">No command has been checked yet${next ? ` — the first comes due ${esc(String(next).slice(0, 10))}` : ''}.
          A check counts the first ${k.checkAfterDays} days the call log covers after a command merges.</p>`;
    const rows = checks
      .slice(-12)
      .reverse()
      .map(
        (c) => `<div class="skill-row">
          <span class="skill-top"><span class="pill id">${esc(c.command)}</span>
            <span class="skill-chip is-${esc(c.verdict)}">${esc(c.verdict.replace(/-/g, ' '))}</span></span>
          <span class="skill-meta">${plural(c.calls, 'call')} by ${plural(c.callSessions, 'session')} · ${plural(
            c.byHand,
            'miss'
          )} citing ${plural(c.byHandSessions, 'session')} · ${esc(String(c.windowStart).slice(0, 10))} to ${esc(
            String(c.windowEnd).slice(0, 10)
          )}${c.late ? ' (from when the call log began)' : ''}</span>
          <span class="skill-meta skill-caveat">${esc(k.verdicts?.[c.verdict] || '')}</span>
        </div>`
      )
      .join('');
    return `<h2 class="section-label">Did the commands work · ${esc(o.workspace)}</h2>${head}${
      rows ? `<div class="skill-list">${rows}</div>` : ''
    }`;
  }

  /**
   * bc-ip8t0.21 — the flake sweep the rollup carries: the suites with the worst false-red
   * rate over its window, and the bead each one over the line was filed as.
   */
  function renderFlakes(o) {
    const f = o.data?.flakes;
    if (!f) return '';
    if (f.problem) return `<p class="lede skill-caveat">Flake sweep: ${esc(f.problem)}</p>`;
    const src = f.sources || {};
    const cover = [
      src.gate ? `${plural(src.gate.runs, 'gate run')}` : 'gate records: unreadable',
      src.ci ? `${plural(src.ci.runs, 'CI run')}` : 'CI: unreadable',
    ].join(' · ');
    const list = (f.suites || []).filter((r) => r.falseReds > 0).slice(0, 8);
    const flagged = new Map((f.flagged || []).map((r) => [r.suite, r]));
    const rows = list
      .map((r) => {
        const bead = flagged.get(r.suite)?.bead;
        return `<div class="skill-row">
          <span class="skill-top"><span class="skill-title flake-suite">${esc(r.suite)}</span>
            <span class="outcome-value">${esc(pct(r.falseRedRate || 0))}</span></span>
          <span class="skill-meta">${plural(r.falseReds, 'false red')} and ${plural(r.fails, 'first-attempt failure')} in ${plural(
            r.runs,
            'run'
          )}${bead ? ` · <span class="pill id flake-bead">${esc(bead)}</span>` : flagged.has(r.suite) ? ' · over the line, not filed yet' : ''}</span>
        </div>`;
      })
      .join('');
    return `<h2 class="section-label">Flaky suites · ${esc(o.workspace)}</h2>
      <p class="lede">Suites that failed and then passed their solo retry, over the last ${esc(f.windowDays)} days.
        One at or over ${esc(pct(f.threshold || 0))} with at least ${esc(f.minFalseReds)} false reds gets a bead.</p>
      <p class="lede skill-caveat">${esc(cover)}</p>
      ${rows ? `<div class="skill-list">${rows}</div>` : '<div class="empty">No false reds in the window.</div>'}`;
  }

  /**
   * bc-ip8t0.18 — incident coverage the rollup carries (lib/incidentsweep.js): of the
   * incidents that owe each kind of follow-up, how many have it.
   */
  function renderIncidents(o) {
    const k = o.data?.incidents;
    if (!k) return '';
    if (k.problem) return `<p class="lede skill-caveat">Incident coverage: ${esc(k.problem)}</p>`;
    const defs = k.definitions || {};
    const row = (label, part, extra, def) => `<div class="skill-row">
        <span class="skill-top"><span class="pill id">${esc(label)}</span>
          <span class="skill-meta">${part.owed ? `${part.done ?? part.filed} of ${part.owed} · ${pct(part.rate || 0)}` : 'none owed'}${extra ? ` · ${esc(extra)}` : ''}</span></span>
        <span class="skill-meta skill-caveat">${esc(def || '')}</span>
      </div>`;
    const check = k.effectivenessCheck || {};
    return `<h2 class="section-label">Incident follow-up · ${esc(o.workspace)}</h2>
      <p class="lede">${plural(k.incidents || 0, 'incident')}: ${k.withReview || 0} with a review,
        ${k.withCorrectiveAction || 0} with a corrective action, ${k.withCheck || 0} with an effectiveness check.</p>
      <div class="skill-list">
        ${row('Post-incident review', k.review || {}, k.review?.waived ? `${k.review.waived} waived` : '', defs.review)}
        ${row('Corrective action', k.correctiveAction || {}, '', defs.correctiveAction)}
        ${row('Effectiveness check', { owed: check.owed, filed: check.filed, rate: check.rate }, check.owed ? `${check.done || 0} answered` : '', defs.effectivenessCheck)}
      </div>`;
  }

  function renderOutcomes(d) {
    const list = d.outcomes || [];
    if (!list.length)
      return `<h2 class="section-label">Outcomes</h2>
        <div class="empty">No weekly rollup stored yet. The daemon computes one per workspace
          every six hours (lib/outcomes.js); it appears here after its first pass.</div>`;
    return list.map((o) => renderOutcome(o) + renderFlakes(o) + renderEffect(o) + renderIncidents(o)).join('');
  }

  /** What the audit agent has actually done, and the misses — the one real adoption number. */
  function renderAudit(d) {
    const a = d.audit || {};
    const misses = a.misses || [];
    const checkouts = (d.checkouts || []).filter((c) => c.runs || c.library.length || c.problem);
    const missLine = misses.length
      ? `<p class="lede">${plural(misses.length, 'miss')} recorded — a session that did by hand
          what a shipped command already covers. ${esc(
            misses
              .slice(0, 4)
              .map((m) => `${m.slug || m.existing || 'unnamed'} (${m.key})`)
              .join(', ')
          )}</p>`
      : `<p class="lede skill-caveat">No misses recorded${
          (d.library || []).length ? '' : ', and with an empty library there can be none — a miss is a command that existed and went unused'
        }.</p>`;
    const where = checkouts.length
      ? `<div class="skill-list">${checkouts
          .map(
            (c) => `<div class="skill-row">
              <span class="skill-top"><span class="pill id">${esc(c.key)}</span>
                <span class="skill-meta">${
                  c.problem
                    ? esc(c.problem)
                    : `${plural(c.runs, 'run')} · ${plural(c.audited, 'session')} read · ${plural(
                        c.library.length,
                        'skill'
                      )}`
                }</span></span>
            </div>`
          )
          .join('')}</div>`
      : '';
    return `<h2 class="section-label">The audit agent</h2>
      <p class="lede">${
        a.enabled ? 'Switched on' : '<strong>Switched off</strong>'
      }. It runs when ${plural(a.every || 0, 'session')} have ended unread, no more often than
        every ${plural(a.cooldownMinutes || 0, 'minute')}, and reads up to
        ${plural(a.max || 0, 'archive')} at a time. A finding has to be visible in
        ${plural(a.minSessions || 0, 'session')} to be filed.</p>
      <p class="lede">${plural(a.runs || 0, 'run')} so far, ${plural(
        a.audited || 0,
        'session archive'
      )} read${a.lastAt ? `, most recently ${esc(ago(a.lastAt))}` : ' — it has not run yet'}.</p>
      ${missLine}
      ${where}`;
  }

  /** What nothing records, said out loud, with the bead that would record it. */
  function renderUntracked(d) {
    if (!(d.untracked || []).length) return '';
    const rows = (d.untracked || [])
      .map(
        (u) => `<div class="skill-row is-untracked">
          <span class="skill-top">
            <span class="skill-chip is-untracked">not tracked</span>
            <span class="skill-meta">${esc(u.owed)}</span>
          </span>
          <span class="skill-title">${esc(u.metric)}</span>
          <span class="skill-meta">${esc(u.why)}</span>
        </div>`
      )
      .join('');
    return `<h2 class="section-label">Not tracked</h2>
      <p class="lede">Each of these needs something nothing records yet. They are here so the
        numbers above are read for what they are.</p>
      <div class="skill-list">${rows}</div>`;
  }

  function renderErrors(d) {
    if (!d.errors?.length) return '';
    return `<h2 class="section-label">Could not read</h2>
      <div class="skill-list">${d.errors
        .map((e) => `<div class="skill-row is-untracked"><span class="skill-meta">${esc(e)}</span></div>`)
        .join('')}</div>`;
  }

  function render() {
    const d = state.data;
    if (!d) {
      out.innerHTML = '<div class="empty">Reading the library…</div>';
      return;
    }
    out.innerHTML =
      renderLede(d) + renderOutcomes(d) + renderLibrary(d) + renderCandidates(d) + renderAudit(d) + renderUntracked(d) + renderErrors(d);
  }

  async function load(refresh) {
    if (state.loading) return;
    state.loading = true;
    try {
      const res = await fetch(`/api/skills${refresh ? '?refresh=1' : ''}`, {
        headers: { 'x-beadcause-token': token },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      state.data = await res.json();
    } catch (err) {
      out.innerHTML = `<div class="empty"><strong>Could not read the library.</strong>${esc(err.message)}</div>`;
      return;
    } finally {
      state.loading = false;
    }
    render();
  }

  refreshBtn?.addEventListener('click', () => load(true));

  if (!token && localStorage.getItem('beadcause.signedIn') !== '1') {
    out.innerHTML = `<div class="empty"><strong>This device is not paired.</strong>Open the inbox first — it is where a token is set.</div>`;
  } else {
    load(false);
  }
})();
