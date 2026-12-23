/*
  The Settings screen (bc-qzng7.1) — which began as the selected space's settings, as a
  view of its own (bc-khoe.10).

  Since bc-qzng7.1 this pane is a grouped list of pages — This space, Advocate, Repos in
  this space, Notifications, This machine, Pair a device, All settings, Reference — each at
  `#config?p=<page>`. "The Settings screen" further down says why it is shaped that way;
  everything from here to there is the history of the This space page, which is still
  `spaceHtml` and still the bulk of the file.

  ## Why it is a page and not a chip

  These controls have moved twice. They were the first card on the advocate console, above
  the advocates that page is named for — eleven switches and a row per repo, which put the
  first advocate below the fold of a phone. bc-me2b took them off that roster and gave them
  a `Config` chip on the same page, which fixed the fold and left the harder half in place:
  they were still *inside* the console, reachable only from the page you open to see what
  is running this minute, and only by knowing that a second row of chips on that one page
  meant something different from the row of pills above it.

  So they are a pill on the row now, like every other place in the app. What that buys is
  not the tap it saves — it is that "what this space *is*" and "what this space is
  *doing*" stop being two modes of one screen. The console is the second, and it is a
  screen you watch; this is the first, and it is a screen you visit about once a month
  because you already know something is set wrong.

  ## What it costs, and what it does not

  Nothing here sweeps. `/api/space` is a read of the daemon's own config object — no `bd`,
  no `gh`, no disk — where the console's payload is two `bd` calls per workspace. That is
  the whole reason this can be a page without being an expensive one: it was already the
  cheapest thing the console fetched, and it is the only thing this document asks for.

  It follows no event stream, for the reason public/history.js follows none. The one
  request it makes carries the space picker's current selection (`?space=`), so there is no
  constant path for public/warm.js to fill and no first frame to arrive early — and the
  settings themselves are changed from here or from the config file, neither of which a
  wake would tell it about sooner than the ⟳ in the bar. What it does listen to is the
  picker: a different space is a different config, and that is a fetch rather than a
  repaint.

  ## The observer

  A second instance that only watches may read these and may not write them: its `cfg` is
  the acting daemon's config file, so a press here would change what that *other* process
  does at its next restart and nothing at all about what it is doing now. `POST /api/space`
  refuses it either way; the controls are drawn disabled so the refusal is not something
  you find out by pressing. The flag rides on `GET /api/space` beside the settings, which
  is the bargain `/api/prs` already makes — one boolean on a payload the page was fetching
  anyway, rather than a second request for one bit.
*/
(() => {
  /** The view id this file draws, in public/hashroute.js's vocabulary. */
  const VIEW = 'config';

  const panes = (window.beadcause && window.beadcause.panes) || null;
  const route = (window.beadcause && window.beadcause.route) || null;

  /**
   * Is this the shell's Config pane, or the `/config` (also `/settings`,
   * `/config.html`) document it also still is?
   *
   * Asked of the document rather than of a flag, and asked of `panes` rather than of
   * the path, for the reason public/montabs.js gives: the nine pages that are not
   * the shell have no `window.beadcause.panes` at all, and a pane still marked
   * `data-pending` answers `has()` false — which was this container's own state until
   * bc-khoe.60 filled it.
   */
  const inShell = Boolean(panes && typeof panes.has === 'function' && panes.has(VIEW) && route);

  /* The pairing token, picked out of `?t=` once and kept — the same pickup every page in
     the app does, and the reason a link in a notification works on a phone that has never
     scanned the QR.

     Skipped in the shell: public/accountbar.js has already read `?t=` into localStorage
     by the time this script runs — it loads first and does not strip the query, "the
     page's own pickup will complain if it matters" — and public/app.js's `bootToken` is
     the shell's own page and the one that does the stripping. A second strip here would
     race it for nothing: this script parses on every load of the shell, not only one
     that lands on Config, so an unconditional strip would take `?t=` off a link that
     opened a *different* pane before that pane's own script (or app.js) had a turn to
     want it. */
  const token = inShell
    ? localStorage.getItem('beadcause.token') || ''
    : (() => {
        const fromUrl = new URLSearchParams(location.search).get('t');
        if (fromUrl) {
          localStorage.setItem('beadcause.token', fromUrl);
          history.replaceState(null, '', location.pathname + location.hash);
        }
        return localStorage.getItem('beadcause.token') || '';
      })();

  const out = document.getElementById('space');
  /* `cfg-observing` rather than the `observing` this page used before bc-khoe.60 — see
     the id's own comment in public/config.html and public/index.html. One id across
     both documents, so this lookup does not need to ask which one it is in. */
  const observing = document.getElementById('cfg-observing');

  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  const state = {
    /** The selected space's own configuration — see `/api/space` and `spaceHtml`. */
    space: null,
    /** Why there is no card, when there is none: the synthetic `Other` group is a 404. */
    spaceError: null,
    /** What the last write said, kept on the card until the next one. */
    spaceSaid: null, // { text, bad }
    /** The Slack channel mid-type, held here rather than in the DOM — see `onInput`. */
    slackDraft: null, // { space, text }
    /** Is this instance one that only watches? Off `/api/space`. */
    observing: false,
    /* There was an `open` set here — which of the card's two folding panels were
       unfolded, kept under the console's `beadcause.mon.open`. The panels became pages of
       the Settings screen (bc-qzng7.1), so there is nothing left to fold. */
  };

  async function api(path, opts = {}) {
    const res = await fetch(path, {
      ...opts,
      headers: {
        'x-beadcause-token': token,
        ...(opts.body ? { 'content-type': 'application/json' } : {}),
        ...(opts.headers || {}),
      },
    });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
    return res.json();
  }

  /* ------------------------------------------------------- the space's own settings

     The whole of what this page is, and it was one card on the advocate console until
     bc-khoe.10 — unchanged in every respect except which document draws it.

     Every one of these already existed and every one of them was a config hand-edit:
     `quietHours`, `quietDays`, `ntfyDetail` and `autoDispatch` have been read out of
     lib/spaces.js since spaces were invented, `autoMerge`/`requireApproval` joined them
     with the per-space PR policy, `autoEndorse` — whether a bead an agent filed here
     may be worked before you have read it — joined them after that, and `autoShip` joined
     them with the release queue that deploys a merge without being tapped. Editing them
     meant opening
     `~/.config/beadcause/config.json` on the Mac — which is exactly the wrong place, because
     the moment you know a setting is wrong is the moment you are looking at what it
     did, on a phone, at the weekend.

     Three shapes of control, and the difference between them is the shape of the
     answer, not a style choice:

     - **Muted** is two-state. There is no global "mute everything" behind it, so
       "not set" and "off" are the same thing and a third button would be a lie.
     - **The seven with a global behind them** are three-state — On, Off, *Inherit* —
       because `prPolicyFor` is explicit that a space may override the global in either
       direction, so "off" and "following the default, which is off" are different
       answers that must survive the default changing under them. The Inherit button
       says what it currently resolves to rather than the word alone. `autoEndorse` is
       one of them and its global default is `off` rather than on, which is the whole
       reason Inherit names what it resolves to instead of saying "Inherit".
     - **Quiet hours and quiet days** are a pair of times and a row of days, each
       clearable, because "no quiet hours" is a state you have to be able to get back
       to and deleting the key is the only way there.
     - **The Slack channel** is the only one you type, and it has three answers rather
       than two: a channel id, *Never* — which stores an empty string and means this
       space stays out of Slack however the global is set — and *Inherit*. Never and
       Inherit look identical on the day you press them and come apart the day
       `slack.channel` changes, which is the whole reason both buttons are there.
  */

  /** The name of the space this page is about, or null when nothing is narrowed to one. */
  const spaceName = () => {
    const f = window.beadcause?.space?.filter;
    return f && f.space && f.space !== 'all' ? f.space : null;
  };

  /**
   * The one repo the picker is pinned to, or null when the whole space is selected.
   *
   * The picker has two levels and the settings card only ever read the coarse one: pick
   * `beadcause` and it stores `{space: 'Personal', workspace: 'beadcause'}`, the card
   * asked `spaceName()` for the space, and what it drew was Personal — every setting of
   * it, and a row for each of its repos. The settings are
   * genuinely the space's and stay whole. The rows are not: you narrowed to one repo,
   * and a panel headed "what each repo resolves to" listing three you did not pick is
   * the console answering a question about somebody else's config (bc-me2b).
   *
   * Deliberately not `inSpace`, which is the *row* filter the advocate console narrows its
   * lists by. That one resolves a name through `spaceOf`, and a name in `d.missing` is by
   * definition not a configured workspace — so `spaceOf` calls it 'Other' and `inSpace`
   * would drop the drift warning off a card that is narrowed to nothing but a space. The
   * question here is only ever "is the picker pinned to a repo", so it is asked directly.
   */
  const onlyRepo = () => {
    const f = window.beadcause?.space?.filter;
    return f && f.workspace && f.workspace !== 'all' ? f.workspace : null;
  };

  const DAYS = [
    ['mon', 'M'],
    ['tue', 'T'],
    ['wed', 'W'],
    ['thu', 'T'],
    ['fri', 'F'],
    ['sat', 'S'],
    ['sun', 'S'],
  ];

  /** `true` → "on". The word a control is set to, and the word Inherit resolves to. */
  const onOff = (v) => (v ? 'on' : 'off');

  /**
   * One three-state row: On, Off, and Inherit — which names what it inherits *to*.
   *
   * `data-value` travels as a string because a data attribute is one; `saveSpace`
   * turns `"null"` back into the JSON null that means "clear this key", which is the
   * one value the server reads as "go back to the global".
   */
  function tri(field, label, help, value, inherited) {
    const btn = (v, text, title) =>
      `<button class="adv-btn${value === v ? ' on' : ''}" data-space-set="${esc(field)}" data-value="${esc(
        String(v)
      )}" title="${esc(title)}">${esc(text)}</button>`;
    return `<div class="space-row">
      <div class="space-row-head">
        <span class="space-what">${esc(label)}</span>
        <span class="space-state ${value === null ? 'dim' : value ? 'live' : 'held'}">${
          value === null ? `inherited · ${esc(onOff(inherited))}` : esc(onOff(value))
        }</span>
      </div>
      <p class="space-help">${esc(help)}</p>
      <div class="space-btns">
        ${btn(true, 'On', `${label} — on for this group, whatever the global says`)}
        ${btn(false, 'Off', `${label} — off for this group, whatever the global says`)}
        ${btn(null, `Inherit (${onOff(inherited)})`, `Follow the global default, which is currently ${onOff(inherited)}`)}
      </div>
    </div>`;
  }

  /**
   * The five settings a repo row may answer for itself, in the order they happen to
   * work: a filing arrives, a pull request merges, your approval gates that merge, an
   * agent's review gates it too, the merge deploys. Reading down a row is reading the
   * life of one piece of work.
   *
   * `on`/`off` are the sentences the *buttons* promise, so each one says what pressing
   * it does to this repo rather than naming the field again — a title reading
   * "autoShip — on" tells you nothing you could not see.
   *
   * The keys are `WORKSPACE_SETTINGS` in lib/spaces.js and the server refuses anything
   * else, so a typo here is a 400 rather than a setting silently written nowhere.
   */
  const REPO_SETTINGS = [
    {
      key: 'autoEndorse',
      what: 'Beads agents file here',
      on: 'files arrive endorsed, whatever the group says',
      off: 'files stay held for a tap, whatever the group says',
    },
    {
      key: 'autoMerge',
      what: 'Workers merge their own work',
      on: 'a worker merges its own pull request once the checks are green',
      off: 'every delivery hands you the pull request instead',
    },
    {
      key: 'requireApproval',
      what: 'An approving review first',
      // Only bites while the row above it is on: with auto-merge off every delivery is
      // already a question, and answering it *is* the approval. Said on the row rather
      // than hiding the buttons — the answer is still stored, and it is the one that
      // applies the moment auto-merge goes back on.
      moot: (r) => !r.autoMerge,
      on: 'green checks are not enough — the pull request needs an approving review',
      off: 'green checks are enough',
    },
    {
      key: 'reviewRequired',
      what: 'An agent reviews it first',
      // Moot for the same reason the row above it is: with auto-merge off the pull
      // request is already a question in your hand, and a review loop in front of a
      // decision you are going to make yourself is a round trip nobody asked for.
      moot: (r) => !r.autoMerge,
      on: 'nothing merges until the ReviewAdvocate has read the diff and approved it',
      off: 'the merge queue merges without anything reading the diff',
    },
    {
      key: 'autoShip',
      what: 'Merges ship themselves',
      on: 'a merge runs this repo’s deploy without waiting for Ship',
      off: 'a merge waits for the Ship button',
    },
    {
      // Moot with auto-merge off for the two rows above's reason and one of its own: with
      // every delivery already a question in your hand, there is no queue tick waiting on
      // a re-run for this to shorten.
      key: 'trustChecksAcrossDownmerge',
      what: 'A clean downmerge keeps its checks',
      moot: (r) => !r.autoMerge,
      on: 'an already-passing pull request merges on the tick the base goes in',
      off: 'every downmerge waits for the whole gate to run again',
    },
  ];

  /**
   * The same three-state control as `tri`, one level down: this repo's own answer, which
   * outranks its space's.
   *
   * Its own function rather than a fourth argument to `tri` because the two write to
   * different things — `tri` posts `{ space, settings }` and this posts
   * `{ space, workspace, settings }` — and the press handlers have to be able to tell
   * them apart from the DOM alone. `data-repo-set` is that difference, and it also keeps
   * these buttons out of the `[data-space-set]` handler, which would have sent a repo's
   * press as the whole space's answer: the exact bug this feature exists to end.
   *
   * Inherit names what it resolves to *through the space*, not the global — `Inherit
   * (on)` on a repo inside an endorsing space is the truth, and reading the global there
   * would be a button promising the opposite of what pressing it does. `r.inherits`
   * carries that per field; `r.own` is `null` for every field this repo leaves alone,
   * which is what puts Inherit on.
   *
   * A row whose payload predates `own`/`inherits` draws nothing rather than five rows of
   * buttons that would all read Inherit (off) and write the wrong answer on a press — the
   * same reasoning the server side gives for treating an unreadable override as absent.
   */
  function repoTri(r) {
    if (!r.own || !r.inherits) return '';
    return REPO_SETTINGS.map((s) => {
      const own = r.own[s.key] ?? null;
      const inherited = Boolean(r.inherits[s.key]);
      const btn = (v, text, title) =>
        `<button class="adv-btn${own === v ? ' on' : ''}" data-repo-set="${esc(s.key)}" data-repo="${esc(
          r.name
        )}" data-value="${esc(String(v))}" title="${esc(title)}">${esc(text)}</button>`;
      return `<div class="space-repo-set">
      <span class="space-repo-what">${esc(s.what)}${s.moot?.(r) ? ' <span class="space-repo-moot">— moot; the merge is yours</span>' : ''}</span>
      ${btn(true, 'On', `${r.name} — ${s.on}`)}
      ${btn(false, 'Off', `${r.name} — ${s.off}`)}
      ${btn(null, `Inherit (${onOff(inherited)})`, `Follow the space, which is currently ${onOff(inherited)}`)}
    </div>`;
    }).join('') + repoBase(r);
  }

  /**
   * The branch this repo's pull requests open into — `prBase`, `pr.basePerWorkspace` in
   * the config (bc-qzng7.8). The one per-repo setting that is typed rather than pressed,
   * so it is the Slack channel row's shape one level down: a box, Set, and Inherit naming
   * the install-wide `pr.base` it falls back to. There is no Never — a repo with no base
   * is not a thing a delivery could do.
   *
   * Drawn only when the payload carries `own.prBase` (null counts), for `repoTri`'s
   * reason: an older daemon would refuse the key, and a box that 400s on Set is worse
   * than no box.
   *
   * A multi-repo workspace asks GitHub per repo first and reaches this only when GitHub
   * will not say (lib/prbase.js), so that row says so rather than promising more.
   */
  function repoBase(r) {
    if (!('prBase' in r.own) || !('prBase' in r.inherits)) return '';
    const own = r.own.prBase;
    const fallback = r.inherits.prBase || 'main';
    const draft = state.baseDraft?.repo === r.name ? state.baseDraft.text : null;
    const many = typeof r.checkouts === 'number';
    return `<div class="space-repo-set space-repo-base">
      <span class="space-repo-what">Pull requests open into${
        many ? ' <span class="space-repo-moot">— only where GitHub does not name a default branch</span>' : ''
      }</span>
      <input type="text" class="repo-base" data-repo="${esc(r.name)}" value="${esc(draft ?? own ?? '')}" placeholder="${esc(
        fallback
      )}" autocapitalize="off" autocorrect="off" spellcheck="false" aria-label="${esc(r.name)} base branch">
      <button class="adv-btn primary" data-repo-base="set" data-repo="${esc(r.name)}" title="${esc(
        `${r.name} — open pull requests into the branch typed here`
      )}">Set</button>
      <button class="adv-btn${own === null ? ' on' : ''}" data-repo-set="prBase" data-repo="${esc(
        r.name
      )}" data-value="null" title="${esc(`Follow pr.base, which is currently ${fallback}`)}">Inherit (${esc(fallback)})</button>
    </div>`;
  }

  /**
   * The whole settings card for the selected space.
   *
   * The whole of what this document draws, so `render` is one assignment. Its two panels
   * are still shut by default and still remembered in `beadcause.mon.open`: you arrive
   * here knowing which of the two you came to change, and a card that opened both would
   * be a screenful of controls to scroll past to reach the one you wanted.
   */
  function spaceHtml(half = 'space') {
    const name = spaceName();
    if (!name) {
      // Not an error and not worth a card: nothing is narrowed, so there is no one
      // space whose settings these would be. The picker in the bar above is the fix,
      // and saying so once is cheaper than drawing a card of controls that write nowhere.
      return `<p class="subtitle space-none">Pick a group in the bar above to see and change its settings.</p>`;
    }
    if (state.spaceError) {
      // The synthetic "Other" group lands here: it is a place the picker offers, not a
      // thing with settings, and the server 404s it rather than inventing one.
      return `<article class="card work-card mon-card plain space-card">
        <div class="work-head"><h2>${esc(name)}</h2><span class="mon-state dim">no settings</span></div>
        <p class="subtitle">${esc(state.spaceError)}${
          name === 'Other'
            ? ' — bead-spaces in no configured group follow the global defaults, and there is nothing here to set on them.'
            : ''
        }</p>
      </article>`;
    }
    const d = state.space;
    if (!d || d.space !== name) return '<p class="subtitle space-none">Reading this group…</p>';

    const s = d.settings;
    const g = d.defaults;
    const quiet = d.effective;

    const head = quiet.muted
      ? { text: 'muted — questions still arrive, the phone stays dark', tone: 'held' }
      : quiet.quiet
        ? {
            text: `quiet${quiet.quietUntil ? ` until ${new Date(quiet.quietUntil).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}` : ''}`,
            tone: 'held',
          }
        : { text: 'may reach you', tone: 'live' };

    const days = s.quietDays || [];
    // Only this space's — switching space while a channel is half-typed is a different
    // answer to a different question, and carrying it across would be the card showing
    // you one space's channel under another space's name.
    const draft = state.slackDraft?.space === name ? state.slackDraft.text : null;
    const rows = [
      `<div class="space-row">
        <div class="space-row-head">
          <span class="space-what">Muted</span>
          <span class="space-state ${s.muted ? 'held' : 'dim'}">${s.muted ? 'on' : 'off'}</span>
        </div>
        <p class="space-help">Never light the phone up for this group. Its questions still arrive, still list, still count — see lib/spaces.js.</p>
        <div class="space-btns">
          <button class="adv-btn${s.muted ? ' on' : ''}" data-space-set="muted" data-value="true">Mute</button>
          <button class="adv-btn${s.muted ? '' : ' on'}" data-space-set="muted" data-value="null">Unmute</button>
        </div>
      </div>`,

      `<div class="space-row">
        <div class="space-row-head">
          <span class="space-what">Quiet hours</span>
          <span class="space-state ${s.quietHours ? 'held' : 'dim'}">${
            s.quietHours ? `${esc(s.quietHours.from)} → ${esc(s.quietHours.to)}` : 'none'
          }</span>
        </div>
        <p class="space-help">Local time, and a window that crosses midnight is the ordinary case: 18:00 → 09:00 is your evening and your night.</p>
        <div class="space-btns space-hours">
          <input type="time" id="qh-from" value="${esc(s.quietHours?.from || '18:00')}" aria-label="Quiet from">
          <span class="space-arrow" aria-hidden="true">→</span>
          <input type="time" id="qh-to" value="${esc(s.quietHours?.to || '09:00')}" aria-label="Quiet until">
          <button class="adv-btn primary" data-space-hours="set">Set</button>
          ${s.quietHours ? '<button class="adv-btn" data-space-hours="clear">Clear</button>' : ''}
        </div>
      </div>`,

      `<div class="space-row">
        <div class="space-row-head">
          <span class="space-what">Quiet days</span>
          <span class="space-state ${days.length ? 'held' : 'dim'}">${days.length ? esc(days.join(', ')) : 'none'}</span>
        </div>
        <p class="space-help">Whole days this space may not interrupt. Tap to toggle.</p>
        <div class="space-btns space-days">
          ${DAYS.map(
            ([id, letter]) =>
              `<button class="adv-btn space-day${days.includes(id) ? ' on' : ''}" data-space-day="${esc(
                id
              )}" aria-pressed="${days.includes(id)}" aria-label="${esc(id)}" title="${esc(id)}">${letter}</button>`
          ).join('')}
        </div>
      </div>`,

      // bc-ip8t0.6. Off unless this space says otherwise, and never through a mute —
      // `p0BreaksQuiet` in lib/spaces.js is the rule this row writes.
      `<div class="space-row">
        <div class="space-row-head">
          <span class="space-what">P0 through quiet hours</span>
          <span class="space-state ${s.p0BreaksQuiet ? 'live' : 'dim'}">${s.p0BreaksQuiet ? 'rings' : 'off'}</span>
        </div>
        <p class="space-help">Let a P0 question ring during quiet hours and quiet days. Everything else stays quiet, and a mute still silences everything.</p>
        <div class="space-btns">
          <button class="adv-btn${s.p0BreaksQuiet ? ' on' : ''}" data-space-set="p0BreaksQuiet" data-value="true">Ring for P0</button>
          <button class="adv-btn${s.p0BreaksQuiet ? '' : ' on'}" data-space-set="p0BreaksQuiet" data-value="null">Stay quiet</button>
        </div>
      </div>`,

      `<div class="space-row">
        <div class="space-row-head">
          <span class="space-what">Push detail</span>
          <span class="space-state ${s.ntfyDetail ? 'live' : 'dim'}">${
            s.ntfyDetail ? esc(s.ntfyDetail) : `inherited · ${esc(g.ntfyDetail)}`
          }</span>
        </div>
        <p class="space-help">What the notification itself says. <b>minimal</b> keeps the bead's words off the relay and sends you a bare "something is waiting".</p>
        <div class="space-btns">
          <button class="adv-btn${s.ntfyDetail === 'full' ? ' on' : ''}" data-space-set="ntfyDetail" data-value="full">Full</button>
          <button class="adv-btn${s.ntfyDetail === 'minimal' ? ' on' : ''}" data-space-set="ntfyDetail" data-value="minimal">Minimal</button>
          <button class="adv-btn${s.ntfyDetail === null ? ' on' : ''}" data-space-set="ntfyDetail" data-value="null">Inherit (${esc(g.ntfyDetail)})</button>
        </div>
      </div>`,

      // The only field on this card that is a free-text id rather than a choice, and the
      // only one whose two ways of saying "nothing" are different answers — see
      // `slackChannelFor`. `Never` writes an empty string and keeps this space out of
      // the channel however `slack.channel` is set; `Inherit` deletes the key. The
      // input's value comes from the draft first, so a repaint mid-type cannot take it.
      `<div class="space-row">
        <div class="space-row-head">
          <span class="space-what">Slack channel</span>
          <span class="space-state ${s.slackChannel ? 'live' : s.slackChannel === '' ? 'held' : 'dim'}">${
            s.slackChannel
              ? esc(s.slackChannel)
              : s.slackChannel === ''
                ? 'never posts'
                : `inherited · ${g.slackChannel ? esc(g.slackChannel) : 'none'}`
          }</span>
        </div>
        <p class="space-help">Where this space's questions are posted, with a button per option — a channel id (<b>C…</b>) or a DM id (<b>D…</b>), not a #name.${
          quiet.slack ? '' : ' <b>Slack is off</b> in the config, so nothing here posts anywhere until it is on.'
        }</p>
        <div class="space-btns space-channel">
          <input type="text" id="slack-channel" value="${esc(draft ?? s.slackChannel ?? '')}" placeholder="${esc(
            g.slackChannel || 'C0123456789'
          )}" aria-label="Slack channel for this group" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="done">
          <button class="adv-btn primary" data-space-channel="set" title="Post this space&#39;s questions to the channel typed here">Set</button>
          <button class="adv-btn${s.slackChannel === '' ? ' on' : ''}" data-space-set="slackChannel" data-value="" title="This space never posts to Slack, whatever the global channel is">Never</button>
          <button class="adv-btn${s.slackChannel === null ? ' on' : ''}" data-space-set="slackChannel" data-value="null" title="Follow the global slack.channel, which is currently ${esc(g.slackChannel || 'unset')}">Inherit (${esc(g.slackChannel || 'none')})</button>
        </div>
      </div>`,

      `<div class="space-row">
        <div class="space-row-head">
          <span class="space-what">Slack detail</span>
          <span class="space-state ${s.slackDetail ? 'live' : 'dim'}">${
            s.slackDetail ? esc(s.slackDetail) : `inherited · ${esc(g.slackDetail)}`
          }</span>
        </div>
        <p class="space-help">How much of the question goes into the channel. <b>minimal</b> posts a nudge and a link with none of the words — the answer for a channel with people in it who should see that a decision is waiting without seeing what it is about.</p>
        <div class="space-btns">
          <button class="adv-btn${s.slackDetail === 'full' ? ' on' : ''}" data-space-set="slackDetail" data-value="full">Full</button>
          <button class="adv-btn${s.slackDetail === 'minimal' ? ' on' : ''}" data-space-set="slackDetail" data-value="minimal">Minimal</button>
          <button class="adv-btn${s.slackDetail === null ? ' on' : ''}" data-space-set="slackDetail" data-value="null">Inherit (${esc(g.slackDetail)})</button>
        </div>
      </div>`,

      tri(
        'autoDispatch',
        'Agents may answer unasked',
        'Whether an unattended agent may reply to comments in this group. The global switch is a veto: with it off, nothing here can turn it back on.',
        s.autoDispatch,
        g.autoDispatch
      ),
      tri(
        'autoEndorse',
        'Beads agents file arrive endorsed',
        'On means a discovery an agent files here is ready work the moment it exists, and an advocate may open a session on it before you have read it. Off is the hold: nothing runs until you tap Endorse.',
        s.autoEndorse,
        g.autoEndorse
      ),
      tri(
        'autoMerge',
        'Workers merge their own pull requests',
        'Off means every delivery hands you the pull request instead of landing it — which is what you want anywhere other people read the diff.',
        s.autoMerge,
        g.autoMerge
      ),
      tri(
        'requireApproval',
        'An approving review first',
        'Only bites while auto-merge is on: with it off every delivery is already a question, and answering it is the approval.',
        s.requireApproval,
        g.requireApproval
      ),
      tri(
        'reviewRequired',
        'An agent reviews it first',
        'On means nothing merges here until the ReviewAdvocate has read the diff and approved it — a second gate in front of the queue, not a substitute for your own. Leave it off in a repo where nothing is reviewing: on, with no reviewer, is a queue that stops rather than one that waits.',
        s.reviewRequired,
        g.reviewRequired
      ),
      tri(
        'autoShip',
        'Merges ship themselves',
        'On means a merge runs the repo’s own deploy without waiting for Ship — batched behind a ten-minute settle window, so four merges are one deploy. An effort labelled auto-ship or no-auto-ship overrides this for its own work.',
        s.autoShip,
        g.autoShip
      ),
      tri(
        'trustChecksAcrossDownmerge',
        'A clean downmerge keeps its checks',
        'On means the queue judges an already-passing pull request on the checks it has, instead of waiting for a whole gate run against the base that just arrived — a branch can otherwise pay for three of those over a diff that never changed. Only where the downmerge went in with no conflict; a conflict still gets a resolver. Leave it off in a repo whose CI does not also run on its base, because that run is what would catch two branches breaking it together.',
        s.trustChecksAcrossDownmerge,
        g.trustChecksAcrossDownmerge
      ),
      tri(
        'planGate',
        'A plan waits for you',
        'On means an epic’s written plan dispatches none of its groups until you have endorsed it — and a revised plan waits again, but only for the groups that changed. Endorsing it also endorses every bead it names. Off means a plan dispatches on the next tick, with nobody having read its grouping or its prompts.',
        s.planGate,
        g.planGate
      ),
    ].join('');

    // What each repo actually resolves to, which is not always what the space says:
    // `ntfy.minimalWorkspaces`, `slack.excludeWorkspaces` and `autoDispatchExclude` are
    // per-repo lists that outrank it. A screen that showed only the space's answer would
    // be quietly wrong about exactly the repo that had been singled out.
    //
    // A row is a workspace, and since lib/repos.js that is not always one checkout: a
    // `checkouts` count means this row's single answer governs that many repos of an org
    // sharing one tracker. Saying so is the whole of what the space-is-the-unit decision
    // asks of the screen — one row reading as one repo understated the reach of every
    // setting above it by fortyfold. See the block above `autoDispatchAllowed` in
    // lib/spaces.js.
    //
    // And one of these rows is a *control*. `autoEndorse` is the setting a space is the
    // wrong unit for — the reason to stop holding is "nobody but me reads this tracker",
    // which is a fact about one workspace's graph and not about the five beside it in the
    // same space — so it has a per-workspace override, and this row is where it is set.
    // A row being a workspace is what makes that sound: the override is the same grain as
    // the row and the same grain as the tracker, which is the grain the block above
    // `autoDispatchAllowed` says these answers vary at. It belongs here rather than as a
    // twelfth row above for the reason the panel already exists: the row states the
    // answer for this repo, and until now there was nothing to press on the one line that
    // knew what was wrong. The tag stays beside the buttons and is not made redundant by
    // them: it is the *resolved* answer, and the buttons say which of the three levels
    // gave it.
    //
    // And only the repo you picked, when you picked one — see `onlyRepo`. The settings
    // above stay the whole space's, because they are: pinning the picker to one repo
    // does not make `quietHours` a property of that repo, and a card that redrew them as
    // if it had would be promising a narrowing the config cannot express. What narrows
    // is this panel, which is per-repo already.
    const only = onlyRepo();
    const shown = only ? d.repos.filter((r) => r.name === only) : d.repos;
    const many = shown.filter((r) => typeof r.checkouts === 'number');
    const total = shown.reduce((n, r) => n + (typeof r.checkouts === 'number' ? r.checkouts : 1), 0);
    const repos = shown.length
      ? `<div class="space-repos">${shown
          .map(
            (r) => `<div class="space-repo">
              <div class="space-repo-tags">
              <span class="pill id">${esc(r.name)}</span>
              ${
                typeof r.checkouts === 'number'
                  ? `<span class="tag ${r.checkouts ? 'dim' : 'warn'}">${
                      r.checkouts ? `${r.checkouts} checkout${r.checkouts === 1 ? '' : 's'}, one answer` : 'no checkout resolved'
                    }</span>`
                  : ''
              }
              <span class="tag${r.ntfyDetail === 'minimal' ? ' warn' : ' dim'}">${esc(r.ntfyDetail)} push</span>
              <span class="tag ${r.autoDispatch ? 'ok' : 'dim'}">${r.autoDispatch ? 'agents may answer' : 'no agent replies'}</span>
              <span class="tag ${r.autoEndorse ? 'warn' : 'dim'}">${r.autoEndorse ? 'files endorsed' : 'files held'}</span>
              <span class="tag ${r.autoMerge ? 'ok' : 'warn'}">${r.autoMerge ? 'auto-merge' : 'hands you the PR'}</span>
              ${r.autoMerge && r.requireApproval ? '<span class="tag warn">approval first</span>' : ''}
              ${r.autoMerge && r.reviewRequired ? '<span class="tag warn">reviewed first</span>' : ''}
              ${r.unreviewed ? '<span class="tag warn">nobody reviews</span>' : ''}
              <span class="tag ${r.autoShip ? 'ok' : 'dim'}">${r.autoShip ? 'ships itself' : 'waits for Ship'}</span>
              ${r.autoMerge && r.trustChecksAcrossDownmerge ? '<span class="tag ok">downmerge keeps its checks</span>' : ''}
              ${
                // Only where Slack is on at all: a "no slack" tag on every repo of every
                // install that has never configured it would be a column of noise about a
                // feature nobody here uses. Where it *is* on, this is the tag that catches
                // `slack.excludeWorkspaces` — the per-repo veto that outranks the space,
                // exactly like `ntfy.minimalWorkspaces` on the row above.
                quiet.slack
                  ? `<span class="tag ${r.slackChannel ? 'ok' : 'warn'}">${
                      r.slackChannel
                        ? `slack ${esc(r.slackChannel)}${r.slackDetail === 'minimal' ? ' · minimal' : ''}`
                        : 'no slack'
                    }</span>`
                  : ''
              }
              </div>
              ${repoTri(r)}
            </div>`
          )
          .join('')}</div>${
          many.length
            ? `<p class="subtitle">${esc(
                many.map((r) => r.name).join(', ')
              )} holds many checkouts sharing one tracker, so the settings above are one answer for all of them — which repo a bead is about does not change them.</p>`
            : ''
        }`
      : only
        ? // The picker sets the space from the repo (`spaceOf` in public/spacebar.js), so
          // a pinned repo its own space does not contain is config that moved under a
          // selection rather than anything you can do from here. Said plainly all the
          // same — "no configured repo is in this space" would be a lie about a space
          // with five.
          `<p class="subtitle">${esc(only)} is not one of this space's repos — pick the space itself above to see the ones that are.</p>`
        : '<p class="subtitle">No configured repo is in this space.</p>';

    /* bc-ip8t0.2: the three switches that are each defensible alone and a closed loop
       together — `unreviewedLoop` in lib/spaces.js. Said in words over the card, on both
       halves, because the tags that add up to it are three separate chips on a row and
       nothing on the screen used to put them together. A reading, not a control: whether
       to turn review on is the owner's call, and this only makes sure it is a call made
       knowing. Absent on a daemon older than the field. */
    const loose = shown.filter((r) => r.unreviewed).map((r) => r.name);
    const unreviewed = loose.length
      ? `<div class="adv-note warn unreviewed-loop">⚠ Nobody reviews agent work in ${esc(loose.join(', '))}. A bead an agent files is endorsed automatically, another agent works it and reports its own tests, and the merge queue merges it on green checks — review is off, so no agent or person reads the diff before it is on main. <b>An agent reviews it first</b>, on each repo’s row, is the switch that puts a reviewer in that loop.</div>`
      : '';
    const missing = d.missing.length
      ? `<div class="adv-note warn">${esc(d.missing.join(', '))} ${
          d.missing.length === 1 ? 'is named by this group and is not a bead-space this Mac serves' : 'are named by this group and are not bead-spaces this Mac serves'
        } — config drift, and nothing here reaches them.</div>`
      : '';

    /* Retired on purpose, which is why it is a plain note and not the warning above it.
       The name is still in the space — that is what makes bringing it back restore these
       settings along with it — so the card would otherwise just list one repo fewer than
       the config does and say nothing about the difference. Absent on a daemon older than
       `retired`, which is the same silence that screen has always had. */
    const retired = (d.retired || []).length
      ? `<div class="adv-note">${esc(d.retired.join(', '))} ${
          d.retired.length === 1 ? 'is retired' : 'are retired'
        } — still in this space and its settings kept, but not being read. Bring ${
          d.retired.length === 1 ? 'it' : 'them'
        } back under Trackers on <a href="/admin">Admin</a>.</div>`
      : '';

    // `work-card` is the padding, and this was the one card on the page without it —
    // every setting in it sat on the card's left border, and the only thing holding the
    // head off the top one was the margin an unstyled <h2> happens to bring. bc-8l74
    // took that margin away to make the head a row, so the class it should always have
    // had is here now. See `.space-card` in public/style.css.
    /* Two pages of the Settings screen rather than two folding panels of one card
       (bc-qzng7.1). The panels were how a card that held both kept a phone screen short;
       a page per half does that job, and the root list is the one place both are named,
       so neither has to be opened to be found. The head, the drift warnings and the last
       write's sentence are on both, because both are this space and both write to it. */
    const said = state.spaceSaid
      ? `<div class="adv-note${state.spaceSaid.bad ? ' bad' : ''}">${esc(state.spaceSaid.text)}</div>`
      : '';
    return `<article class="card work-card mon-card space-card">
      <div class="work-head">
        <h2>${esc(d.space)}</h2>
        <span class="mon-state ${head.tone}">${esc(head.text)}</span>
      </div>
      ${unreviewed}
      ${missing}
      ${retired}
      ${said}
      ${
        half === 'repos'
          ? // Narrowed to one repo, "each repo" is a heading over a list with one row in
            // it, and the reading it invites is that this space has one repo.
            `<p class="subtitle">${esc(only ? `What ${only} resolves to` : `What each of ${total} resolves to`)} — and the overrides that outrank the space for one repo.</p>${repos}`
          : rows
      }
    </article>`;
  }

  /* ------------------------------------------------------------ the Settings screen

     bc-qzng7.1 grew this pane from one space's settings card into the app's Settings
     screen: the one place to manage the space, its advocate, and everything else that is
     configuration rather than work. It is a grouped list where each row opens a page of
     its own, the way a phone's Settings is — and the pages are reached by *address*, not
     by a tab row, because the epic's rule is that there is no second row of tabs
     anywhere. `#config` is the list; `#config?p=advocate` is one page of it.

     Why an address rather than a state variable: the back button. A row is a plain
     `<a href="#config?p=…">`, so tapping it pushes one history entry and back walks out of
     the page the way you walked in — on a phone that is the gesture you reach for, and a
     page held in a variable would have sent it to whatever screen was before Settings.
     The shell already carries a view's own query for exactly this (decision 5 in
     public/hashroute.js), and `panes.onQuery` is how this pane hears it move.

     Why these groups and in this order: widest scope you change most often first. This
     space and its advocate are what you come here to change; this machine is about once a
     month; reference is reading, not setting. Every page on that list that is a document
     of its own — Admin, Foundations, the terminal, the four reference pages — is a row
     that *links* to it rather than a copy of it: those pages keep their addresses and
     their own scripts, and each draws a `‹ Settings` link back to the page that holds it.

     Reached from the ⚙ beside the space name (public/spacebar.js, bc-qzng7.13).
     The Config pill that used to reach it is gone, and so are the rows in the mark's menu
     that reached Admin, the account and Android's notification settings — all three are
     here now.
  */

  /**
   * A page that is a document of its own — Admin, Foundations, Flow… — by its id in
   * public/pages.js, the list Find reads too, so the two cannot name or draw it apart
   * (bc-ip8t0.10). index.html loads that file eagerly, before this one is injected.
   * Without it there is no name to give the page, so the row is left out rather than
   * drawn under a name of this file's own.
   */
  const place = (id) => window.beadcause?.pages?.place?.(id) || { label: '', icon: '', href: '' };

  /** Every page of the screen. The key is the `p=` in the address. */
  const PAGES = {
    space: { icon: '🎛', title: 'This space' },
    advocate: { icon: '📣', title: 'Advocate', term: 'advocate' },
    repos: { icon: '📦', title: 'Repos in this space' },
    notifications: { icon: '🔔', title: 'Notifications' },
    appearance: { icon: '🎨', title: 'Appearance' },
    machine: { icon: '💻', title: 'This machine' },
    pairing: { icon: '📱', title: 'Pair a device' },
    all: { icon: place('allSettings').icon, title: place('allSettings').label },
    reference: { icon: '📚', title: 'Reference' },
  };

  /** Which page the address names — `''` for the list itself, and for any name it does not know. */
  function page() {
    const q = route?.queryFor ? route.queryFor(VIEW, location.hash) : location.search.slice(1);
    const p = new URLSearchParams(q || '').get('p') || '';
    return Object.prototype.hasOwnProperty.call(PAGES, p) ? p : '';
  }

  /** The address of one page, or of the list for `''`. A hash in the shell; `/settings` hops to it. */
  const pageHref = (p) => {
    const q = p ? `p=${encodeURIComponent(p)}` : '';
    if (route?.hashFor) return route.hashFor(VIEW, q) || '#config';
    return `/settings${q ? `?${q}` : ''}`;
  };

  /** One row of the list: an icon, a title, a line under it saying what is there, and ›. */
  const row = (href, icon, title, sub, attrs = '') =>
    `<li><a class="settings-row" href="${esc(href)}"${attrs}>
      <span class="settings-icon" aria-hidden="true">${icon}</span>
      <span class="settings-label"><span class="settings-name">${esc(title)}</span>${
        sub ? `<span class="settings-sub">${esc(sub)}</span>` : ''
      }</span>
      <span class="settings-chev" aria-hidden="true">›</span>
    </a></li>`;

  /** A row that does something here rather than going somewhere — a `<button>`, same shape. */
  const actionRow = (icon, title, sub, attrs) =>
    `<li><button type="button" class="settings-row"${attrs}>
      <span class="settings-icon" aria-hidden="true">${icon}</span>
      <span class="settings-label"><span class="settings-name">${esc(title)}</span>${
        sub ? `<span class="settings-sub">${esc(sub)}</span>` : ''
      }</span>
      <span class="settings-chev" aria-hidden="true">›</span>
    </button></li>`;

  /** A row with nothing behind it — a fact about this device, stated where the row would be. */
  const noteRow = (icon, title, sub) =>
    `<li><div class="settings-row settings-row-note">
      <span class="settings-icon" aria-hidden="true">${icon}</span>
      <span class="settings-label"><span class="settings-name">${esc(title)}</span>${
        sub ? `<span class="settings-sub">${esc(sub)}</span>` : ''
      }</span>
    </div></li>`;

  const group = (heading, rows) =>
    `<section class="settings-group">${heading ? `<h3>${esc(heading)}</h3>` : ''}<ul>${rows.join('')}</ul></section>`;

  /** A row for one of the app's places — see `place` above. */
  const placeRow = (id, sub) => {
    const p = place(id);
    return p.href ? row(p.href, p.icon, p.label, sub) : '';
  };

  /** A page of its own pages: one row per page key, in the order given. */
  const pageRow = (p, sub) => row(pageHref(p), PAGES[p].icon, PAGES[p].title, sub);

  /** What the root list says under "This space" — the same three states the card's head says. */
  function spaceSub() {
    const name = spaceName();
    if (!name) return 'Pick a space in the bar above';
    const d = state.space;
    if (state.spaceError) return 'No settings for this group';
    if (!d || d.space !== name) return 'Reading…';
    const q = d.effective || {};
    return q.muted ? 'Muted' : q.quiet ? 'Quiet right now' : 'Muting, quiet hours, what merges and ships itself';
  }

  function reposSub() {
    const d = state.space;
    if (!spaceName()) return 'Pick a space in the bar above';
    if (!d || !Array.isArray(d.repos)) return 'Per-repo overrides';
    // Pinned to one repo, the page shows that one — say so rather than the space's count.
    if (onlyRepo()) return `${onlyRepo()} · per-repo overrides`;
    const n = d.repos.length;
    return `${n} repo${n === 1 ? '' : 's'} · per-repo overrides`;
  }

  /** The list itself. */
  function rootHtml() {
    const name = spaceName();
    const account = window.beadcause?.account;
    return `<nav class="settings" aria-label="Settings">
      <h2 class="settings-title">Settings</h2>
      ${group(name ? `Space · ${name}` : 'Space', [
        pageRow('space', spaceSub()),
        pageRow('advocate', 'Capacity, pause, reclaim, and its full status'),
        pageRow('repos', reposSub()),
      ])}
      ${group('', [pageRow('appearance', appearanceSub())])}
      ${group('', [pageRow('notifications', account?.nativeNotifications?.() ? 'Android channels, quiet hours, sounds' : 'Quiet hours, push detail, sounds')])}
      ${group('', [
        pageRow('machine', account?.who ? `Admin, Foundations, Terminal · ${account.who()}` : 'Admin, account, Foundations, Terminal'),
        pageRow('pairing', 'QR codes to pair a phone and install the app'),
        pageRow('all', 'Every config.json key'),
      ])}
      ${group('', [pageRow('reference', 'Glossary, Flow, Requirements, Skills, Sounds')])}
    </nav>`;
  }

  /**
   * The one-sentence meaning of a page's name, when the name is a word of this app's
   * (bc-ip8t0.10) — from public/pages.js, the same sentence the glossary shows, with a
   * link to the rest of the glossary.
   */
  function termLine(term) {
    const pages = window.beadcause?.pages;
    const def = term && pages?.explain ? pages.explain(term) : '';
    return def ? `<p class="subtitle">${esc(def)} <a href="${esc(pages.anchor(term))}">Glossary ›</a></p>` : '';
  }

  /** One page: a way back to the list, its title, and its body. */
  const pageShell = (p, body) =>
    `<div class="settings settings-page">
      <a class="settings-back" href="${esc(pageHref(''))}">‹ Settings</a>
      <h2 class="settings-title">${esc(PAGES[p].title)}</h2>
      ${termLine(PAGES[p].term)}
      ${body}
    </div>`;

  function notificationsHtml() {
    const account = window.beadcause?.account;
    const desk = window.beadcause?.desknotify;
    const name = spaceName();
    return group('', [
      // What the menu bar icon used to post, from this window instead (bc-s8o5m). Only in
      // a browser that can notify: the Android app has the channels row below.
      desk?.supported?.() ? actionRow('🖥️', 'Desktop notifications', desk.describe(), ' data-desk-notify') : '',
      account?.nativeNotifications?.()
        ? actionRow('📱', 'Android notification settings', 'Sound and importance per channel, in the phone’s own settings', ' data-native-notify')
        : noteRow('📱', 'Android notification channels', 'Only in the Android app — a browser has no per-channel settings to open'),
      row(
        pageHref('space'),
        '🌙',
        name ? `Muting and quiet hours for ${name}` : 'Muting and quiet hours',
        name ? 'Mute, quiet hours, quiet days, push and Slack detail' : 'Per space — pick one in the bar above'
      ),
      placeRow('sounds', 'What each notification sounds like'),
    ]);
  }

  function machineHtml() {
    const account = window.beadcause?.account;
    return group('', [
      account?.open
        ? actionRow('👤', 'Account', `${account.who ? account.who() : ''} · switch or add one`, ' data-account')
        : '',
      placeRow('admin', 'Pause the daemon, trackers, devices, sign-in'),
      placeRow('foundations', 'What each agent kind is, and what it may do'),
      placeRow('terminal', 'A shell on this Mac'),
    ]);
  }

  /* ------------------------------------------------------------ Pair a device

     bc-5273a. The two codes `npm run qr` prints — the pairing link, and the APK when
     there is one — on a page, because the terminal is on the Mac and the phone being
     paired is in your hand. Read from `GET /api/pairing` only while this page is open:
     each code is ~10 KB of SVG and every other page draws nothing from it.

     The pairing code carries the token. Anyone who photographs it is paired, which is the
     same grant `npm run qr` has always made, so the page says so rather than hiding the
     code behind a second tap that would protect nothing. */

  /** A timestamp as the phone's own local date and minute — a build made at 09:04 is not "12:04". */
  function localStamp(ms) {
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return '';
    const p2 = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
  }

  const hostOf = (url) => {
    try {
      return new URL(url).host;
    } catch {
      return String(url || '');
    }
  };

  function pairingHtml() {
    if (state.pairingError && !state.pairing) return `<p class="subtitle">${esc(state.pairingError)}</p>`;
    const d = state.pairing;
    if (!d) return '<p class="subtitle">Reading…</p>';
    const pair = d.pair || {};
    const refuses = pair.appRefuses
      ? `<p class="admin-warn"><strong>This code pairs a browser, not the Android app.</strong> The address is plain
          HTTP, which the app refuses — turn HTTPS on in Admin to pair the app.</p>`
      : '';
    const apk = d.apk
      ? `<section class="card admin-card pair-card">
          <h3>Install the Android app</h3>
          <p class="subtitle">${esc(`${d.apk.mb} MB, built ${localStamp(d.apk.built)}`)}. Scan, download, open.</p>
          <div class="tls-qr">${d.apk.qr}</div>
          <p class="pair-link"><a href="${esc(d.apk.url)}">${esc(d.apk.url)}</a></p>
        </section>`
      : `<p class="subtitle">No Android app is published on this daemon yet — <code>npm run android</code> builds one.</p>`;
    return `<section class="card admin-card pair-card">
        <h3>Pair the app</h3>
        <p class="subtitle">Scan it with the phone’s camera, open the link, then Share › Add to Home Screen.
          It pairs with <code>${esc(hostOf(pair.origin))}</code>.</p>
        ${refuses}
        <div class="tls-qr">${pair.qr || ''}</div>
        <p class="admin-warn">The code holds this daemon’s token: whoever scans it is signed in. Show it only to a device you mean to pair.</p>
      </section>
      ${apk}`;
  }

  function referenceHtml() {
    return group('', [
      placeRow('glossary', 'What the words on these screens mean, one sentence each'),
      placeRow('flow', 'The map — how a bead moves, step by step'),
      placeRow('requirements', 'The requirement graph and its coverage'),
      placeRow('skills', 'The b7e tools, their candidates, and what uses them'),
      placeRow('sounds', 'Every notification sound, named'),
    ]);
  }

  /* ------------------------------------------------------------ All settings

     bc-qzng7.5: every key docs/config.md documents, grouped the way it groups them,
     searchable by name and by description, each with its value, its default, where the
     value comes from and a typed editor. The list is the daemon's (`GET /api/config`,
     which reads the document), so this file knows no key by name — a key documented
     tomorrow is drawn tomorrow with no change here.

     **Secrets never arrive.** The payload carries `isSet` for `token` and `ntfy.topic`
     and a placeholder for any credential inside an object (lib/configkeys.js), so there
     is nothing on this page to leak; a key the browser may not write arrives with
     `editable: false` and the reason, and is drawn with its value and that sentence.

     **One write, one key.** `POST /api/config` with `{key, value}` or `{key, reset}` —
     the server validates against the same spec the page was drawn from and edits one path
     of the stored file, which is what makes a change here and a change in the file the
     same change. After it, the catalogue is fetched again rather than patched, because
     the reply that matters (the file's new value, the restart list, the log line) is the
     server's. Every write is in the log at the foot of the page, with Revert.

     Each key is a `<details>`: closed, it is one line — the key, its value, and a badge
     if it waits for a restart. Which are open, and what is half-typed into an editor, are
     held in `state` rather than read back from the DOM, because every press repaints the
     pane (the slack channel field above makes the same choice for the same reason). The
     search box does not repaint: it hides rows in place, so the keyboard stays up. */
  Object.assign(state, {
    /** `/api/config`, read only while All settings is up. */
    all: null,
    allError: null,
    /** `/api/pairing`, read only while Pair a device is up. */
    pairing: null,
    pairingError: null,
    allQuery: '',
    /** Keys whose row is unfolded. */
    allOpen: new Set(),
    /** What is typed into an editor and not yet saved, by key. */
    allDrafts: new Map(),
    /** What the last press on one key said, by key — and `''` for the page itself. */
    allSaid: new Map(),
  });

  /** Settings › Pair a device: both codes, fetched only while that page is open. */
  async function loadPairing() {
    try {
      state.pairing = await api('/api/pairing');
      state.pairingError = null;
    } catch (err) {
      state.pairingError = err.message;
    }
  }

  async function loadAll() {
    try {
      state.all = await api('/api/config');
      state.allError = null;
      state.observing = state.observing || Boolean(state.all?.observing);
    } catch (err) {
      state.allError = err.message;
    }
  }

  /** A value in a line: JSON for structures, cut short; the word for the empty cases. */
  function cfgShow(v, max = 80) {
    if (v === undefined) return 'unset';
    const s = typeof v === 'string' ? v : JSON.stringify(v);
    return s.length > max ? `${s.slice(0, max - 1)}…` : s;
  }

  /** The document's markdown, as far as a description uses it: code, bold, links as their text. */
  function cfgProse(md) {
    return esc(md)
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
      .replace(/\*([^*]+)\*/g, '<i>$1</i>');
  }

  /** What an editor starts holding: the draft, else the value as that editor spells it. */
  function cfgDraft(k) {
    if (state.allDrafts.has(k.key)) return state.allDrafts.get(k.key);
    if (k.type === 'json') return JSON.stringify(k.value === undefined ? null : k.value, null, 2);
    if (k.value === null || k.value === undefined) return k.type === 'boolean' || k.type === 'enum' ? 'null' : '';
    return String(k.value);
  }

  /** The editor for one key, by type. Every one carries `data-cfg-input` and its key. */
  function cfgEditor(k) {
    const attr = `data-cfg-input="${esc(k.key)}"`;
    const v = cfgDraft(k);
    const opt = (val, label) => `<option value="${esc(val)}"${v === val ? ' selected' : ''}>${esc(label)}</option>`;
    const nullOpt = k.nullable ? opt('null', 'null') : '';
    if (k.type === 'boolean') return `<select class="cfg-in" ${attr}>${opt('true', 'true')}${opt('false', 'false')}${nullOpt}</select>`;
    if (k.type === 'enum') return `<select class="cfg-in" ${attr}>${(k.options || []).map((o) => opt(o, o)).join('')}${nullOpt}</select>`;
    if (k.type === 'number') {
      const bounds = `${Number.isFinite(k.min) ? ` min="${k.min}"` : ''}${Number.isFinite(k.max) ? ` max="${k.max}"` : ''}`;
      return `<input class="cfg-in" type="number" inputmode="decimal" step="${k.integer ? 1 : 'any'}"${bounds} ${attr} value="${esc(v)}">`;
    }
    if (k.type === 'json') return `<textarea class="cfg-in cfg-json" rows="${Math.min(12, Math.max(2, v.split('\n').length))}" spellcheck="false" ${attr}>${esc(v)}</textarea>`;
    return `<input class="cfg-in" type="text" autocomplete="off" spellcheck="false" ${attr} value="${esc(v)}"${k.nullable ? ' placeholder="empty is null"' : ''}>`;
  }

  /** The editor's text as the value the server is sent, or a throw with what is wrong. */
  function cfgParse(k, text) {
    if ((k.type === 'boolean' || k.type === 'enum') && text === 'null') return null;
    if (k.type === 'boolean') return text === 'true';
    if (k.type === 'enum') return text;
    if (k.type === 'number') {
      if (text.trim() === '' && k.nullable) return null;
      const n = Number(text);
      if (text.trim() === '' || !Number.isFinite(n)) throw new Error('Type a number.');
      return n;
    }
    if (k.type === 'json') {
      try {
        return JSON.parse(text);
      } catch (err) {
        throw new Error(`Not valid JSON — ${err.message}`);
      }
    }
    return text === '' && k.nullable ? null : text;
  }

  /** The bounds, said: "1–36", "at least 60", "". */
  function cfgBounds(k) {
    const lo = Number.isFinite(k.min) ? k.min : null;
    const hi = Number.isFinite(k.max) ? k.max : null;
    if (lo !== null && hi !== null) return `${lo}–${hi}`;
    if (lo !== null && lo > 0) return `at least ${lo}`;
    if (hi !== null) return `at most ${hi}`;
    return '';
  }

  /** Where the value comes from — the file or the default, and who outranks it. */
  function cfgSource(k) {
    const out = [];
    if (k.type === 'secret') out.push(k.isSet ? 'Set.' : 'Not set.');
    else if (k.inFile === false) out.push(k.hasDefault ? 'Not in the file — the default applies.' : 'Not in the file.');
    else if (k.inFile) out.push(k.isDefault ? 'In the file, at the default.' : 'Set in the file.');
    if (k.fileValue !== undefined) {
      out.push(`The file says <code>${esc(cfgShow(k.fileValue))}</code>; the running daemon still has the value above — restart to apply it.`);
    }
    for (const o of k.overrides || []) {
      out.push(`${o.scope === 'space' ? 'Space' : 'Repo'} <b>${esc(o.name)}</b> overrides it: <code>${esc(cfgShow(o.value))}</code>.`);
    }
    return out.map((s) => `<div>${s}</div>`).join('');
  }

  /** For a per-workspace map: what each repo resolves to, and from which level. */
  function cfgPerWorkspace(k) {
    if (!k.perWorkspace?.length) return '';
    const from = { workspace: 'this repo', space: 'its space', global: 'the global' };
    return `<table class="cfg-pw"><tbody>${k.perWorkspace
      .map((r) => `<tr><td>${esc(r.workspace)}</td><td><code>${esc(String(r.value))}</code></td><td>from ${esc(from[r.from] || r.from)}${r.from === 'space' && r.space ? ` (${esc(r.space)})` : ''}</td></tr>`)
      .join('')}</tbody></table>`;
  }

  /** Does this key match what is typed into the search box? Name and description both. */
  const cfgMatches = (k, q) => !q || `${k.key} ${k.description || ''}`.toLowerCase().includes(q);

  function cfgRow(k) {
    const q = state.allQuery.trim().toLowerCase();
    const said = state.allSaid.get(k.key);
    const value = k.type === 'secret' ? (k.isSet ? 'set' : 'not set') : cfgShow(k.value, 48);
    const badges = [
      k.restart ? '<span class="cfg-badge" title="Takes effect after a daemon restart">↻ restart</span>' : '',
      k.editable ? '' : '<span class="cfg-badge" title="Changed in the file on the Mac">file only</span>',
      k.inFile === false || k.isDefault ? '' : '<span class="cfg-badge cfg-set">set</span>',
    ].join('');
    const bounds = cfgBounds(k);
    const controls = k.editable
      ? `<div class="cfg-edit">
          ${cfgEditor(k)}
          <div class="space-btns">
            <button class="adv-btn primary" data-cfg-save="${esc(k.key)}">Save</button>
            ${k.inFile ? `<button class="adv-btn" data-cfg-reset="${esc(k.key)}" title="Take it out of the file, so the default applies">Reset to default</button>` : ''}
          </div>
        </div>`
      : `<p class="cfg-why">${esc(k.why || 'Changed in the file on the Mac.')}</p>`;
    return `<details class="cfg-key" data-cfg-key="${esc(k.key)}"${state.allOpen.has(k.key) ? ' open' : ''}${cfgMatches(k, q) ? '' : ' hidden'}>
      <summary><code class="cfg-name">${esc(k.key)}</code><span class="cfg-val">${esc(value)}</span>${badges}</summary>
      <div class="cfg-body">
        <p class="cfg-desc">${cfgProse(k.description || '')}</p>
        <dl class="cfg-facts">
          ${k.type === 'secret' ? '' : `<div><dt>Value</dt><dd><code>${esc(cfgShow(k.value, 400))}</code></dd></div>`}
          ${k.type === 'secret' || !k.hasDefault ? '' : `<div><dt>Default</dt><dd><code>${esc(cfgShow(k.default, 400))}</code></dd></div>`}
          <div><dt>Type</dt><dd>${esc(k.type)}${bounds ? ` · ${esc(bounds)}` : ''}${k.options ? ` · ${esc(k.options.join(' | '))}` : ''}</dd></div>
          <div><dt>Source</dt><dd>${cfgSource(k)}</dd></div>
          <div><dt>Takes effect</dt><dd>${k.restart ? 'after a daemon restart' : 'now, on the running daemon'}</dd></div>
        </dl>
        ${cfgPerWorkspace(k)}
        ${controls}
        ${said ? `<div class="adv-note${said.bad ? ' bad' : ''}">${esc(said.text)}</div>` : ''}
      </div>
    </details>`;
  }

  /** One line of the log: when, who, old → new, and Revert. */
  function cfgLogRow(e) {
    const side = (s) => (s?.set ? cfgShow(s.value, 40) : 'default');
    const when = new Date(e.at);
    const at = Number.isNaN(when.getTime()) ? e.at : when.toLocaleString();
    return `<li class="cfg-log-row">
      <div><code>${esc(e.key)}</code> <span class="cfg-log-change">${esc(side(e.old))} → ${esc(side(e.new))}</span></div>
      <div class="cfg-log-meta">${esc(at)} · ${esc(e.who || 'a paired device')}${e.revertOf ? ' · a revert' : ''}
        <button class="adv-btn" data-cfg-revert="${esc(e.id)}" title="Put back ${esc(side(e.old))}">Revert</button></div>
    </li>`;
  }

  function allHtml() {
    if (state.allError && !state.all) return `<p class="subtitle">${esc(state.allError)}</p>`;
    const d = state.all;
    if (!d) return '<p class="subtitle space-none">Reading the settings…</p>';
    const q = state.allQuery.trim().toLowerCase();
    const pageSaid = state.allSaid.get('');
    const pending = d.restartPending || [];
    const restart = pending.length
      ? `<div class="adv-note cfg-restart">Changed since the daemon started, and waiting for a restart: ${pending
          .map((k) => `<code>${esc(k)}</code>`)
          .join(', ')}.
          <button class="adv-btn primary" data-cfg-restart>Restart the daemon</button></div>`
      : '';
    const groups = (d.groups || [])
      .map((g) => {
        const shown = g.keys.some((k) => cfgMatches(k, q));
        return `<section class="settings-group cfg-group" data-cfg-group${shown ? '' : ' hidden'}>
          <h3>${esc(g.name)} <span class="cfg-count">${g.keys.length}</span></h3>
          ${g.keys.map(cfgRow).join('')}
        </section>`;
      })
      .join('');
    const log = d.log?.length
      ? `<section class="settings-group cfg-log"><h3>Changes made from here</h3><ul>${d.log.map(cfgLogRow).join('')}</ul></section>`
      : '';
    const total = (d.groups || []).reduce((n, g) => n + g.keys.length, 0);
    return `${pageSaid ? `<div class="adv-note${pageSaid.bad ? ' bad' : ''}">${esc(pageSaid.text)}</div>` : ''}
      ${restart}
      <p class="subtitle">${total} keys in <code>${esc(d.path || 'config.json')}</code>, as docs/config.md documents them.
      Secrets show only whether they are set.</p>
      <input class="cfg-search" type="search" id="cfg-search" placeholder="Search keys and descriptions" autocomplete="off" value="${esc(state.allQuery)}">
      ${groups}
      ${log}
      <p class="subtitle cfg-foot">Not every key waits for a restart, and not every reader re-reads on each use —
      if a change does not show, <button class="adv-btn" data-cfg-restart>Restart the daemon</button></p>`;
  }

  /** Hide what the search does not match, in place — no repaint, so the keyboard stays up. */
  function allFilter() {
    const q = state.allQuery.trim().toLowerCase();
    const keys = new Map();
    for (const g of state.all?.groups || []) for (const k of g.keys) keys.set(k.key, k);
    for (const sec of out.querySelectorAll('[data-cfg-group]')) {
      let any = false;
      for (const row of sec.querySelectorAll('[data-cfg-key]')) {
        const k = keys.get(row.dataset.cfgKey);
        const hit = Boolean(k && cfgMatches(k, q));
        row.hidden = !hit;
        any = any || hit;
      }
      sec.hidden = !any;
    }
  }

  const allKey = (key) => (state.all?.groups || []).flatMap((g) => g.keys).find((k) => k.key === key) || null;

  /** One write: a key's new value, a reset, a revert, or the restart. */
  async function allWrite(body, sayOn, btn) {
    const was = btn?.textContent;
    if (btn) {
      btn.disabled = true;
      btn.textContent = '…';
    }
    try {
      const r = await api('/api/config', { method: 'POST', body: JSON.stringify(body) });
      if (body.action === 'restart') {
        state.allSaid.set('', { text: 'Restarting — this page answers again once the daemon is back. Press ⟳ then.' });
        render();
        return;
      }
      if (body.key) state.allDrafts.delete(body.key);
      state.allSaid.set(sayOn, {
        text: !r.changed ? 'Nothing to change — it already says that.' : r.restart ? 'Saved. It takes effect after a restart.' : 'Saved, and applied to the running daemon.',
      });
      await loadAll();
    } catch (err) {
      state.allSaid.set(sayOn, { text: err.message, bad: true });
      if (btn) {
        btn.textContent = was;
        btn.disabled = false;
      }
    }
    render();
  }

  /** The All settings page's presses. True when one was handled. */
  function allClick(e) {
    const summary = e.target.closest('[data-cfg-key] > summary');
    if (summary) {
      // Not prevented: the browser opens the details, and this only remembers it did.
      const key = summary.parentElement.dataset.cfgKey;
      if (state.allOpen.has(key)) state.allOpen.delete(key);
      else state.allOpen.add(key);
      return true;
    }
    const save = e.target.closest('[data-cfg-save]');
    if (save) {
      e.preventDefault();
      const key = save.dataset.cfgSave;
      const k = allKey(key);
      if (!k) return true;
      const input = out.querySelector(`[data-cfg-input="${key}"]`);
      const text = state.allDrafts.has(key) ? state.allDrafts.get(key) : input ? input.value : cfgDraft(k);
      let value;
      try {
        value = cfgParse(k, text);
      } catch (err) {
        state.allSaid.set(key, { text: err.message, bad: true });
        render();
        return true;
      }
      allWrite({ key, value }, key, save);
      return true;
    }
    const reset = e.target.closest('[data-cfg-reset]');
    if (reset) {
      e.preventDefault();
      allWrite({ key: reset.dataset.cfgReset, reset: true }, reset.dataset.cfgReset, reset);
      return true;
    }
    const revert = e.target.closest('[data-cfg-revert]');
    if (revert) {
      e.preventDefault();
      allWrite({ revert: revert.dataset.cfgRevert }, '', revert);
      return true;
    }
    const restart = e.target.closest('[data-cfg-restart]');
    if (restart) {
      e.preventDefault();
      if (typeof confirm === 'function' && !confirm('Restart the beadcause daemon? Every open page loses it for a few seconds.')) return true;
      allWrite({ action: 'restart' }, '', restart);
      return true;
    }
    return false;
  }

  /** Typing: the search filters in place; an editor's text is held as a draft. */
  function allInput(e) {
    if (e.target.closest('#cfg-search')) {
      state.allQuery = e.target.value;
      allFilter();
      return true;
    }
    const input = e.target.closest('[data-cfg-input]');
    if (input) {
      state.allDrafts.set(input.dataset.cfgInput, input.value);
      return true;
    }
    return false;
  }

  /* ---------------------------------------------------------- the advocate's page

     Everything on the Advocates view that *changes* what an advocate does — capacity,
     Pause, Reclaim sessions, Forget attempts, Turn off — and its full status: the counts
     and the launchd and build lines. The same endpoint (`POST /api/advocate`) and the
     same actions as public/monitor.js, so a press here is the press there. What stays on
     the Advocates view is what is *happening*: the sessions each one has open, the
     epics, the held beads one by one. Phase 3 (bc-qzng7.3) folds that view into Work and
     takes these controls off it; until then they are on both, deliberately, because
     taking them off the console before Work exists would leave the console unable to
     answer the thing it shows you.

     Its own copy of the stepper rather than a call into the console's, because the two
     files are separate views with separate state and the console's is not exported —
     the hold-until-Apply behaviour is the part worth copying exactly, and it is.
  */

  /** The global stepper's key; a repo's is `ws:<name>`, as on the console. */
  const GLOBAL_STEP = 'global';
  const stepWs = (key) => (key === GLOBAL_STEP ? undefined : key.slice(3));
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

  Object.assign(state, {
    /** `/api/work`, read only while the Advocate page is up. */
    work: null,
    workError: null,
    /** What the last press on this page said. */
    advSaid: null,
    /** Stepped but not yet applied, by stepper key. */
    pendingLimits: new Map(),
    applyingLimits: new Set(),
    limitErrors: new Map(),
  });

  async function loadWork() {
    try {
      state.work = await api('/api/work');
      state.workError = null;
      state.observing = state.observing || Boolean(state.work?.observing);
    } catch (err) {
      state.workError = err.message;
    }
  }

  function liveLimit(key) {
    if (key === GLOBAL_STEP) return state.work?.globals?.maxWorkers ?? null;
    return (state.work?.advocates || []).find((a) => a.workspace === stepWs(key))?.limit ?? null;
  }

  /** `−  3  +  Apply`, held until Apply — the console's `limitControl`, same markup. */
  function stepper(key, live, ceiling, title) {
    const want = state.pendingLimits.has(key) ? state.pendingLimits.get(key) : live;
    const busy = state.applyingLimits.has(key);
    const moved = want !== live;
    const step = (delta, label, atEnd) =>
      `<button class="adv-btn adv-step" data-step="${esc(key)}" data-value="${want + delta}" data-ceiling="${ceiling}"${
        atEnd || busy ? ' disabled' : ''
      }>${label}</button>`;
    return `<span class="adv-limit${moved ? ' pending' : ''}" title="${esc(title)}">
      ${step(-1, '−', want <= 1)}<b>${want}</b>${step(1, '+', want >= ceiling)}
      ${
        moved
          ? `<button class="adv-btn adv-apply primary" data-apply="${esc(key)}"${busy ? ' disabled' : ''}>${busy ? '…' : 'Apply'}</button>`
          : ''
      }
    </span>${state.limitErrors.has(key) ? `<div class="adv-note bad">${esc(state.limitErrors.get(key))}</div>` : ''}`;
  }

  /** The advocate's state in a few words — the console's `stateOf`, without the epic detail. */
  function advState(a) {
    const coders = (a.workers || []).filter((w) => !w.planning).length;
    if (a.draining) return { text: 'switched off', tone: 'held' };
    if (a.error) return { text: `cannot read the tracker — ${a.error}`, tone: 'bad' };
    if (a.paused) return { text: `paused · ${plural(a.queue || 0, 'bead')} ready`, tone: 'held' };
    if (a.quiet) return { text: 'quiet hours · watching, not launching', tone: 'held' };
    if (coders) return { text: `${coders} of ${plural(a.limit, 'session')}`, tone: 'live' };
    if (a.queue) return { text: `${plural(a.queue, 'bead')} ready, none picked up`, tone: 'warn' };
    return { text: 'clear — no ready beads', tone: '' };
  }

  /** The counts, every one — the eleven that leave the Work view in phase 3 land here. */
  function advCounts(w, a) {
    const c = w?.counts || {};
    const len = (k) => (a && Array.isArray(a[k]) ? a[k].length : 0);
    const rows = [
      ['open', c.open],
      ['ready', c.ready],
      ['held for endorsement', c.held],
      ['in progress', c.inProgress],
      ['blocked', c.blocked],
      ['for the advocate', a?.queue],
      ['below the priority floor', a?.deferredByPriority],
      ['waiting on their children', len('heldByChildren')],
      ['waiting on a decision', len('heldByUndecided')],
      ['given up on', len('givenUp')],
      ['closed', c.closed],
    ].filter(([, n]) => typeof n === 'number');
    if (!rows.length) return '';
    return `<dl class="settings-counts">${rows
      .map(([what, n]) => `<div${n ? '' : ' class="dim"'}><dt>${esc(what)}</dt><dd>${n}</dd></div>`)
      .join('')}</dl>`;
  }

  /** One repo's advocate: its state, every control, its counts. */
  function advCard(name, w, a, r) {
    if (!a) {
      const sw = !r ? '' : r.can
        ? `<button class="adv-btn primary" data-adv="enable" data-ws="${esc(name)}" title="Give this repo an advocate: it watches the ready queue and opens a Claude session on this Mac for each bead it picks up, without asking.">Turn on</button>`
        : `<span class="adv-why">${esc(r.why)}</span>`;
      return `<article class="card work-card mon-card plain">
        <div class="work-head"><h2>${esc(name)}</h2><span class="mon-state dim">no advocate</span></div>
        ${sw ? `<div class="space-btns">${sw}</div>` : ''}
        ${advCounts(w, null)}
      </article>`;
    }
    const st = advState(a);
    const gaveUp = a.givenUp || [];
    const sessions = w?.sessions || [];
    const turnOff = !r ? '' : r.can
      ? `<button class="adv-btn" data-adv="disable" data-ws="${esc(name)}" title="Take this advocate away. Nothing new is launched; the sessions it has already opened are left to finish.">Turn off</button>`
      : `<span class="adv-why">${esc(r.why)}</span>`;
    const controls = a.draining
      ? [r?.can ? `<button class="adv-btn primary" data-adv="enable" data-ws="${esc(name)}">Turn on</button>` : '']
      : [
          stepper(
            `ws:${name}`,
            a.limit,
            a.ceiling || 9,
            a.globalHeld
              ? `${a.limit} sessions at once — but the Mac-wide cap is ${a.globalMax}, so this repo will not get more than that`
              : 'How many sessions this advocate may open at once — one iTerm window each, on this Mac'
          ),
          `<button class="adv-btn" data-adv="${a.paused ? 'resume' : 'pause'}" data-ws="${esc(name)}">${a.paused ? 'Resume' : 'Pause'}</button>`,
          (a.workers || []).length || sessions.length
            ? `<button class="adv-btn" data-adv="reclaim" data-ws="${esc(name)}" title="Ask each open session whether it is still working. Windows that have gone give their slots back.">Reclaim sessions</button>`
            : '',
          `<button class="adv-btn" data-adv="forget" data-ws="${esc(name)}" title="${esc(
            gaveUp.length
              ? `Clear attempt counters so beads it gave up on are eligible again:\n${gaveUp.map((h) => `${h.id} — ${h.title || 'untitled'} (${h.attempts})`).join('\n')}`
              : 'Clear attempt counters so beads it gave up on are eligible again. It has not given up on anything.'
          )}">Forget attempts${gaveUp.length ? ` (${gaveUp.length})` : ''}</button>`,
          turnOff,
        ];
    return `<article class="card work-card mon-card">
      <div class="work-head"><h2>${esc(name)}</h2><span class="mon-state ${st.tone}">${esc(st.text)}</span></div>
      <div class="space-btns adv-controls">${controls.filter(Boolean).join('')}</div>
      ${advCounts(w, a)}
    </article>`;
  }

  /** launchd and the build — plumbing, behind details unless one of them is wrong. */
  function plumbingHtml(data) {
    const svc = data.service;
    const rt = data.router;
    if (!svc && !rt) return '';
    const line = (ok, text) => `<div class="svc ${ok ? 'ok' : 'bad'}"><span class="svc-dot">${ok ? '✓' : '⚠'}</span><span>${text}</span></div>`;
    const lines = [
      svc
        ? svc.ok
          ? line(true, `launchd runs <code>${esc(svc.label || svc.program || 'nothing')}</code> — hot-swap live`)
          : line(false, `HOT-SWAP IS NOT LIVE — ${esc(svc.detail || svc.code || '')}${svc.fix ? ` · fix it: <code>${esc(svc.fix)}</code>` : ''}`)
        : '',
      rt
        ? rt.ok
          ? line(true, `serving build <code>${esc(rt.build || '?')}</code>${rt.pid ? ` from pid ${esc(rt.pid)}` : ''}`)
          : line(false, `${esc(rt.summary || rt.code || 'the build is not current')}${rt.fix ? ` · <code>${esc(rt.fix)}</code>` : ''}`)
        : '',
    ].join('');
    const bad = (svc && !svc.ok) || (rt && !rt.ok);
    return `<details class="settings-details"${bad ? ' open' : ''}><summary>Details — launchd and the build</summary>${lines}</details>`;
  }

  function advocateHtml() {
    if (state.workError && !state.work) return `<p class="subtitle">${esc(state.workError)}</p>`;
    const data = state.work;
    if (!data) return '<p class="subtitle space-none">Reading the advocates…</p>';
    const inSpace = (ws) => window.beadcause?.space?.matches?.(ws) ?? true;
    const advs = new Map((data.advocates || []).filter((a) => inSpace(a.workspace)).map((a) => [a.workspace, a]));
    const works = new Map((data.workspaces || []).map((w) => [w.name, w]));
    const roster = new Map((data.roster || []).map((r) => [r.workspace, r]));
    const names = [...new Set([...(data.workspaces || []).map((w) => w.name).filter(inSpace), ...advs.keys()])];
    // Advocated repos first, the way the console orders them: those are what you came to change.
    names.sort((x, y) => Number(advs.has(y)) - Number(advs.has(x)) || x.localeCompare(y));
    const g = data.globals;
    const global = g
      ? `<div class="svc ok svc-set"><span class="svc-dot">⚙</span><span><b>${g.live + (g.resolvers || 0)}</b> of ${plural(
          g.maxWorkers,
          'session'
        )} open across every advocate on this Mac</span>${stepper(
          GLOBAL_STEP,
          g.maxWorkers,
          g.ceiling || 36,
          'The total across every advocate on this Mac, whatever any one repo’s own limit says'
        )}</div>`
      : '';
    return `${state.advSaid ? `<div class="adv-note${state.advSaid.bad ? ' bad' : ''}">${esc(state.advSaid.text)}</div>` : ''}
      ${global}
      ${names.map((n) => advCard(n, works.get(n), advs.get(n), roster.get(n))).join('') || '<p class="subtitle">No repo in this space.</p>'}
      ${plumbingHtml(data)}
      <p class="subtitle">The sessions each advocate has open, its epics and its held beads are on the
      <a href="${esc(route?.hashFor ? route.hashFor('advocates') || '/monitor' : '/monitor')}">Advocates</a> view.</p>`;
  }

  /** A press on one of the advocate's buttons — the console's `control`. */
  async function advControl(ws, action, btn) {
    const was = btn.textContent;
    btn.disabled = true;
    btn.textContent = '…';
    try {
      await api('/api/advocate', { method: 'POST', body: JSON.stringify({ workspace: ws, action }) });
      state.advSaid = null;
      await loadWork();
    } catch (err) {
      btn.textContent = was;
      btn.disabled = false;
      state.advSaid = { text: `${ws}: ${err.message}`, bad: true };
    }
    render();
  }

  function stepLimit(key, want, ceiling) {
    if (state.applyingLimits.has(key)) return;
    const live = liveLimit(key);
    const next = Math.max(1, Math.min(Number(want) || 1, Number.isFinite(ceiling) ? ceiling : Infinity));
    if (live != null && next === live) state.pendingLimits.delete(key);
    else state.pendingLimits.set(key, next);
    state.limitErrors.delete(key);
    render();
  }

  async function applyLimit(key) {
    const want = state.pendingLimits.get(key);
    if (want == null || state.applyingLimits.has(key)) return;
    state.applyingLimits.add(key);
    state.limitErrors.delete(key);
    render();
    try {
      await api('/api/advocate', {
        method: 'POST',
        body: JSON.stringify({ workspace: stepWs(key), action: key === GLOBAL_STEP ? 'globalLimit' : 'limit', value: Number(want) }),
      });
      state.pendingLimits.delete(key);
      await loadWork();
    } catch (err) {
      state.limitErrors.set(key, err.message);
    }
    state.applyingLimits.delete(key);
    render();
  }

  /** The Settings screen's own presses. True when one was handled. */
  function advClick(e) {
    const step = e.target.closest('[data-step]');
    if (step) {
      e.preventDefault();
      stepLimit(step.dataset.step, Number(step.dataset.value), Number(step.dataset.ceiling));
      return true;
    }
    const apply = e.target.closest('[data-apply]');
    if (apply) {
      e.preventDefault();
      applyLimit(apply.dataset.apply);
      return true;
    }
    const adv = e.target.closest('[data-adv]');
    if (adv) {
      e.preventDefault();
      advControl(adv.dataset.ws, adv.dataset.adv, adv);
      return true;
    }
    if (e.target.closest('[data-account]')) {
      e.preventDefault();
      window.beadcause?.account?.open?.();
      return true;
    }
    if (e.target.closest('[data-native-notify]')) {
      e.preventDefault();
      window.beadcause?.account?.openNotifications?.();
      return true;
    }
    if (e.target.closest('[data-desk-notify]')) {
      e.preventDefault();
      // Inside the click, because Chrome asks for permission only in answer to one.
      Promise.resolve(window.beadcause?.desknotify?.toggle?.()).finally(render);
      return true;
    }
    return false;
  }

  /** Whatever the address names: the list, or one page of it. */
  /* --------------------------------------------------------------- Appearance

     bc-pezzm. The colour palette, per device: follow the phone, light, dark, or a custom
     palette built on either. The mechanism is public/theme.js, which runs in every page's
     <head>; this is only its editor. A colour input repaints the whole app as it moves
     (theme.js writes the token on <html>), so the page you are on is the preview. */

  const THEME_TOKENS = [
    ['bg', 'Page background'],
    ['surface', 'Cards and panels'],
    ['surface-2', 'Raised and pressed'],
    ['line', 'Hairlines and borders'],
    ['text', 'Text'],
    ['prose', 'Long-form text'],
    ['muted', 'Secondary text'],
    ['accent', 'Accent'],
    ['accent-ink', 'Text on accent'],
  ];
  /** The pairs that have to be read, and what each is drawn as. */
  const THEME_PAIRS = [
    ['text', 'bg', 'Text on the page'],
    ['prose', 'surface', 'Long-form text on a card'],
    ['muted', 'surface', 'Secondary text on a card'],
    ['accent-ink', 'accent', 'Text on an accent button'],
    ['accent', 'surface', 'Accent links on a card'],
  ];

  function lum(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
    if (!m) return null;
    const c = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  }
  function contrast(a, b) {
    const la = lum(a);
    const lb = lum(b);
    if (la == null || lb == null) return null;
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  }
  /** What a token is right now on this page — the override, else the sheet's own value. */
  const tokenNow = (t) => getComputedStyle(document.documentElement).getPropertyValue(`--${t}`).trim();

  function contrastHtml() {
    return THEME_PAIRS.map(([fg, bg, label]) => {
      const r = contrast(tokenNow(fg), tokenNow(bg));
      const ok = r != null && r >= 4.5;
      return `<li><div class="settings-row settings-row-note theme-pair" data-pair="${fg}:${bg}">
        <span class="theme-sample" style="background:var(--${bg});color:var(--${fg})" aria-hidden="true">Aa</span>
        <span class="settings-label"><span class="settings-name">${esc(label)}</span></span>
        <span class="theme-ratio ${ok ? 'ok' : 'low'}">${r == null ? '—' : `${r.toFixed(1)}:1`}${ok ? '' : ' · low'}</span>
      </div></li>`;
    }).join('');
  }

  function appearanceHtml() {
    const theme = window.beadcause?.theme;
    if (!theme) return '<p class="subtitle">This build of the page has no palette switch — reload to pick it up.</p>';
    const now = theme.get();
    const choice = (id, icon, title, sub) =>
      `<li><button type="button" class="settings-row" data-theme-pick="${id}" aria-pressed="${now === id}">
        <span class="settings-icon" aria-hidden="true">${icon}</span>
        <span class="settings-label"><span class="settings-name">${esc(title)}</span><span class="settings-sub">${esc(sub)}</span></span>
        <span class="theme-check" aria-hidden="true">${now === id ? '✓' : ''}</span>
      </button></li>`;
    const head = `${group('Palette · this device', [
      choice('auto', '🌗', 'Automatic', 'Follow the phone’s light or dark setting'),
      choice('light', '☀️', 'Light', 'Dark text on a light page, whatever the phone says'),
      choice('dark', '🌙', 'Dark', 'Light text on a dark page, whatever the phone says'),
      choice('custom', '🎨', 'Custom', 'Your own colours, on a light or dark base'),
    ])}`;
    const checks = `<section class="settings-group"><h3>Readability</h3><ul>${contrastHtml()}</ul>
      <p class="subtitle theme-note">4.5:1 is the floor for reading text comfortably. Every page of the app uses these colours.</p></section>`;
    if (now !== 'custom') return head + checks;

    const c = theme.custom();
    const presets = theme.presets();
    const start = `<section class="settings-group"><h3>Start from</h3>
      <div class="theme-presets">${Object.entries(presets)
        .map(
          ([id, p]) =>
            `<button type="button" class="theme-preset" data-theme-preset="${id}">
              <span class="theme-preset-sw" style="background:${p.tokens.bg};color:${p.tokens.text};border-color:${p.tokens.line}">Aa<i style="background:${p.tokens.accent}"></i></span>
              <span>${esc(p.label)}</span></button>`
        )
        .join('')}
        <button type="button" class="theme-preset" data-theme-preset="@light"><span class="theme-preset-sw" style="background:#f6f7f9;color:#16202b;border-color:#d9e0e8">Aa<i style="background:#0f766e"></i></span><span>Plain light</span></button>
        <button type="button" class="theme-preset" data-theme-preset="@dark"><span class="theme-preset-sw" style="background:#0b0f14;color:#e6edf5;border-color:#263140">Aa<i style="background:#5eead4"></i></span><span>Plain dark</span></button>
      </div></section>`;
    const base = `${group('Base', [
      `<li><div class="settings-row settings-row-note">
        <span class="settings-icon" aria-hidden="true">◐</span>
        <span class="settings-label"><span class="settings-name">Built on</span><span class="settings-sub">Status colours, diagrams and the terminal follow the base</span></span>
        <span class="theme-seg">
          <button type="button" data-theme-base="light" aria-pressed="${c.base === 'light'}">Light</button>
          <button type="button" data-theme-base="dark" aria-pressed="${c.base === 'dark'}">Dark</button>
        </span>
      </div></li>`,
    ])}`;
    const colours = `<section class="settings-group"><h3>Colours</h3><ul>${THEME_TOKENS.map(([t, label]) => {
      const set = Boolean(c.tokens[t]);
      const v = c.tokens[t] || theme.baseToken(t, c.base) || '#000000';
      return `<li><label class="settings-row theme-token">
        <input type="color" value="${esc(v)}" data-theme-token="${t}" aria-label="${esc(label)}">
        <span class="settings-label"><span class="settings-name">${esc(label)}</span><span class="settings-sub" data-theme-hex="${t}">${esc(v)}${set ? '' : ' · from the base'}</span></span>
        ${set ? `<button type="button" class="theme-reset" data-theme-reset="${t}">Reset</button>` : ''}
      </label></li>`;
    }).join('')}</ul></section>`;
    return head + start + base + colours + checks;
  }

  /** The clicks this page owns; true when it took one. */
  function appearanceClick(e) {
    const theme = window.beadcause?.theme;
    if (!theme) return false;
    const pick = e.target.closest('[data-theme-pick]');
    if (pick) {
      e.preventDefault();
      theme.set(pick.dataset.themePick);
      render();
      return true;
    }
    const preset = e.target.closest('[data-theme-preset]');
    if (preset) {
      e.preventDefault();
      const id = preset.dataset.themePreset;
      const p = id === '@light' ? { base: 'light', tokens: {} } : id === '@dark' ? { base: 'dark', tokens: {} } : theme.presets()[id];
      if (p) theme.setCustom(p);
      render();
      return true;
    }
    const base = e.target.closest('[data-theme-base]');
    if (base) {
      e.preventDefault();
      theme.setCustom({ ...theme.custom(), base: base.dataset.themeBase });
      render();
      return true;
    }
    const reset = e.target.closest('[data-theme-reset]');
    if (reset) {
      e.preventDefault();
      const c = theme.custom();
      delete c.tokens[reset.dataset.themeReset];
      theme.setCustom(c);
      render();
      return true;
    }
    return false;
  }

  /**
   * A colour input moving. Repaints by writing the token, and updates only this row's hex
   * and the readability lines in place: a full render would rebuild the input under the
   * finger and close the picker.
   */
  function appearanceInput(e) {
    const box = e.target.closest('[data-theme-token]');
    const theme = window.beadcause?.theme;
    if (!box || !theme) return false;
    const t = box.dataset.themeToken;
    const c = theme.custom();
    c.tokens[t] = box.value;
    theme.setCustom(c);
    const hex = out?.querySelector(`[data-theme-hex="${CSS.escape(t)}"]`);
    if (hex) hex.textContent = box.value;
    for (const li of out?.querySelectorAll('.theme-pair') || []) {
      const [fg, bg] = li.dataset.pair.split(':');
      const r = contrast(tokenNow(fg), tokenNow(bg));
      const ratio = li.querySelector('.theme-ratio');
      const ok = r != null && r >= 4.5;
      ratio.className = `theme-ratio ${ok ? 'ok' : 'low'}`;
      ratio.textContent = r == null ? '—' : `${r.toFixed(1)}:1${ok ? '' : ' · low'}`;
    }
    return true;
  }

  function appearanceSub() {
    const t = window.beadcause?.theme;
    const now = t ? t.get() : 'auto';
    return { auto: 'Automatic — follows the phone', light: 'Light', dark: 'Dark', custom: `Custom, on ${t ? t.custom().base : 'dark'}` }[now] || 'Light, dark or your own colours';
  }

  function pageHtml(p) {
    if (!p) return rootHtml();
    const body =
      p === 'space'
        ? spaceHtml('space')
        : p === 'repos'
          ? spaceHtml('repos')
          : p === 'advocate'
            ? advocateHtml()
            : p === 'notifications'
              ? notificationsHtml()
              : p === 'appearance'
                ? appearanceHtml()
              : p === 'machine'
                ? machineHtml()
                : p === 'pairing'
                  ? pairingHtml()
                  : p === 'all'
                  ? allHtml()
                  : referenceHtml();
    return pageShell(p, body);
  }

  /* ------------------------------------------------------------------- render */

  /**
   * The whole page: the card, and the observer's read-only treatment over it.
   *
   * One payload and one element, which is what makes this file a fraction of the size of
   * the console it came out of — there is no roster to guard against, no `bd` sweep to
   * have failed, and no second pane whose state could decide whether this one paints.
   */
  function render() {
    if (!out) return;
    out.innerHTML = pageHtml(page());
    // Which daemon am I looking at? Two consoles side by side are otherwise identical,
    // and the one that acts is not the one you have been pressing. `hidden` rather than
    // absent text: the live instance must show nothing at all, so a badge that failed to
    // render can never be mistaken for "not observing".
    if (observing) {
      observing.hidden = !state.observing;
      observing.title = state.observing
        ? 'This instance watches and never acts: no sessions, proposals, worktree sweeps, session logs, reply agents or pushes.'
        : '';
    }
    if (!state.observing) return;
    // Drawn rather than hidden — a control that vanished would read as a feature this
    // build does not have, where a disabled one with a title says which machine it
    // belongs to. The server refuses the write either way (see `POST /api/space`); this
    // is so the refusal is not something you find out by pressing.
    for (const el of out.querySelectorAll(
      '[data-space-set],[data-repo-set],[data-repo-base],input.repo-base,[data-space-day],[data-space-hours],[data-space-channel],#qh-from,#qh-to,#slack-channel,[data-adv],[data-step],[data-apply],[data-cfg-save],[data-cfg-reset],[data-cfg-revert],[data-cfg-restart],[data-cfg-input]'
    )) {
      el.disabled = true;
      el.title = 'This instance only watches — the settings belong to the daemon that acts.';
    }
  }

  /* --------------------------------------------------------------------- load */

  /**
   * The selected space's own configuration.
   *
   * Nothing to fetch while the picker is on All — there is no one space these would be
   * the settings of — and the card says so instead. `Other` is a 404 by design and its
   * message is drawn rather than swallowed: it is a group the picker offers, not a
   * thing with settings, and "why are there no controls" deserves a sentence.
   *
   * `observing` comes back on the same payload, so the read-only treatment is decided by
   * the request the page was making anyway rather than by a second one for one boolean.
   * A daemon too old to send it answers `undefined`, which is `false` — an instance that
   * acts, which is what every daemon that has never heard of the flag is.
   *
   * Which does mean the `⦿ observing` mark is not drawn while the picker is on All, since
   * that is the one state with no request to carry it. Left rather than fixed with a
   * second fetch: what the mark warns you about is a press reaching the wrong Mac, and on
   * All this page draws one sentence and no controls at all. It appears the moment a
   * space is picked, which is the moment there is something here to press.
   */
  async function loadSpace() {
    const name = spaceName();
    if (!name) {
      state.space = null;
      state.spaceError = null;
      return;
    }
    try {
      const detail = await api(`/api/space?space=${encodeURIComponent(name)}`);
      state.space = detail;
      state.observing = Boolean(detail.observing);
      state.spaceError = null;
    } catch (err) {
      state.space = null;
      state.spaceError = err.message;
    }
  }

  /**
   * What the page on screen needs, and nothing else.
   *
   * `/api/space` on every page — it is a read of the daemon's config object, it is what
   * the root list's subtitles come from, and it carries `observing`. `/api/work` only on
   * the Advocate page, because it is two `bd` calls per workspace and the other six
   * pages draw nothing from it.
   */
  async function load() {
    await Promise.all([
      loadSpace(),
      page() === 'advocate' ? loadWork() : null,
      page() === 'all' ? loadAll() : null,
      page() === 'pairing' ? loadPairing() : null,
    ]);
    render();
  }

  /**
   * Change one of the selected space's settings.
   *
   * One field per press, never the whole object: a read-modify-write from a payload
   * assembled before your thumb landed would put back whatever a *second* device changed
   * in between. The server patches, so a press says only what it means.
   *
   * The reply is the new detail, and it is adopted rather than re-fetched — it is the
   * one answer that is definitely post-write. `changed` is the daemon's own list of what
   * actually moved, which is shorter than the label promises exactly when it matters:
   * pressing Inherit on a field that was already inheriting changes nothing, and saying
   * "nothing to change" is more honest than a tick.
   */
  async function saveSpace(patch, btn, workspace = null) {
    const name = spaceName();
    if (!name) return;
    const was = btn?.textContent;
    if (btn) {
      btn.disabled = true;
      btn.textContent = '…';
    }
    try {
      const r = await api('/api/space', {
        method: 'POST',
        // `workspace` is what turns this into the repo row's write — one setting, this
        // repo only, outranking the space. Omitted entirely rather than sent as `null`
        // for the ordinary case, so a body that never mentions a repo cannot be read as
        // one that named an unusable one.
        body: JSON.stringify(workspace ? { space: name, workspace, settings: patch } : { space: name, settings: patch }),
      });
      state.space = r;
      state.spaceError = null;
      // Whatever was typed has either just been sent or has just been overruled by a
      // press on Never or Inherit. Either way the field goes back to showing what the
      // space now says, which is the only thing on this card that is true.
      state.slackDraft = null;
      state.spaceSaid = {
        text: r.changed?.length ? `${r.changed.join(', ')} changed` : 'nothing to change — it was already set that way',
      };
      // The picker's 🔕 comes off the same config this just wrote, and the server has
      // already refreshed its cached summary — but the bar in front of you is holding a
      // copy from the last poll, so it is told directly rather than left to catch up.
      window.beadcause?.space?.adopt({ spaces: await spaceRows() });
      render();
    } catch (err) {
      state.spaceSaid = { text: err.message, bad: true };
      if (btn) {
        btn.textContent = was;
        btn.disabled = false;
      }
      render();
    }
  }

  /** The picker's rows, refetched after a write that can have changed one of its flags. */
  async function spaceRows() {
    try {
      return (await api('/api/spaces')).spaces;
    } catch {
      // The bar keeps what it had. A stale 🔕 is a smaller wrong than a bar that
      // emptied itself because one refresh failed.
      return undefined;
    }
  }

  /* ------------------------------------------------------------------- events */

  /* The three inputs on this card, asked of the document rather than of `out`: the ids
     are unique on the page either way, and this is the lookup that stays right if the
     card is ever drawn somewhere else again. */
  const field = (id) => document.getElementById(id);

  const onClick = (e) => {
    if (appearanceClick(e)) return;
    // The space's own settings first: they carry their field on themselves, where the
    // repo rows below carry a workspace as well.
    const set = e.target.closest('[data-space-set]');
    if (set) {
      e.preventDefault();
      const raw = set.dataset.value;
      // `null` is the wire's "clear this key and follow the global", and a data
      // attribute can only carry the word — so it is turned back into the value here,
      // once, rather than being special-cased per field on the server.
      const value = raw === 'null' ? null : raw === 'true' ? true : raw === 'false' ? false : raw;
      saveSpace({ [set.dataset.spaceSet]: value }, set);
      return;
    }

    // The same three buttons on a repo row, and they must be matched *before* nothing
    // else claims them: they carry a workspace as well as a field, and the handler above
    // would have written the whole space's answer from a press meant for one repo.
    const repoSet = e.target.closest('[data-repo-set]');
    if (repoSet) {
      e.preventDefault();
      const raw = repoSet.dataset.value;
      const value = raw === 'null' ? null : raw === 'true' ? true : raw === 'false' ? false : raw;
      if (repoSet.dataset.repoSet === 'prBase') state.baseDraft = null;
      saveSpace({ [repoSet.dataset.repoSet]: value }, repoSet, repoSet.dataset.repo);
      return;
    }

    // The repo's base branch: typed, so read from the draft (or the box) like the Slack
    // channel. A blank Set is refused here for the channel's reason — Inherit is the
    // button beside it, and a blank that quietly meant Inherit is the card deciding.
    const base = e.target.closest('[data-repo-base]');
    if (base) {
      e.preventDefault();
      const repo = base.dataset.repo;
      const box = [...out.querySelectorAll('input.repo-base')].find((el) => el.dataset.repo === repo);
      const typed = ((state.baseDraft?.repo === repo ? state.baseDraft.text : box?.value) || '').trim();
      if (!typed) {
        state.spaceSaid = { text: 'Type a branch name, or press Inherit.', bad: true };
        render();
        return;
      }
      state.baseDraft = null;
      saveSpace({ prBase: typed }, base, repo);
      return;
    }

    const day = e.target.closest('[data-space-day]');
    if (day) {
      e.preventDefault();
      const days = state.space?.settings?.quietDays || [];
      const id = day.dataset.spaceDay;
      const next = days.includes(id) ? days.filter((d) => d !== id) : [...days, id];
      // An empty list clears the key rather than storing "quiet on no days", which is
      // the same thing to every reader and one more shape for the config to be in.
      saveSpace({ quietDays: next.length ? next : null }, day);
      return;
    }

    const hours = e.target.closest('[data-space-hours]');
    if (hours) {
      e.preventDefault();
      if (hours.dataset.spaceHours === 'clear') {
        saveSpace({ quietHours: null }, hours);
        return;
      }
      const from = field('qh-from')?.value;
      const to = field('qh-to')?.value;
      saveSpace({ quietHours: { from, to } }, hours);
      return;
    }

    const chan = e.target.closest('[data-space-channel]');
    if (chan) {
      e.preventDefault();
      const typed = (field('slack-channel')?.value || '').trim();
      // A blank field and a press on Set is the one gesture with no honest reading:
      // `""` is what Never writes and it is a *different* answer from Inherit, so
      // picking one of them here would be the card quietly deciding which. Both
      // buttons are an inch away.
      if (!typed) {
        state.spaceSaid = { text: 'Type a channel id, or press Never or Inherit.', bad: true };
        render();
        return;
      }
      saveSpace({ slackChannel: typed }, chan);
      return;
    }

    if (allClick(e)) return;
    advClick(e);
  };

  /* The one field on this page you type into, and it is held in `state` rather than read
     back out of the DOM: every press on this card repaints the whole thing, so a Set
     pressed after a Mute would otherwise find the input rebuilt and the id gone. The
     limit steppers on the console get the same treatment for the same reason. */
  const onInput = (e) => {
    if (appearanceInput(e)) return;
    if (allInput(e)) return;
    const box = e.target.closest('input.repo-base');
    if (box) {
      state.baseDraft = { repo: box.dataset.repo, text: box.value };
      return;
    }
    if (!e.target.closest('#slack-channel')) return;
    state.slackDraft = { space: spaceName(), text: e.target.value };
  };

  /* Where this device is, for anything mirroring it — but only outside the shell.
     public/history.js and public/releases.js report nothing here once they are a pane
     (their VIEW never reaches public/presence.js), and this file matches them rather
     than inventing a different answer for the one pane that still could: the mirror
     does not yet know how to distinguish "this device is on the Config pane" from "this
     device is on Home", and teaching it that is a shell-wide question, not this bead's.
     `config` is already one of `VIEWS` in lib/presence.js and already has a sentence in
     public/mirror.js from when this was a chip on the console; both go on being read
     correctly for the standalone document and are dead code for the pane until that
     question is answered. */
  const tellPresence = () =>
    window.beadcause?.presence?.report({ view: 'config', space: spaceName() || '', detail: spaceName() || 'every group' });

  /**
   * Everything this view does on the way up, in one function so the shell can time it.
   *
   * It was the last dozen lines of this IIFE and it still is on the document; what the
   * stager buys is the other case — a load that lands on Home builds this after the
   * first paint, and a load that lands on `/#config` builds it first and the inbox
   * after.
   *
   * Every registration is in here rather than at module scope, and that is the trap
   * this shape exists to avoid: `space.onChange` left outside would have the picker
   * announce itself before there was anything to repaint, and the click/input
   * listeners below would bind against a container a pending pane does not have.
   */
  function build() {
    out?.addEventListener('click', onClick);
    out?.addEventListener('input', onInput);

    /* ⟳. The page's own on the document; the app's, shared with every other view, in
       the shell — which is why the handler asks whether this pane is the one showing
       before it does anything. One tap must not read two views' settings and draw
       one of them. */
    const refreshBtn = document.getElementById('refresh');
    if (refreshBtn) {
      refreshBtn.addEventListener('click', () => {
        if (inShell && panes.showing() !== VIEW) return;
        load();
      });
    }

    /* The space picker moved, so this is a different space's config and it is fetched.
       Painted first all the same: the card says it is reading rather than sitting on
       the previous space's answers under the new space's name.

       The picker's *fine* level matters here too and costs nothing — `onlyRepo`
       narrows the repo panel to the one repo you pinned, which is a repaint with no
       fetch involved. */
    /* A row of the root list is a plain link to `#config?p=…`, so the back button walks
       out of a page the way it walked in. The shell tells this pane when its query moved
       under it — a row, a back, a deep link — and that is a different page to draw and,
       for the Advocate page, a fetch. The first one is read directly in `page()`. */
    panes?.onQuery?.((view) => {
      if (view !== VIEW) return;
      state.spaceSaid = null;
      state.advSaid = null;
      render();
      if (page() === 'advocate') loadWork().then(render);
      if (page() === 'all') loadAll().then(render);
      if (page() === 'pairing') loadPairing().then(render);
    });
    /* The account row's words arrive after the first paint, off `/api/accounts`. Only the
       root and This machine draw them, so only those repaint. */
    window.beadcause?.account?.onChange?.(() => {
      if (!page() || page() === 'machine') render();
    });

    window.beadcause?.space?.onChange(() => {
      state.spaceSaid = null;
      render();
      if (!inShell) tellPresence();
      load();
    });

    /* Draw whatever the picker already says before the first request lands: with no
       space selected that is the "pick a space" line, which is the final answer rather
       than a placeholder, and with one it is "Reading this space…". */
    if (!token && localStorage.getItem('beadcause.signedIn') !== '1') {
      // The whole page is behind the token, where on the console this card was one
      // pane of four and could afford to answer "no settings" in the daemon's words.
      // Said plainly instead, and said before anything is fetched: a screen of
      // controls under a 401 is a screen that looks broken rather than one that looks
      // locked.
      out.innerHTML = '<div class="empty"><strong>This device is not paired</strong>Open the inbox first.</div>';
      return;
    }
    render();
    load();
    if (!inShell) tellPresence();
  }

  /*
    Offered to the stager, and built here when there is no stager to take it — the
    `/config`, `/settings` and `/config.html` documents, or a service worker cache from
    before public/panestage.js existed. `register` answering false has to leave this
    file exactly as it was, which is why `build` is the function it would have called on
    its own rather than something only reachable through the shell.

    No `wake` and no `want`, unlike public/history.js and public/releases.js beside it:
    this view follows no event stream — nothing changes what it draws except a press on
    it or the picker moving — so there is nothing a poll could tell it that a fetch it
    already made did not. That is the same reasoning the header comment at the top of
    this file gives for why the page makes one request and no more. A cost of the choice:
    a setting changed on another device does not reach this pane until the picker moves
    or ⟳ is pressed, where the old document got a free read on every navigation back to
    it — the trade this whole epic is making, paid here rather than hidden.
  */
  if (!window.beadcause?.stage?.register?.(VIEW, { build })) build();

  /* What `scripts/space-check.mjs` drives to prove a repaint landing under your thumb
     cannot take a half-typed channel id away — the same door
     `window.beadcause.monitor.refresh` opens on the console. Nothing in the app calls it,
     and it is the whole of this page's public surface. */
  window.beadcause = window.beadcause || {};
  window.beadcause.config = { refresh: load };
})();
