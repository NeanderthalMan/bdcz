/* The dependency graph.
 *
 * beadcause draws this itself rather than framing `bd graph --html`, for the three
 * reasons in lib/graph.js. The two that shape this file:
 *
 * - **It is one bead's family, drawn once, where it belongs.** `/api/graph?id=` answers
 *   the bead, its parent, its siblings, its children and what it depends on, each
 *   tagged with a `role` (lib/graph.js `familyGraph`, bc-1kwl.40). The role *is* the
 *   layout: parent on top, the bead in a row with its siblings, children below,
 *   dependencies in a column to its left with arrows into it. `familyLayout` places
 *   every node in one pass, the view is fitted once, and nothing moves after that but
 *   a claimed bead's pulse. It used to be a force simulation fed five beads every
 *   130ms, refitting the camera on every batch — a graph that bounced for seconds
 *   before you could read it, which is bc-1kwl.41. There is no whole-workspace view
 *   any more: a graph is always a bead's.
 * - **A node is a way in, not a label.** bd's 130x40 boxes truncate every title.
 *   Tapping one here opens a card you can actually read, and that card opens the
 *   whole bead in a sheet.
 *
 * The third is what a phone forced, and the desktop never showed: a graph that fits
 * a phone is a graph too small to read — 128 beads fit at a thirteenth of full
 * size, where a title is 1.4px. So the fitted view stays and a circle in the
 * middle of it is magnified instead. See the loupe section below.
 *
 * The fourth, and the reason for the marks below: a graph where every node is
 * drawn the same way can only tell you what exists. Three channels separate what is
 * happening from that, and they are deliberately three different channels so none of
 * them can be mistaken for another:
 *
 * - **colour** is status, as it always was — the outline and the left bar.
 * - **motion** is now: a claimed bead pulses, and nothing else on the page moves.
 * - **contrast** is recency: what moved inside this session stays bright and carries
 *   a bar under its top edge, and the rest fades back.
 */
(() => {
  'use strict';

  const params = new URLSearchParams(location.search);
  const workspace = params.get('ws') || '';
  const bead = params.get('id') || '';
  const token = localStorage.getItem('beadcause.token') || '';

  const NODE_W = 132;
  const NODE_H = 40;
  const ZOOM_MIN = 0.15;    // the floor a finger can reach on its own
  const ZOOM_MAX = 3;
  const LOUPE_ACROSS = 3;   // beads that fit across the glass
  const LOUPE_MIN_M = 1.1;  // below this the glass shows what the screen already does

  const $ = (id) => document.getElementById(id);
  const main = $('graph-main');
  const titleEl = $('graph-title');
  const growth = $('growth');
  const growthText = $('growth-text');
  const emptyEl = $('empty');
  const reticleLabel = $('reticle-label');
  const card = $('card');
  const sheet = $('sheet');

  let laid = [];           // the nodes on the canvas, each with the (x, y) the layout gave it
  let family = null;       // the answer they came from, kept so a resize can lay it out again
  let selected = null;
  let userMoved = false;   // a pan or pinch stops a resize re-fitting the view under you

  /* --------------------------------------------------------------- theme */

  // Read from the stylesheet rather than duplicating hex here, so the graph
  // follows the app into light mode with nothing to keep in sync.
  const css = (name, fallback) =>
    getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

  const STATUS = () => ({
    open: css('--accent', '#5eead4'),
    in_progress: css('--warn', '#fbbf24'),
    blocked: css('--danger', '#f87171'),
    closed: css('--muted', '#8ba0b6'),
    deferred: css('--line', '#263140'),
  });
  const statusColor = (s) => STATUS()[s] || STATUS().open;

  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  // A comment author with any `(who)` taken back off, so `beadcause (carol@example.com)`
  // is recognised as beadcause. The rule is `writtenByDaemon` in lib/byline.js; it is
  // restated here rather than imported because nothing under public/ imports from lib/.
  const bylineBase = (author) => {
    const m = /^(.*?)\s*\(([^()]*)\)$/.exec(String(author || '').trim());
    return (m ? m[1] : String(author || '')).trim();
  };

  /* ------------------------------------------------------------------ ages */

  // Every age on this page is measured from the *server's* clock, sent with the
  // graph. The `moved` marks were decided server-side against the same instant, so
  // a phone a few minutes fast would otherwise print "2m" beside a bead the server
  // had already ruled too old to mark — the label and the mark disagreeing about
  // the same bead.
  let now = Date.now();
  // How far back "moved" was measured, as an age. Printed alongside the count,
  // because the count alone is not interpretable: "28 moved" reads as alarming or as
  // nothing at all depending on whether the window was ten minutes or a day, and a
  // session left open overnight makes the second one entirely possible.
  let movedWindow = '';

  /** Compact age. The badge on a node has room for three characters, not "3 hours ago". */
  const ago = (iso) => {
    const t = Date.parse(iso || '');
    if (!Number.isFinite(t)) return '';
    const m = Math.round((now - t) / 60000);
    if (m < 1) return '<1m';
    if (m < 60) return `${m}m`;
    const h = Math.round(m / 60);
    if (h < 24) return `${h}h`;
    const d = Math.round(h / 24);
    return d < 7 ? `${d}d` : `${Math.round(d / 7)}w`;
  };

  /* ----------------------------------------------------------------- api */

  async function api(path) {
    const res = await fetch(path, { headers: { 'x-beadcause-token': token } });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.error || `HTTP ${res.status}`);
    }
    return res.json();
  }

  /**
   * The write half of `api`, for the one thing this page can change about a bead.
   *
   * A graph is a reading surface, and every `POST` it makes is one you asked for while
   * looking at the bead it is about: `owner:<handle>`, the root an orphan is adopted
   * under, and — behind the sheet's ⋮ — the bead's own six editable fields. What it is
   * still deliberately not is a *queue*: nothing on this page endorses, revokes or
   * decides anything, which is why the edit card posts to `/api/bead/edit` rather than
   * to the verdict route beside it (lib/beadedit.js is the whole argument).
   */
  async function post(path, body) {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-beadcause-token': token },
      body: JSON.stringify(body),
    });
    const out = await res.json().catch(() => ({}));
    // `refused` as well as `error`: /api/bead/move answers a 409 with the engine's plan,
    // whose `refused` is the sentence saying why — and that sentence is what the card
    // shows, not `HTTP 409`.
    if (!res.ok) throw new Error(out.error || out.refused || `HTTP ${res.status}`);
    return out;
  }

  /**
   * The handles this browser may claim a bead for — whoever is signed in, and whoever
   * this Mac says it is.
   *
   * Asked once and cached, including the failure: `/auth/whoami` is unauthenticated and
   * cheap, but the sheet must not pay for it on every open, and a page that could not
   * reach it should draw the owner it already has rather than retry per tap.
   *
   * Two suggestions rather than one guess, and never a default. A phone signed in as one
   * person, held at a laptop configured as another, is an ordinary Tuesday here — and a
   * root stamped with the wrong owner is worse than an unowned one, because the second is
   * a state bc-rfnr.5's triage can see and the first reads as already decided.
   */
  let whoPromise = null;
  const whoami = () =>
    (whoPromise ||= fetch('/auth/whoami', { headers: { accept: 'application/json' } })
      .then((r) => r.json())
      .catch(() => ({})));

  function fail(msg, head = "Can't draw this graph") {
    growth.hidden = true;
    emptyEl.hidden = false;
    emptyEl.innerHTML = `<strong>${esc(head)}</strong>${esc(msg)}`;
  }

  /* -------------------------------------------------------------- canvas */

  const svg = d3.select('#canvas');
  let g, gCaptions, gLinks, gNodes, zoom;
  let loupe, loupeBack, loupeUse, loupeRim, reticle;
  let loupeR = 0;
  let loupeK = 1;
  let loupeOn = false;      // off until the family has been drawn and fitted
  let centred = null;       // the bead under the glass

  function resetCanvas() {
    svg.selectAll('*').remove();
    const defs = svg.append('defs');
    defs
      .append('marker')
      .attr('id', 'arrow')
      .attr('viewBox', '0 -5 10 10')
      .attr('refX', 8)
      .attr('refY', 0)
      .attr('markerWidth', 5)
      .attr('markerHeight', 5)
      .attr('orient', 'auto')
      .append('path')
      .attr('d', 'M0,-4L8,0L0,4')
      .attr('fill', css('--muted', '#8ba0b6'));

    defs.append('clipPath').attr('id', 'loupe-clip').append('circle').attr('r', 0);

    g = svg.append('g').attr('id', 'scene');
    gLinks = g.append('g').attr('class', 'links');
    // Over the lines, not under: the line up from a bead to its parent can pass a band's
    // caption, and the caption's halo (.gcap) breaks the line round the words.
    gCaptions = g.append('g').attr('class', 'captions');
    gNodes = g.append('g').attr('class', 'nodes');

    // The loupe is a second rendering of the very same scene — a <use> of it,
    // clipped to a circle. Nothing is laid out twice and nothing has to be kept
    // in sync: the copy is whatever the original is.
    loupe = svg.append('g').attr('class', 'loupe').attr('clip-path', 'url(#loupe-clip)').attr('pointer-events', 'none');
    loupeBack = loupe.append('circle').attr('class', 'loupe-back');
    loupeUse = loupe.append('use').attr('href', '#scene');
    loupeRim = svg.append('circle').attr('class', 'loupe-rim').attr('pointer-events', 'none');
    reticle = svg.append('g').attr('class', 'reticle').attr('pointer-events', 'none');
    reticle.append('path').attr('class', 'reticle-l');
    reticle.append('path').attr('class', 'reticle-r');

    zoom = d3
      .zoom()
      .scaleExtent([ZOOM_MIN, ZOOM_MAX])
      // A tap that moves a few pixels is still a tap. The nodes used to carry a d3-drag
      // whose clickDistance(8) did this for them; with nothing to drag, the zoom is what
      // sees the pointer first, and at its default of 0 a finger that is not perfectly
      // still would select nothing.
      .clickDistance(8)
      .on('start', (e) => {
        // Only a gesture counts. Programmatic fitting also fires 'zoom'.
        if (e.sourceEvent) userMoved = true;
      })
      .on('zoom', (e) => {
        g.attr('transform', e.transform);
        updateLoupe();
      });
    svg.call(zoom);
    // A tap on empty canvas puts the card away — the same gesture you'd expect
    // from any sheet, and it stops a stale card hovering over a graph you've
    // panned somewhere else.
    svg.on('click', (e) => {
      if (e.target === svg.node()) dismissCard();
    });
    // Inside the loupe you are looking at a magnified copy, and the copy takes no
    // pointer events — so without this a tap would fall through to whichever
    // speck happens to sit under your finger in the unmagnified scene, and select
    // the wrong bead. Capture the tap first and resolve it against what you can
    // actually see. Capture phase, so it runs before the nodes' own handlers.
    svg.node().addEventListener(
      'click',
      (e) => {
        if (!loupeOn) return;
        const box = main.getBoundingClientRect();
        const p = [e.clientX - box.left, e.clientY - box.top];
        const c = centre();
        if (Math.hypot(p[0] - c[0], p[1] - c[1]) > loupeR) return;
        e.stopPropagation();
        const hit = beadUnder(unmagnify(p));
        hit ? select(hit) : dismissCard();
      },
      true
    );
  }

  /* --------------------------------------------------------------- loupe */

  /*
   * A phone can hold the whole graph or it can hold a readable bead, never both:
   * 128 beads only fit by shrinking to a thirteenth, where a title is 1.4px. So
   * keep the fitted view — the shape of the work is worth seeing — and magnify a
   * circle in the middle of it, big enough for three beads across and the rows
   * above and below. You pan the graph under the glass rather than zooming in
   * and losing your place.
   *
   * The magnification is exact and needs no layout maths. Holding the centre of
   * the screen fixed and scaling everything about it by m is, in screen space,
   * `translate(c(1-m)) scale(m)` — so the loupe is that transform on a <use> of
   * the scene, and the scene keeps its own zoom transform underneath.
   */

  const centre = () => [main.clientWidth / 2, main.clientHeight / 2];

  /** Radius, and the scale the magnified copy is drawn at. */
  function loupeGeometry() {
    const w = main.clientWidth;
    const h = main.clientHeight;
    const r = Math.max(96, Math.min((w - 24) / 2, (h - 132) / 2, 190));
    // Three beads across the diameter, with a gap between them — and never past
    // 1:1, for the same reason the fit never magnifies: this is for reading what
    // is there, not for blowing three beads up to fill a phone.
    const k = Math.min(1, (2 * r) / (LOUPE_ACROSS * NODE_W + (LOUPE_ACROSS - 1) * 16));
    return { r, k };
  }

  /** How much the loupe magnifies what is under it, given the current zoom. */
  function loupeFactor() {
    const t = d3.zoomTransform(svg.node());
    return t.k > 0 ? loupeK / t.k : 1;
  }

  /** A point on screen, back through the magnification to where it really is. */
  function unmagnify(p) {
    const m = loupeFactor();
    const c = centre();
    return [(p[0] - c[0] * (1 - m)) / m, (p[1] - c[1] * (1 - m)) / m];
  }

  /** The bead whose box contains a screen point, or null. */
  function beadUnder(p) {
    const t = d3.zoomTransform(svg.node());
    const qx = (p[0] - t.x) / t.k;
    const qy = (p[1] - t.y) / t.k;
    for (const n of laid)
      if (Math.abs(n.x - qx) <= NODE_W / 2 && Math.abs(n.y - qy) <= NODE_H / 2) return n;
    return null;
  }

  /** The bead nearest the middle of the screen, if it is under the glass. */
  function beadAtCentre() {
    if (!laid.length) return null;
    const t = d3.zoomTransform(svg.node());
    const c = centre();
    const qx = (c[0] - t.x) / t.k;
    const qy = (c[1] - t.y) / t.k;
    const m = loupeFactor();
    let best = null;
    let bd = Infinity;
    for (const n of laid) {
      // Distance to the box rather than to the centre, so a wide bead you are
      // sitting on top of wins over a nearer neighbouring bead's midpoint.
      const dx = Math.max(Math.abs(n.x - qx) - NODE_W / 2, 0);
      const dy = Math.max(Math.abs(n.y - qy) - NODE_H / 2, 0);
      const d = Math.hypot(dx, dy);
      if (d < bd) {
        bd = d;
        best = n;
      }
    }
    // Only lock on to something actually inside the glass.
    return bd * t.k * m <= loupeR * 0.72 ? best : null;
  }

  function updateLoupe() {
    if (!loupe) return;
    const geo = loupeGeometry();
    loupeR = geo.r;
    loupeK = geo.k;
    const m = loupeFactor();
    const c = centre();

    // Below about a tenth of magnification the glass shows what the naked screen
    // already does, and a ring around nothing is just clutter.
    const on = loupeOn && m >= LOUPE_MIN_M;
    loupe.attr('display', on ? null : 'none');
    loupeRim.attr('display', on ? null : 'none');
    reticle.attr('display', on ? null : 'none');
    if (reticleLabel) reticleLabel.hidden = !on;
    if (!on) {
      if (gNodes) gNodes.selectAll('g.gn').classed('reticled', false);
      return;
    }

    svg.select('#loupe-clip circle').attr('cx', c[0]).attr('cy', c[1]).attr('r', loupeR);
    loupeBack.attr('cx', c[0]).attr('cy', c[1]).attr('r', loupeR);
    loupeUse.attr('transform', `translate(${c[0] * (1 - m)},${c[1] * (1 - m)}) scale(${m})`);
    loupeRim.attr('cx', c[0]).attr('cy', c[1]).attr('r', loupeR);

    updateReticle(m, c);
  }

  /** Frame the bead under the glass, and say which one it is. */
  function updateReticle(m, c) {
    const n = beadAtCentre();
    centred = n;
    gNodes.selectAll('g.gn').classed('reticled', (d) => d === n);

    const t = d3.zoomTransform(svg.node());
    // Where the bead is drawn inside the loupe: through the zoom, then through
    // the magnification. With no bead under the glass the brackets sit dead
    // centre at bead size, so the HUD still says what it is looking for.
    const sx = n ? m * t.applyX(n.x) + c[0] * (1 - m) : c[0];
    const sy = n ? m * t.applyY(n.y) + c[1] * (1 - m) : c[1];
    const w = (NODE_W * loupeK) / 2 + 5;
    const h = (NODE_H * loupeK) / 2 + 5;
    const arm = Math.min(h * 0.55, 12);
    reticle
      .select('.reticle-l')
      .attr('d', `M${sx - w + arm},${sy - h}H${sx - w}V${sy + h}H${sx - w + arm}`);
    reticle
      .select('.reticle-r')
      .attr('d', `M${sx + w - arm},${sy - h}H${sx + w}V${sy + h}H${sx + w - arm}`);

    if (reticleLabel) {
      reticleLabel.style.top = `${c[1] + loupeR + 12}px`;
      reticleLabel.innerHTML = n
        ? `<span class="pill id">${esc(n.id)}</span><span class="reticle-title">${esc(n.title || '')}</span>`
        : '<span class="reticle-hint">pan a bead into the glass</span>';
    }
  }

  /** Put a bead under the glass, keeping the zoom the fit chose. At once, not slid
   * there: it runs as part of the first frame, and a view that drifts after it has
   * been drawn is the thing bc-1kwl.41 took out. */
  function centreOn(n) {
    if (!n) return;
    const t = d3.zoomTransform(svg.node());
    const c = centre();
    const to = d3.zoomIdentity.translate(c[0] - n.x * t.k, c[1] - n.y * t.k).scale(t.k);
    svg.call(zoom.transform, to);
  }

  /** Given a scene extent and a viewport, the scale to fit one inside the other, the
   * scale-extent floor that follows it down, and the transform that centres the
   * scene. Pure — no DOM, no simulation — so this is what test/graphfit.mjs pins;
   * everything above it (measuring the scene) has to happen in a live SVG. */
  function fitTransform(x0, y0, x1, y1, w, h, zoomMin, zoomMax) {
    // Never zoom past 1:1. Fitting a small graph to the viewport would otherwise
    // blow six beads up to fill the screen, which looks like a bug rather than a
    // fit — the point of this is to get everything *in*, not to magnify.
    const k = Math.min(1, Math.min(w / (x1 - x0), h / (y1 - y0)));
    // `zoom.transform` isn't clamped by scaleExtent but every gesture is, so a
    // graph big enough to fit below the floor — acme's 128 beads land at 0.13
    // on a phone — opens on a view a finger can never get back to: the first
    // pinch out stops at 0.15 and half the graph is off screen for good. Let the
    // floor follow the fit down.
    const scaleFloor = Math.min(zoomMin, k);
    const tx = w / 2 - ((x0 + x1) / 2) * k;
    const ty = h / 2 - ((y0 + y1) / 2) * k;
    return { k, scaleFloor, tx, ty };
  }

  /** Frame the family, once it is drawn — and again on a resize, until the first pan or
   * pinch. Applied at once rather than eased: the layout is final when this runs, so
   * there is nothing to animate towards, and an easing camera is movement. */
  function fit() {
    if (userMoved || !laid.length) return;
    const pad = 40;
    // What is actually on screen, not what the box constant says it should be — a
    // long title runs past NODE_W/2 (clip(d.title, 20) at font-size 10.5, ~line 517)
    // and a claimed bead's pulse swells .gn-box's stroke to 4px, both landing only on
    // whichever bead is outermost. getBBox() sees the title overrun and excludes the
    // stroke (a client rect would include it), so pad only has to cover half of that
    // 4px stroke — 40 already does.
    const box = gNodes.node().getBBox();
    const x0 = box.x - pad;
    const x1 = box.x + box.width + pad;
    const y0 = box.y - pad;
    const y1 = box.y + box.height + pad;
    const w = main.clientWidth;
    const h = main.clientHeight;
    if (!w || !h || x1 <= x0 || y1 <= y0) return;
    const { k, scaleFloor, tx, ty } = fitTransform(x0, y0, x1, y1, w, h, ZOOM_MIN, ZOOM_MAX);
    zoom.scaleExtent([scaleFloor, ZOOM_MAX]);
    const t = d3.zoomIdentity.translate(tx, ty).scale(k);
    svg.call(zoom.transform, t);
  }

  /* -------------------------------------------------------------- layout */

  /**
   * Where every member of a bead's family goes, from its `role` alone — bc-1kwl.41.
   *
   * Three bands, stacked: the parent, then the bead in a row with its siblings, then its
   * children. Each band is a grid `cols` wide with every row centred on x = 0, so the
   * parent sits over the row it is the parent of. The dependencies stand in a column to
   * the left of the widest band, level with the bead, so their arrows come in from one
   * side and cross nothing.
   *
   * The bead takes the middle of the first sibling row, under its parent — or the left
   * end of it when it has dependencies, so their arrows reach it without passing behind a
   * sibling. Within a band the order is the ids', numerically, so `.2` comes before `.10`
   * and a family draws the same way every time it is opened.
   *
   * `cols` is the caller's choice (`chooseLayout`, below), because the right width is the
   * screen's: a desktop holds a bead and ten siblings in one row at full size, a phone
   * holds them two across in six rows at full size, and either reads without a pinch.
   *
   * Pure — no DOM, no d3 — so test/graphlayout.mjs slices it out of this file and runs it.
   * Answers a position per id, a caption per band, the extent they cover, and how many
   * rows the bead's own band took (one row means a line from it to its children crosses
   * nothing).
   */
  function familyLayout(nodes, cols, geo = {}) {
    const W = geo.w ?? 132;
    const H = geo.h ?? 40;
    const GAP_X = geo.gapX ?? 14;
    const GAP_Y = geo.gapY ?? 18;
    const BAND = geo.band ?? 44; // between bands, with room for the caption over the next
    const SIDE = geo.side ?? 60; // between the dependency column and the bands
    const per = Math.max(1, Math.floor(cols) || 1);

    const byRole = { self: [], parent: [], sibling: [], child: [], dependency: [] };
    for (const n of nodes) (byRole[n.role] || byRole.sibling).push(n);
    // A family always has its bead. A payload that somehow lost the role gets its first
    // node as the centre rather than a picture with no middle.
    if (!byRole.self.length && nodes.length) {
      const first = nodes[0];
      for (const r of Object.keys(byRole)) byRole[r] = byRole[r].filter((n) => n !== first);
      byRole.self.push(first);
    }
    const order = (a, b) => String(a.id).localeCompare(String(b.id), undefined, { numeric: true });
    for (const r of Object.keys(byRole)) byRole[r].sort(order);

    const self = byRole.self[0];
    const deps = byRole.dependency;
    const row = byRole.sibling.slice();
    if (self) row.splice(deps.length ? 0 : Math.floor((Math.min(per, row.length + 1) - 1) / 2), 0, self);

    const pos = new Map();
    const captions = [];
    const span = (n) => n * W + (n - 1) * GAP_X;
    let y = 0;
    let bands = 0;
    const band = (items, label) => {
      if (!items.length) return 0;
      if (bands++) y += BAND;
      const top = y;
      const rows = Math.ceil(items.length / per);
      for (let r = 0; r < rows; r++) {
        const line = items.slice(r * per, (r + 1) * per);
        line.forEach((n, i) => pos.set(n.id, { x: (i - (line.length - 1) / 2) * (W + GAP_X), y: y + H / 2 }));
        y += H + (r < rows - 1 ? GAP_Y : 0);
      }
      captions.push({ label, x: -span(Math.min(per, items.length)) / 2, y: top - 9 });
      return rows;
    };
    band(byRole.parent, byRole.parent.length > 1 ? 'parents' : 'parent');
    const selfRows = band(row, byRole.sibling.length ? 'this bead and its siblings' : 'this bead');
    band(byRole.child, byRole.child.length === 1 ? 'child' : 'children');

    if (deps.length && self) {
      const at = pos.get(self.id);
      const widest = Math.max(1, ...[byRole.parent, row, byRole.child].map((b) => Math.min(per, b.length)));
      const x = -span(widest) / 2 - SIDE - W / 2;
      const top = at.y - ((deps.length - 1) * (H + GAP_Y)) / 2;
      deps.forEach((n, i) => pos.set(n.id, { x, y: top + i * (H + GAP_Y) }));
      captions.push({ label: 'depends on', x: x - W / 2, y: top - H / 2 - 9 });
    }

    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const p of pos.values()) {
      x0 = Math.min(x0, p.x - W / 2);
      x1 = Math.max(x1, p.x + W / 2);
      y0 = Math.min(y0, p.y - H / 2);
      y1 = Math.max(y1, p.y + H / 2);
    }
    if (!pos.size) x0 = y0 = x1 = y1 = 0;
    return { pos, captions, extent: [x0, y0, x1, y1], selfRows };
  }

  /**
   * The width to lay a family out at: every column count from one up to the biggest band,
   * and whichever lets the fit draw it largest. A tie goes to the wider one, so a family
   * that fits at full size either way is drawn in rows rather than in a tower — which is
   * what puts a bead and ten siblings in one row on a desktop and two across on a phone.
   * `pad` is the margin `fit` adds round the scene. Pure, and sliced out with the one
   * above.
   */
  function chooseLayout(nodes, w, h, pad = 40) {
    const count = (r) => nodes.filter((n) => n.role === r).length;
    const most = Math.max(1, count('parent'), count('sibling') + 1, count('child'));
    let best = null;
    for (let c = 1; c <= most; c++) {
      const L = familyLayout(nodes, c);
      const [x0, y0, x1, y1] = L.extent;
      const k = Math.min(1, w / (x1 - x0 + 2 * pad), h / (y1 - y0 + 2 * pad));
      if (!best || k > best.k + 1e-3 || Math.abs(k - best.k) <= 1e-3) best = { ...L, k, cols: c };
    }
    return best;
  }

  /* --------------------------------------------------------------- draw */

  /** Where the line from a's centre to b's centre leaves b's box, a hair outside it — so
   * an arrowhead lands on the edge of the bead it points at, not under it. */
  function boxEdge(a, b) {
    const dx = a.x - b.x;
    const dy = a.y - b.y;
    if (!dx && !dy) return [b.x, b.y];
    const t = Math.min(
      dx ? (NODE_W / 2 + 3) / Math.abs(dx) : Infinity,
      dy ? (NODE_H / 2 + 3) / Math.abs(dy) : Infinity
    );
    return [b.x + dx * t, b.y + dy * t];
  }

  let captions = [];
  let selfRows = 1;

  /**
   * The lines worth drawing. Every link between two members arrives, but the band a bead
   * is in already says it is the parent's child — ten dashed lines fanning from the
   * parent to ten siblings would say it again, crossing every row beneath. So
   * `parent-child` is drawn only where it is the bead's own and crosses nothing: up to
   * its parent, and down to its children when its row is a single row. Everything else —
   * a `blocks` edge, wherever its ends are — is drawn, because nothing else says it.
   */
  function shownEdge(l) {
    if (l.type !== 'parent-child') return true;
    if (l.target.role === 'self') return true;
    return l.source.role === 'self' && selfRows <= 1;
  }

  /** Put every node, line and caption where the layout says. No animation: this is the
   * final picture the moment it runs. */
  function place() {
    gNodes.selectAll('g.gn').attr('transform', (d) => `translate(${d.x},${d.y})`);
    gLinks
      .selectAll('line')
      .attr('display', (d) => (shownEdge(d) ? null : 'none'))
      .each(function (d) {
        const [x1, y1] = boxEdge(d.target, d.source);
        const [x2, y2] = boxEdge(d.source, d.target);
        d3.select(this).attr('x1', x1).attr('y1', y1).attr('x2', x2).attr('y2', y2);
      });
    gCaptions
      .selectAll('text')
      .data(captions)
      .join('text')
      .attr('class', 'gcap')
      .attr('x', (d) => d.x)
      .attr('y', (d) => d.y)
      .text((d) => d.label);
  }

  /** Lay the family out for this screen, place it, and frame it. */
  function layout() {
    if (!laid.length) return;
    const L = chooseLayout(laid, main.clientWidth, main.clientHeight);
    for (const n of laid) {
      const p = L.pos.get(n.id) || { x: 0, y: 0 };
      n.x = p.x;
      n.y = p.y;
    }
    captions = L.captions;
    selfRows = L.selfRows;
    place();
    fit();
  }

  function paint(nodes, links) {
    gLinks
      .selectAll('line')
      .data(links)
      .enter()
      .append('line')
      .attr('class', (d) => `gl ${d.type || ''}`)
      .attr('stroke', css('--line', '#263140'))
      .attr('stroke-width', 1.5)
      .attr('stroke-dasharray', (d) => (d.type === 'parent-child' ? '5,3' : null))
      .attr('marker-end', 'url(#arrow)');

    const entered = gNodes
      .selectAll('g.gn')
      .data(nodes, (d) => d.id)
      .enter()
      .append('g')
      // `now` is a bead an agent has claimed, `moved` one touched inside this
      // session, `self` the bead this graph was opened for. All styled in style.css
      // rather than here, so a node's state is one class instead of a pile of
      // attributes to keep in sync — and so the pulse can be a CSS animation.
      .attr(
        'class',
        (d) =>
          `gn${d.role === 'self' ? ' self' : ''}${d.status === 'in_progress' ? ' now' : ''}${d.moved ? ' moved' : ''}`
      )
      .style('cursor', 'pointer')
      .on('click', (e, d) => {
        e.stopPropagation();
        select(d);
      });

    // The bead you opened, ringed. A ring outside the box rather than a heavier outline:
    // the outline's width is the pulse's channel, and its colour is status.
    entered
      .filter((d) => d.role === 'self')
      .append('rect')
      .attr('class', 'gn-self')
      .attr('width', NODE_W + 12)
      .attr('height', NODE_H + 12)
      .attr('x', -NODE_W / 2 - 6)
      .attr('y', -NODE_H / 2 - 6)
      .attr('rx', 13);
    entered
      .append('rect')
      .attr('class', 'gn-box')
      .attr('width', NODE_W)
      .attr('height', NODE_H)
      .attr('x', -NODE_W / 2)
      .attr('y', -NODE_H / 2)
      .attr('rx', 9)
      .attr('fill', css('--surface-2', '#1c242e'))
      .attr('stroke', (d) => statusColor(d.status))
      .attr('stroke-width', 1.5);

    // The status bar, so colour survives at a zoom where the outline is a hairline.
    entered
      .append('rect')
      .attr('width', 4)
      .attr('height', NODE_H - 14)
      .attr('x', -NODE_W / 2 + 5)
      .attr('y', -(NODE_H - 14) / 2)
      .attr('rx', 2)
      .attr('fill', (d) => statusColor(d.status));

    entered
      .append('text')
      .attr('x', -NODE_W / 2 + 15)
      .attr('y', -1)
      .attr('fill', css('--text', '#e6edf5'))
      .attr('font-size', 10.5)
      .text((d) => clip(d.title, 20));

    entered
      .append('text')
      .attr('x', -NODE_W / 2 + 15)
      .attr('y', 12)
      .attr('fill', css('--muted', '#8ba0b6'))
      .attr('font-size', 8.5)
      .attr('font-family', 'ui-monospace, SFMono-Regular, Menlo, monospace')
      .text((d) => d.id);

    // Touched inside this session: a bar under the top edge, clear of every glyph on
    // the node. Drawn in `--text` rather than an accent because every colour here
    // already means a status, and `--text` is the one bright value that means none of
    // them — so it can't be misread as one.
    //
    // *Inside* the box rather than riding the edge: a claimed bead's outline swells to
    // 4px as it pulses, and a bar sitting on the edge spent half of every cycle
    // underneath it. The 3px inset clears the widest the stroke ever gets.
    entered
      .filter((d) => d.moved)
      .append('rect')
      .attr('class', 'gn-moved')
      .attr('x', -NODE_W / 2 + 10)
      .attr('y', -NODE_H / 2 + 3)
      .attr('width', NODE_W - 20)
      .attr('height', 2.5)
      .attr('rx', 1.5)
      .attr('fill', css('--text', '#e6edf5'));

    // Bottom right: who is on it while someone is, how stale it is the rest of the
    // time. The pulse already says "now", so spending the only spare room on the node
    // repeating that would buy nothing — where "claimed six hours ago by whom" and
    // "untouched for three weeks" are both things you can only learn here.
    entered
      .append('text')
      .attr('class', 'gn-badge')
      .attr('x', NODE_W / 2 - 8)
      .attr('y', 12)
      .attr('text-anchor', 'end')
      .attr('fill', (d) => (d.status === 'in_progress' ? statusColor(d.status) : css('--muted', '#8ba0b6')))
      .attr('font-size', 8.5)
      .text((d) => (d.status === 'in_progress' ? clip(d.actor || 'claimed', 10) : ago(d.updated_at)));
  }

  const clip = (s, n) => (String(s).length > n ? String(s).slice(0, n - 1) + '…' : String(s));

  /* ------------------------------------------------------------ summary */

  /** Is any of this live? Decides whether the summary is worth keeping on screen. */
  const inFlight = (all) => all.some((n) => n.status === 'in_progress' || n.moved);

  /**
   * The one line this view exists to produce: how big the graph is, and how much of
   * it is actually moving. It replaces the loading line in place, because once the
   * family is drawn this is what you wanted from it.
   */
  function summarise(all) {
    const working = all.filter((n) => n.status === 'in_progress').length;
    const moved = all.filter((n) => n.moved).length;
    const bits = [`${all.length} bead${all.length === 1 ? '' : 's'}`];
    if (working) bits.push(`${working} being worked`);
    if (moved) bits.push(movedWindow ? `${moved} moved in ${movedWindow}` : `${moved} moved`);
    return bits.join(' · ');
  }

  /**
   * Draw the family, all of it, once.
   *
   * Every node and every line goes on the canvas in this one call, the layout places
   * them, the view is fitted, and the glass goes up — in the same frame, so the first
   * picture you see is the last one. Only a resize lays it out again, and only until you
   * have panned or pinched it yourself.
   *
   * The links arrive as ids (lib/graph.js `familyGraph`); they are swapped for the node
   * objects here so a line can read both ends' positions and roles.
   */
  function drawFamily(nodes, links) {
    // Fading the untouched is only meaningful when something *was* touched, so the
    // switch for it goes on the container and the rule that dims is scoped to it.
    gNodes.classed('has-moved', nodes.some((n) => n.moved));

    const byId = new Map(nodes.map((n) => [n.id, n]));
    const edges = (links || [])
      .map((l) => ({ ...l, source: byId.get(l.source?.id ?? l.source), target: byId.get(l.target?.id ?? l.target) }))
      .filter((l) => l.source && l.target && l.source !== l.target);

    laid = nodes;
    paint(nodes, edges);
    layout();

    loupeOn = true;
    updateLoupe();
    // Only when the glass is actually up: then the bead you opened goes under it, which is
    // the whole reason you tapped through. With the glass down the family is already at a
    // readable size and the fit has it all in frame — moving it would only push an edge off.
    const self = nodes.find((n) => n.role === 'self');
    if (self && loupeFactor() >= LOUPE_MIN_M) {
      centreOn(self);
      updateLoupe();
    }
    main.dataset.drawn = '1';

    growth.hidden = false;
    growthText.textContent = summarise(nodes);
    // The summary is an answer, so it stays — but a family with nothing live in it has no
    // answer to keep, and the line gets out of the way.
    if (!inFlight(nodes)) setTimeout(() => (growth.hidden = true), 1600);
  }

  /* ---------------------------------------------------------- the card */

  /**
   * Which bead the glass is over, for the monitor's mirror.
   *
   * The graph is the one view where what you are looking at is not quite what you
   * navigated to: the page is a bead's family, the thing being read is whichever node
   * was last tapped. Both are published — the bead the page is about until something
   * is tapped, then the tapped one, so the mirror can put its full text beside it.
   */
  function publishView(d) {
    window.beadcause?.presence?.report({
      view: 'graph',
      workspace,
      id: d?.id || bead,
      key: d ? `${workspace}/${d.id}` : '',
      detail: d?.title || '',
    });
  }

  function select(d) {
    selected = d;
    publishView(d);
    gNodes.selectAll('g.gn').classed('on', (n) => n === d);
    $('card-id').textContent = d.id;
    $('card-status').textContent = String(d.status || '').replace('_', ' ');
    $('card-status').style.color = statusColor(d.status);
    const p = $('card-priority');
    p.textContent = d.priority != null ? `P${d.priority}` : '';
    p.hidden = d.priority == null;
    $('card-title').textContent = d.title || '';

    // The live line — who, for how long, doing what, and whether it moved inside this
    // session. Every part is optional and a bead nobody is on shows none of them: an
    // empty row of labels would take up the space and say less than nothing.
    const live = [];
    if (d.status === 'in_progress') {
      const who = d.actor ? `${d.actor} on it` : 'claimed';
      live.push(d.started_at ? `▸ ${who} for ${ago(d.started_at)}` : `▸ ${who}`);
    }
    if (d.phase) live.push(`${d.icon || '•'} ${d.phase.replace('_', ' ')}${d.detail ? ` — ${clip(d.detail, 44)}` : ''}`);
    if (d.moved) {
      const a = ago(d.updated_at);
      live.push(a === '<1m' ? 'moved just now' : `moved ${a} ago`);
    }
    const liveEl = $('card-live');
    liveEl.textContent = live.join(' · ');
    liveEl.hidden = !live.length;

    // The shape line: what kind of bead, what it holds up, and how long it has been
    // waiting. `blocks 3` on something nobody has touched in a month is the case this
    // is here to make visible.
    //
    // Both `blocks` and `waits` are counted off the graph's own typed edges by
    // `enrichGraph` (lib/graph.js), not taken from bd's `dependent_count` and
    // `dependency_count`. Those two count neighbours that have since closed — and, when
    // it is `bd show` filling them rather than `bd list`, the parent-child edge as well,
    // which is how an epic came to announce that it blocked its own children. Nought is
    // therefore a real answer here, and prints nothing at all.
    const meta = [];
    if (d.type) meta.push(d.type.replace('_', ' ').replace(/^./, (c) => c.toUpperCase()));
    if (d.blocks) meta.push(`blocks ${d.blocks}`);
    if (d.waits) meta.push(`waits on ${d.waits}`);
    if (d.comments) meta.push(`${d.comments} comment${d.comments === 1 ? '' : 's'}`);
    if (d.created_at) meta.push(`${ago(d.created_at)} old`);
    $('card-deps').textContent = meta.join(' · ');

    card.hidden = false;
    placeCard();
  }

  /** Keep the card near its node, but never off-screen or under the sheet. */
  function placeCard() {
    if (!selected || card.hidden) return;
    const t = d3.zoomTransform(svg.node());
    let x = t.applyX(selected.x);
    let y = t.applyY(selected.y);
    // A bead tapped through the glass is drawn magnified, so anchor the card
    // where you actually saw it rather than on the speck underneath.
    if (loupeOn) {
      const m = loupeFactor();
      const c = centre();
      const mx = m * x + c[0] * (1 - m);
      const my = m * y + c[1] * (1 - m);
      if (Math.hypot(mx - c[0], my - c[1]) <= loupeR) {
        x = mx;
        y = my;
      }
    }
    const w = card.offsetWidth;
    const h = card.offsetHeight;
    const maxX = main.clientWidth - w - 12;
    const maxY = main.clientHeight - h - 12;
    card.style.left = `${Math.max(12, Math.min(maxX, x - w / 2))}px`;
    card.style.top = `${Math.max(12, Math.min(maxY, y + NODE_H))}px`;
  }

  function dismissCard() {
    selected = null;
    publishView(null);
    card.hidden = true;
    if (gNodes) gNodes.selectAll('g.gn').classed('on', false);
  }

  $('card-dismiss').addEventListener('click', dismissCard);
  $('card-details').addEventListener('click', () => selected && openSheet(selected));

  /* --------------------------------------------------------- the sheet */

  /**
   * Same split, and the same default, as the inbox: a newline means a line break,
   * because a person typed it. bd's own fields are the exception — they arrive
   * hard-wrapped at ~78 columns and have to reflow, so they opt out with FROM_BD.
   */
  const FROM_BD = { breaks: false };
  const md = (text, { breaks = true } = {}) =>
    window.DOMPurify.sanitize(window.marked.parse(String(text || ''), { gfm: true, breaks }), {
      ADD_ATTR: ['target', 'rel'],
    });

  /**
   * Which sheet is on screen, as a number that goes up on every open.
   *
   * The links fetch below outlives the sheet that asked for it — tap a bead, read a
   * line, tap through to another, and the first answer is still in the air. Every async
   * append checks this before touching the DOM, so a slow reply lands nowhere rather
   * than under a bead it is not about.
   */
  let sheetSeq = 0;

  /**
   * Whether the closed children are folded away, remembered across sheets and reloads.
   *
   * Default is *shown*, which is the whole point of listing them: an epic whose finished
   * work is invisible reads as though it never started. The fold is for the other
   * reading — what is left — and the choice outlives the sheet, because making it again
   * on every bead is not a choice, it is a chore.
   */
  const HIDE_CLOSED_KEY = 'beadcause.childrenHideClosed';
  let hideClosed = localStorage.getItem(HIDE_CLOSED_KEY) === '1';

  /**
   * The bead the sheet is currently showing, exactly as `/api/bead` last described it.
   *
   * Held because two things need the bead after the paint and neither should re-ask for
   * it: the ⋮ (whose one item is disabled on a closed bead) and the edit card, which
   * prefills from here and which Cancel repaints from here. Cleared by `closeSheet` so a
   * menu can never be opened over the bead you were looking at a moment ago.
   */
  let sheetBead = null;

  async function openSheet(d) {
    sheet.hidden = false;
    sheet.classList.add('open');
    const seq = ++sheetSeq;
    $('sheet-id').textContent = d.id;
    $('sheet-body').innerHTML = '<div class="empty">Loading…</div>';
    await paintSheet(d.id, seq);
  }

  /**
   * Ask for one bead and draw it, with everything that arrives late.
   *
   * Lifted out of `openSheet` because a save has to do exactly this and nothing else:
   * the acceptance criterion is that the sheet repaints *from the server's answer rather
   * than from what was typed*, and the strongest reading of that is the one the route
   * cannot give on its own — `/api/bead/edit` answers `{changed, fields, title, …}`,
   * which is what moved, not what the bead now says. So the save re-reads the bead. It
   * costs one extra round trip and it is the only version of this that cannot drift:
   * `normalizeEdits` clamps what it was sent, the thread gains a line saying what
   * changed, and both of those are on the sheet a moment later because they came back
   * from `bd` rather than from the form.
   *
   * The sequence guard is `openSheet`'s, unchanged and for the same reason — an answer
   * for a bead you have since navigated away from is dropped rather than painted.
   */
  async function paintSheet(id, seq) {
    let full;
    try {
      full = await api(`/api/bead?workspace=${encodeURIComponent(workspace)}&id=${encodeURIComponent(id)}`);
    } catch (err) {
      if (seq === sheetSeq) {
        $('sheet-body').innerHTML = `<div class="empty"><strong>Can't load this bead</strong>${esc(err.message)}</div>`;
      }
      return;
    }
    if (seq !== sheetSeq) return;
    sheetBead = full;
    $('sheet-body').innerHTML = sheetHtml(full);
    // Deliberately not awaited. The sheet is on screen and readable at this line, and
    // what points at the bead is an addition to it — see loadLinks for what that buys.
    loadLinks(full, seq);
    // Same contract, same reason, and independent of it: whichever of the two answers
    // first lands first, and either failing leaves the other alone.
    loadSession(full, seq);
    // And the third. The owner is already drawn from the labels `/api/bead` returned —
    // this call only adds the buttons that change it, so a `/auth/whoami` that never
    // answers costs the sheet a control and never the fact.
    loadOwnerActions(full, seq);
    // And the fourth, on the beads that carry the row at all — see `adoptRowHtml`.
    loadAdoptActions(full, seq);
  }

  /**
   * The buttons, once we know what this browser may claim the bead *for*.
   *
   * Late and optional, exactly like `loadSession`: the row is already on screen saying
   * who owns the bead, and this adds the way to change it. A failed or slow
   * `/auth/whoami` therefore degrades to a sheet that reads correctly and cannot be
   * edited, which is the right way round — the opposite (a button drawn before we know
   * whose name is behind it) is how a root ends up owned by the wrong person.
   *
   * A handle that is already the owner gets no button. "Take it" on a bead you already
   * own is a control that cannot do anything, and the whole point of the row is to make
   * the difference between owned and unowned obvious at a glance.
   */
  async function loadOwnerActions(b, seq) {
    const row = $('sheet-owner');
    if (!row) return;
    const who = await whoami();
    if (seq !== sheetSeq) return;
    const slot = $('sheet-owner-acts');
    if (!slot) return;
    const owners = ownersOn(b);
    const suggestions = [who?.email, who?.me]
      .map((h) => String(h ?? '').trim().toLowerCase())
      .filter((h, i, all) => h && all.indexOf(h) === i && !owners.includes(h));
    const buttons = suggestions.map(
      (h) => `<button type="button" class="owner-btn" data-owner="${esc(h)}">${esc(h.split('@')[0])}</button>`
    );
    // Only when there is one to clear. A "nobody" button on an unowned bead is a button
    // whose whole effect is already true.
    if (owners.length) buttons.push('<button type="button" class="owner-btn is-clear" data-owner="">nobody</button>');
    if (!buttons.length) return;
    slot.innerHTML = buttons.join('');
    slot.addEventListener('click', async (ev) => {
      const btn = ev.target.closest('.owner-btn');
      if (!btn || btn.disabled) return;
      const wanted = btn.dataset.owner || '';
      // Every button, not just this one: a save in flight and a second thumb on the
      // neighbouring handle is two writes racing over one label, and the loser wins.
      for (const el of slot.querySelectorAll('.owner-btn')) el.disabled = true;
      try {
        const out = await post('/api/bead/owner', { workspace, id: row.dataset.id, owner: wanted });
        if (seq !== sheetSeq) return;
        // Repaint from what the server says the bead now carries rather than from what
        // was asked for — the two differ whenever somebody else moved it first.
        b.labels = [
          ...(b.labels || []).filter((l) => !String(l).toLowerCase().startsWith(OWNER_PREFIX)),
          ...(out.owners || []).map((h) => `${OWNER_PREFIX}${h}`),
        ];
        row.outerHTML = ownerRowHtml(b);
        loadOwnerActions(b, seq);
      } catch (err) {
        // On the row rather than as a toast: this is the one thing on the sheet you can
        // change, so a failure to change it belongs where the change was attempted.
        slot.innerHTML = `<span class="owner-err">${esc(err.message)}</span>`;
      }
    });
  }

  /**
   * Resolve the session row, once the sheet is already up — see `sessionRowHtml`.
   *
   * `loadLinks`'s contract, to the letter: not awaited by the caller, a failure that
   * changes the row rather than the sheet, and the sequence check that drops an answer
   * for a bead you have since navigated away from. The one difference is that a failure
   * here is *reported to the renderer* instead of being swallowed, because the row has
   * three states and "we asked and did not find out" is not the same one as "nothing
   * ran".
   *
   * `outerHTML` rather than `innerHTML`: the tappable state is an `<a>` and the other two
   * are `<div>`s, so the element itself has to change and not only what is inside it. The
   * replacement carries the same id, which is what lets this be written once and read as
   * idempotent.
   */
  async function loadSession(b, seq) {
    let arc;
    try {
      arc = await api(
        `/api/session-archive?workspace=${encodeURIComponent(workspace)}&id=${encodeURIComponent(b.id)}`
      );
    } catch {
      arc = { failed: true, sessions: [] };
    }
    if (seq !== sheetSeq) return;
    const slot = $('sheet-session');
    if (!slot) return;
    slot.outerHTML = sessionRowHtml(b.id, arc);
  }

  /**
   * What points at the bead, asked for after the sheet is up and appended when it lands.
   *
   * One call, two blocks: the children under it, and the beads waiting on it that are not
   * children. Both were the same hole in `bd show --json` — a `dependent_count` with no
   * rows behind it — so `/api/bead-links` answers both off one `bd dep list` and the
   * sheet's second round trip is still its only one.
   *
   * Everything here is arranged so the sheet never waits on that call and never breaks
   * over it. The caller does not await it, so a slow `bd` costs the blocks and not the
   * first screen. A failure is swallowed rather than shown, because replacing a sheet
   * you can already read with an error message would take the bead away over the part
   * of it that did not arrive. And an answer for a bead you have since navigated away
   * from is dropped on the sequence check.
   *
   * The `blocks N` pill goes when the rows arrive, and only then — the same rule the
   * `waits on N` pill follows, for the same reason. The count is what can be said before
   * the edges are in hand and a worse version of what they say afterwards: on an epic
   * every one of those dependents is a child, so "blocks 11" over a Children block
   * listing eleven beads is the sheet counting them twice under two names. A call that
   * fails leaves the pill alone, because then the count really is all there is.
   *
   * The toggle re-renders from the rows already in hand — folding the closed children
   * away is a question about what is on screen, not a new question for bd.
   */
  async function loadLinks(b, seq) {
    if (!hasDependents(b)) return;
    let data;
    try {
      data = await api(`/api/bead-links?workspace=${encodeURIComponent(workspace)}&id=${encodeURIComponent(b.id)}`);
    } catch {
      return;
    }
    if (seq !== sheetSeq) return;
    const kids = (data.children || []).filter(Boolean);
    const deps = (data.dependents || []).filter(Boolean);
    $('pill-blocks')?.remove();
    const slot = $('sheet-links');
    // Nothing to draw after all. Rare now that both halves land here — it takes a
    // payload whose only edges are ones this does not list — and it costs an empty slot,
    // which has no height.
    if (!slot || !(kids.length || deps.length)) return;
    const paint = () => {
      slot.innerHTML = dependentsHtml(deps) + childrenHtml(kids, hideClosed);
    };
    paint();
    slot.addEventListener('click', (ev) => {
      const btn = ev.target.closest('.kids-toggle');
      if (!btn) return;
      hideClosed = !hideClosed;
      if (hideClosed) localStorage.setItem(HIDE_CLOSED_KEY, '1');
      else localStorage.removeItem(HIDE_CLOSED_KEY);
      paint();
    });
  }

  /**
   * The bead's own sheet, rather than the graph around it — the link the gate
   * blockers in the inbox already use (`gateBlockersHtml`, public/app.js).
   *
   * `&open=1` is the whole point: landing on the graph and hunting for one node is a
   * tap that was never what the tap meant.
   * Inside the drawer these never escape it — drawer.js intercepts any `/graph?`
   * link and re-points the iframe with `location.replace`, so back still closes
   * the drawer exactly once no matter how many beads deep you walked.
   */
  const beadUrl = (id) =>
    `/graph?ws=${encodeURIComponent(workspace)}&id=${encodeURIComponent(id)}&open=1`;

  /**
   * The same link into a *different* tracker — the sheet is keyed by this page's `ws=`,
   * so a bead in another bead-space is reached by loading the page for that space rather
   * than by `openSheet`. Used for a moved bead's successor and for landing after a move.
   */
  const beadUrlIn = (ws, id) =>
    `/graph?ws=${encodeURIComponent(ws)}&id=${encodeURIComponent(id)}&open=1`;

  /**
   * Where the bead sits, split out of the one array bd already sends.
   *
   * `bd show --json` returns `dependencies[]` with a full row per edge — id, title,
   * status — and a `dependency_type` saying which kind of edge it is. The parent is
   * in there too, as `parent-child`, which is why the count beside it cannot be
   * trusted: a subtask that waits on nothing at all still arrived here claiming
   * "waits on 1", because bd counts the edge to its parent among them.
   *
   * So the array is split rather than counted, and each edge goes to the group whose
   * label is true of it. `discovered-from` and the see-alsos get their own group
   * instead of being folded into "waits on": neither blocks anything, and a bead that
   * says it is waiting on something it is not is worse than one that says nothing.
   *
   * **`relates-to` is the spelling bd writes and `related` is the one this file had.**
   * The set held only the second until bc-arj0.4, because the whole tracker held one
   * see-also and it was made by hand with the older name. It is the same word here as
   * lib/mentions.js's `RELATED_EDGES` — repeated rather than imported, because this
   * file is served to a browser and imports nothing at all.
   */
  const RELATED = new Set(['discovered-from', 'related', 'relates-to']);

  function relations(b) {
    const known = Array.isArray(b.dependencies);
    const rows = known ? b.dependencies.filter(Boolean) : [];
    const parent = rows.find((r) => r.dependency_type === 'parent-child');
    return {
      // Whether the edges themselves arrived, as against only bd's count of them.
      // The rows are the truth when they are here; the count is what is left when
      // they are not.
      known,
      // The row carries the title; `b.parent` is only an id. Falling back to it means
      // a payload that lost the row still gets a way up rather than nothing at all.
      parent: parent || (b.parent ? { id: b.parent } : null),
      waits: rows.filter((r) => r !== parent && !RELATED.has(r.dependency_type)),
      related: rows.filter((r) => RELATED.has(r.dependency_type)),
    };
  }

  /**
   * The paths a bead declares it expects to touch (bc-42ow), as their own labelled
   * row of pills — same shape as `public/app.js`'s `filesRowHtml`, and it has to be
   * a second copy rather than a shared one: the two pages share no script, only
   * `style.css`.
   *
   * `/api/bead` supplies `files` (lib/server.js), already parsed out of the
   * `beadfiles` block and out of `description` in the same breath — this file never
   * reads the fence itself. `''` on a bead that declared nothing, which is still
   * almost every bead, so the sheet looks exactly as it did before this landed.
   */
  const filesRowHtml = (files) =>
    files?.length
      ? `<div class="prop-field pills">
      <span class="prop-label">Expects to touch</span>
      ${files.map((f) => `<span class="pill">${esc(f)}</span>`).join('')}
    </div>`
      : '';

  /** One group of linked beads, or nothing — never a heading with no rows under it. */
  function relGroupHtml(label, rows) {
    if (!rows.length) return '';
    return `<div class="rel-group">
      <span class="rel-kind">${esc(label)}</span>
      ${rows
        .map(
          (r) => `<a class="rel-row" href="${esc(beadUrl(r.id))}">
            <span class="rel-dot" style="background:${statusColor(r.status)}"></span>
            <span class="pill id">${esc(r.id)}</span>
            <span class="rel-title">${esc(r.title || '')}</span>
          </a>`
        )
        .join('')}
    </div>`;
  }

  /**
   * Is there anything pointing at this bead to ask bd about?
   *
   * `dependent_count` is every edge pointing *at* it — a child's `parent-child` edge, a
   * blocked bead's `blocks` edge, a discovery's `discovered-from` edge. Zero of them
   * means there is nothing for either block below to draw, so the call is skipped
   * outright; anything else means at least one row, and it is now exactly one row per
   * edge that comes back.
   *
   * It used to gate the children alone, where it was only ever a *maybe*: bc-7w1l has
   * one dependent and no children, so it paid for a call that drew nothing. That case is
   * the Blocks list now, which is what makes this gate tight in both directions — the
   * only bead that asks and gets nothing back is one whose count and edges disagree.
   *
   * Since bc-arj0.4 there is a second such bead and it is no longer rare: a see-also is
   * counted here and then dropped by `dependentsHtml`, because it is already drawn above
   * the description. So a bead whose only incoming edges are see-alsos pays for a call
   * that renders an empty div. Tightening it would mean a count of edges *by type*, which
   * bd does not offer without the rows this call is fetching — and the empty div has no
   * height, so what it costs is one request and nothing on the screen.
   */
  const hasDependents = (b) => Boolean(b && b.dependent_count);

  /**
   * Every child of a bead, with the closed ones foldable.
   *
   * The same row as the relations above it, on purpose: a child is another bead you tap
   * through to, and giving it a second visual language would say it was a different kind
   * of thing. Status is colour here as it is everywhere else on this page — the dot, the
   * node outline, the pill — so a finished child is grey, and stepped back besides.
   *
   * What is added is the fraction `bd show` prints under its own CHILDREN section, and
   * the control that folds the closed tail away. The control only exists when there is
   * something for it to hide: "Hide closed (0)" on an epic that has finished nothing is
   * a button that does nothing. The count on it is what says how many went, which is the
   * only thing a fold owes you.
   *
   * Pure — the fold state is passed in rather than read here — so the whole block can be
   * rendered in a test with no DOM and no localStorage behind it.
   */
  function childrenHtml(children, hideClosed) {
    const rows = (children || []).filter(Boolean);
    if (!rows.length) return '';
    const done = rows.filter((c) => c.status === 'closed');
    const shown = hideClosed ? rows.filter((c) => c.status !== 'closed') : rows;
    const toggle = done.length
      ? `<button type="button" class="kids-toggle" aria-pressed="${hideClosed ? 'true' : 'false'}">${
          hideClosed ? `Show closed (${done.length})` : `Hide closed (${done.length})`
        }</button>`
      : '';
    return `<div class="rel-group kids">
      <div class="kids-head">
        <span class="rel-kind">Children</span>
        <span class="kids-count">${done.length}/${rows.length} done</span>
        ${toggle}
      </div>
      ${shown
        .map(
          (c) => `<a class="rel-row${c.status === 'closed' ? ' is-closed' : ''}" href="${esc(beadUrl(c.id))}">
            <span class="rel-dot" style="background:${statusColor(c.status)}"></span>
            <span class="pill id">${esc(c.id)}</span>
            <span class="rel-title">${esc(c.title || '')}</span>
          </a>`
        )
        .join('')}
    </div>`;
  }

  /**
   * What waits on a bead — the rows behind `blocks N`, minus the ones that are children.
   *
   * `dependent_count` was one number over four kinds of edge, and it called all of them
   * "blocks". Three of the four are not that:
   *
   *  - **`parent-child`** is a child, listed under Children by `childrenHtml` and dropped
   *    here. The server has already split them out; this drops them again rather than
   *    trusting that, because the one thing this block must never do is print the same
   *    seven beads a second time under a heading that says they are blocked.
   *  - **`discovered-from`** is work that came *out* of this bead. It waits on nothing —
   *    "Discovered here" is what it is, and calling it blocked would be a queue that
   *    does not exist.
   *  - **`related`** is the same word from either end; bd stores *that* edge once, on
   *    whichever bead it was created from, so it shows up above the description on one of
   *    the pair and down here on the other. Same label both ways, because it means the
   *    same thing both ways.
   *  - **`relates-to`** is the same relationship under the name `bd dep relate` actually
   *    writes, and it is the one exception here: bd stores it **twice**, one row at each
   *    end. So the row is already up above the description under Related, drawn from
   *    `bd show`'s own dependencies, and printing the incoming half as well would put the
   *    same neighbour on the card twice under one heading — the exact duplication the
   *    `parent-child` rule above exists to prevent. Dropped, therefore, rather than
   *    grouped. The older one-ended `related` is not dropped, because on that end it is
   *    the only row there is.
   *
   * Everything left blocks — including an edge with no type at all, which is the same
   * benefit of the doubt `relations` gives a typeless dependency going the other way.
   *
   * Rows and grouping are `relGroupHtml`'s, unchanged: what waits on this bead is the
   * same kind of thing as what it waits on, and drawing it differently would say it was
   * not. Pure, like `childrenHtml`, so the whole block can be rendered in a test.
   */
  function dependentsHtml(dependents) {
    const rows = (dependents || [])
      .filter(Boolean)
      .filter((r) => r.dependency_type !== 'parent-child' && r.dependency_type !== 'relates-to');
    if (!rows.length) return '';
    const of = (type) => rows.filter((r) => r.dependency_type === type);
    const groups = [
      relGroupHtml('Blocks', rows.filter((r) => !RELATED.has(r.dependency_type))),
      relGroupHtml('Discovered here', of('discovered-from')),
      relGroupHtml('Related', of('related')),
    ].filter(Boolean);
    if (!groups.length) return '';
    return `<div class="rel">${groups.join('')}</div>`;
  }

  /**
   * When a bead closed, in words rather than an ISO string.
   *
   * Not `ago()`: that one is three characters wide because it lives on a node badge,
   * and "2h" is the wrong answer to "when did this close" on a sheet with room for
   * the date. Same shape the session page and the inbox already use for an absolute
   * time. The raw ISO stays on the `<time datetime>`, which is where a long-press
   * tooltip and anything reading the page finds it.
   */
  const closedWhen = (iso) => {
    const t = Date.parse(iso || '');
    if (!Number.isFinite(t)) return '';
    return new Date(t).toLocaleString([], {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  /**
   * What actually happened to a closed bead.
   *
   * The sheet drew the status pill — the word "closed" — and stopped there, so the
   * one sentence that says *why* it closed was readable only from a terminal:
   * "Landed as #113 as e8315969 — still owed: CAN BE DEPLOYED" out of bin/deliver.js,
   * "Answered via Beadcause" under an answer, a revoke's reason under its fixed
   * prefix, "Superseded by bc-rk2o". Those are the endings, and the sheet is the
   * screen every bead link in the app opens.
   *
   * Drawn in full, never clamped, and this is now the *only* place that draws it whole.
   * The longest close reason in this tracker is 1664 characters and the sheet body
   * already scrolls, so there is nothing to gain by folding it and something real to
   * lose: /history's row clamps its copy to two lines in CSS and `/api/history` no
   * longer even sends more than 240 characters (`CLOSE_REASON_MAX` in lib/history.js),
   * both of them on the understanding that tapping the row lands here. So a clamp added
   * here would not shorten the sentence, it would delete it from the app.
   *
   * Only while the bead is actually closed. `bd` clears `closed_at` on reopen but
   * leaves `close_reason` sitting there, so a reopened bead would otherwise carry the
   * reason it was closed the last time as though it still applied — which is the one
   * failure mode worse than drawing nothing.
   */
  function closedHtml(b) {
    if (b.status !== 'closed') return '';
    const when = closedWhen(b.closed_at);
    const why = String(b.close_reason || '').trim();
    if (!when && !why) return '';
    const stamp = when
      ? `<div class="closed-when">Closed <time datetime="${esc(b.closed_at)}">${esc(when)}</time></div>`
      : '';
    // `FROM_BD` for the same reason every other bd field on this sheet has it: these
    // are hard-wrapped at ~78 columns by the terminal that wrote them, and honouring
    // those newlines would break one sentence into a ragged column.
    const body = why ? `<div class="md">${md(why, FROM_BD)}</div>` : '';
    return `<div class="closed-note">${stamp}${body}</div>`;
  }

  /**
   * The way through to what a session left behind — `/bead-session`, public/beadsession.js.
   *
   * Built like `beadUrl` above and, more importantly, *used* like it: a plain `<a href>`
   * and no click handler. `/bead-session` is in drawer.js's DETAIL set, so a tap in the
   * drawer retargets the panel and one back gesture returns you to the tab you came from.
   * Intercepting the tap here is the one thing that would break that.
   *
   * `workspace=` rather than the `ws=` this page's own links use: the archived-session
   * page accepts both, and the long spelling is the one the README documents.
   */
  const sessionUrl = (id) =>
    `/bead-session?workspace=${encodeURIComponent(workspace)}&id=${encodeURIComponent(id)}`;

  /**
   * Whether a session ever ran on this bead — and the way in to it when one did.
   *
   * The last hop of the History tab. /history marks the rows that have an archived
   * session (`🗄`, `.hist-sess`), tapping a row opens this sheet, and until now the trail
   * stopped here: what the session actually *did* was readable only by knowing the URL.
   * Same glyph as the list on purpose — the mark you followed off /history is the mark
   * you land on.
   *
   * ## Three states, and which way each one is allowed to be wrong
   *
   * The row is drawn by `sheetHtml` at first paint, before the answer is in, because the
   * answer costs a second request and the sheet must not wait on one — the same trade
   * `loadLinks` makes. So it starts as **looking**, and `loadSession` replaces it with
   * one of the other two.
   *
   * - **looking** is deliberately not tappable. A row that is a link and then stops being
   *   one loses the tap of somebody who reached for it as it resolved; going the other
   *   way — quiet, then tappable — cannot lose anything. So the flicker is one-directional.
   * - **an archive** is a link, with the count and when the newest one ran. The count is
   *   there because a bead worked three times is a fact about the bead, and the page it
   *   opens starts on the newest.
   * - **nothing archived** is the same box, muted, and *not* a link — a `div`, so there is
   *   nothing to tap and nothing to focus. This is the acceptance criterion, and it is a
   *   real one: most beads in this tracker were never worked by a session at all, and a
   *   link that always opened "Not available" three times over would teach you to stop
   *   following it.
   *
   * And a **failed check offers the link anyway**, which looks like the wrong branch and
   * is not. The two failures are not symmetrical: saying "no session" over a bead that has
   * one hides the page for good, because nothing on the sheet would ever suggest looking
   * again; offering a link over a bead that has none costs one tap and lands on a page
   * whose whole design is saying plainly what is not there. So the degraded path goes the
   * way you can recover from.
   *
   * ## Why this asks `/api/session-archive`
   *
   * Not a field on `/api/bead`: that response is what the sheet paints from, so anything
   * added to it is a `git` call every sheet open waits on — the argument `/api/bead-links`
   * is already a separate route for. Not `/api/bead-session` either, though it is the
   * endpoint the page itself uses: it reads the archived tree, `meta.json` and the state of
   * the worktree, which is several `git` invocations to answer a question that is really
   * `sessions.length > 0`. `/api/session-archive?workspace=&id=` is one `git log` over one
   * ref and it already existed. The row needs presence and a date, and that is what it asks
   * for.
   *
   * Pure, and the whole of the drawing — so all three states render in a test with no DOM,
   * no fetch and no service worker behind them.
   */
  function sessionRowHtml(id, arc) {
    const box = (cls, what, sub, href) =>
      `<${href ? 'a' : 'div'} id="sheet-session" class="sheet-session${cls ? ` ${cls}` : ''}"${
        href ? ` href="${esc(href)}"` : ''
      }>
        <span class="sess-glyph" aria-hidden="true">🗄</span>
        <span class="sess-main">
          <span class="sess-what">${esc(what)}</span>
          <span class="sess-sub">${esc(sub)}</span>
        </span>
        ${href ? '<span class="sess-go" aria-hidden="true">›</span>' : ''}
      </${href ? 'a' : 'div'}>`;

    if (!arc) return box('is-checking', 'Session', 'looking for what it left…', null);
    const sessions = (Array.isArray(arc.sessions) ? arc.sessions : []).filter(Boolean);
    if (!sessions.length) {
      // `arc.failed` is `loadSession`'s word for "the question did not get answered",
      // which is not the same fact as "nothing ran" — see the header.
      if (!arc.failed) {
        // "archived", not "ran": the ref is the only evidence there is, and a session
        // that died before it could write one is a different fact from a bead nobody
        // ever worked. The row says what it knows.
        return box('is-none', 'No session archived', 'nothing was left behind under this bead', null);
      }
      return box('', 'What its session did', 'if a session ran on this bead', sessionUrl(id));
    }
    const when = closedWhen(sessions[0].at);
    const count = sessions.length === 1 ? '1 session' : `${sessions.length} sessions`;
    return box('', 'What its session did', when ? `${count} · newest ${when}` : count, sessionUrl(id));
  }

  /**
   * The way to this bead's docket — the arc it belongs to, in the order it happened.
   *
   * bc-xl7n.152. Every card links to a docket, and so does every row on the epic board,
   * but the ledger did not — and the ledger is the one screen you are on when the
   * question is specifically historical. **The link is here rather than on the ledger's
   * row**, and that is the decision this bead asked for: the row is a real `<a>` to this
   * sheet (public/history.js, "the row is a teaser and the sheet is the answer"), so a
   * second link on it would be an anchor nested in an anchor, and making the row a
   * two-control row is what that header says a list you *scan* must not be. The sheet is
   * one tap away on every ledger row already, so the docket is two — and this way every
   * other route into the sheet (the graph itself, a parent row, a child row) gets it too.
   *
   * Unconditional, like the card's (public/app.js, "The way to the rest of the story"):
   * `/docket` walks up to the top of the family itself, so the bead's own id is the whole
   * of what it needs, and a bead under nothing gets a family of one — which is itself an
   * answer to "what else was this part of". Shaped like the session row above it
   * (`.sheet-session`, which it wears rather than copies), because it is the same
   * gesture: a row you tap to leave the sheet for a page about this bead. A plain href,
   * so drawer.js holds the docket in the panel the way it holds the session page —
   * `/docket` is one of its DETAIL paths.
   *
   * `ws=`, the spelling the card's `docketUrl` uses, so the two links to one docket are
   * one string.
   */
  const docketUrl = (id) =>
    `/docket?ws=${encodeURIComponent(workspace)}&id=${encodeURIComponent(id)}`;

  function docketRowHtml(id) {
    return `<a id="sheet-docket" class="sheet-session" href="${esc(docketUrl(id))}">
        <span class="sess-glyph" aria-hidden="true">🗓</span>
        <span class="sess-main">
          <span class="sess-what">The docket</span>
          <span class="sess-sub">where this sits in its effort · what happened, in order</span>
        </span>
        <span class="sess-go" aria-hidden="true">›</span>
      </a>`;
  }

  /**
   * "Model · opus · complexity:high · ran on opus" — the routing decision, in full.
   *
   * bc-nc6o.5, and the sibling of the inbox chip in public/app.js. The chip has a meta
   * row to fit in and says the short form; this has a sheet, so it says the three facts
   * separately rather than compressing them: what it is **routed to**, **why** — the
   * tier, or the absence of one — and what a finished session **actually ran on**.
   *
   * **Those last two are a different fact and the row exists to keep them apart.** A
   * model chosen a second before a window opens is a plan; the hour inside it was billed
   * to whatever the session was really on, and they come apart for at least four ordinary
   * reasons (see lib/ranmodel.js). Showing one number for both is the failure this whole
   * sub-epic is against, because the wrong one is entirely plausible.
   *
   * **Drawn on every bead, open or closed**, directly under the session row: that row
   * leads to what ran, and this says what it ran *on*, so on a closed bead the sheet
   * reads in order — it closed, here is why, here is the session, here is the model. The
   * unworked case is not a gap either: every bead is routed somewhere, and an untiered
   * one is routed to the expensive model, which is worth seeing before somebody opens a
   * window on it rather than after the bill.
   *
   * Reads `b.model`, derived once on the daemon in lib/modelcard.js and handed to the
   * inbox card as the same object — not worked out here from `b.labels`. The tier is a
   * label but the model is a *mapping* over it, and a browser copy of that mapping is
   * one that keeps drawing confidently after the router has moved on.
   */
  function modelRowHtml(b) {
    const m = b?.model;
    if (!m?.model) return '';
    const ran = (m.ran || []).filter(Boolean);
    const bits = [
      `<span class="model-kind">Model</span>`,
      `<span class="model-picked">${esc(m.model)}</span>`,
      m.problem
        ? `<span class="model-why is-bad">⚠ ${esc(m.problem)}</span>`
        : m.tier
          ? `<span class="model-why">complexity:${esc(m.tier)}</span>`
          : // Not "unknown": nothing failed, nobody rated it, and that is the state most
            // of this tracker is in. The row says which way the silence is resolved.
            `<span class="model-why is-none">no tier — the fallback</span>`,
    ];
    if (ran.length) {
      bits.push(
        m.diverged
          ? `<span class="model-ran is-diverged">⚠ ran on ${esc(ran.join(', '))}</span>`
          : `<span class="model-ran">ran on ${esc(ran.join(', '))}</span>`
      );
    }
    /**
     * Whether it fitted the window that model came with — bc-nc6o.8.
     *
     * The worst verdict wins where a bead has been worked twice, because that is the one
     * that is actionable: a bead that fitted in March and overflowed in June needs the
     * same thing as one that has only ever overflowed.
     *
     * **`fit` draws nothing**, and that is the difference between this row and the label
     * set behind it. The label is written for both outcomes so that "measured and
     * comfortable" is distinguishable from "never measured"; the row is read by somebody
     * looking for what to fix, and "the routing did what it promised" is not that. Silence
     * here therefore means either fine or unmeasured, which is exactly what the rest of
     * this row already means by saying nothing.
     */
    const pressures = m.pressures || [];
    if (pressures.includes('over')) {
      bits.push(`<span class="model-ctx is-over">⚠ ran out of context</span>`);
    } else if (pressures.includes('tight')) {
      bits.push(`<span class="model-ctx">context was tight</span>`);
    }
    return `<div class="model-row" id="sheet-model">${bits.join('')}</div>`;
  }

  /**
   * Where the ruling on this bead is — the row the inbox chip compresses.
   *
   * bc-bmry.5. The chip in public/app.js has room for four words; this has room for the
   * sentence, which is what the sheet is for. Three facts kept apart rather than joined:
   * the **state** (the ruling), the **gate** it counts towards, and the **problem** if
   * its labels say something the pipeline calls a bug.
   *
   * **This is the only surface in the app that can draw that last one.** The worst shape
   * a pipeline has is its review label without `human`: the packet never reaches
   * the phone, because the inbox *is* `bd human list`, and the advocate — whose whole
   * definition of work is ready-minus-`human` — may open an unattended session on it. A
   * card in the inbox could never complain about it, by construction. A sheet can.
   *
   * Reads `b.approval`, derived once on the daemon in lib/approvalcard.js. Absent for
   * every bead outside the pipeline — and every bead in a workspace that declares none —
   * so an ordinary sheet is exactly what it was.
   */
  function approvalRowHtml(b) {
    const a = b?.approval;
    if (!a) return '';
    const bits = [`<span class="approval-kind">Approval</span>`];
    if (a.state) bits.push(`<span class="approval-state is-${esc(a.state)}">${esc(a.label)}</span>`);
    else if (a.isGate) bits.push(`<span class="approval-state is-gate">a gate — only a tap closes it</span>`);
    // Not "unknown": nothing failed, the filer has not put it in a state, and a deliverable
    // that is only labelled for its gate is a real and ordinary row in this pipeline.
    else bits.push(`<span class="approval-state is-none">no state yet</span>`);
    if (a.note && a.state) bits.push(`<span class="approval-why">${esc(a.note)}</span>`);
    if (a.revision != null) bits.push(`<span class="approval-rev">revision ${esc(a.revision)}</span>`);
    if (a.gates?.length)
      bits.push(`<span class="approval-gate">counts towards ${esc(a.gates.join(', '))}</span>`);
    if (a.problem) bits.push(`<span class="approval-problem">⚠ ${esc(a.problem)}</span>`);
    return `<div class="approval-row" id="sheet-approval">${bits.join('')}</div>`;
  }

  /**
   * Owner handles on a bead, off its labels — the client's copy of `ownersOf`.
   *
   * Duplicated rather than shared because there is no module boundary between a browser
   * and `lib/` here, and the alternative is a field on `/api/bead` that every other
   * reader of that route would then have to know about. The prefix is the contract; it
   * is stated in lib/ownership.js and asserted against this copy in test/ownership.mjs,
   * so the two cannot drift without the suite saying so.
   */
  const OWNER_PREFIX = 'owner:';
  const ownersOn = (b) =>
    (b?.labels || [])
      .map((l) => String(l ?? '').trim())
      .filter((l) => l.toLowerCase().startsWith(OWNER_PREFIX))
      .map((l) => l.slice(OWNER_PREFIX.length).trim().toLowerCase())
      .filter((h, i, all) => h && all.indexOf(h) === i);

  /**
   * Whose bead this is, and the one control on this page that changes it.
   *
   * **Drawn on a root, and on anything that already has an owner.** Not on every bead: a
   * P3 *task* sheet looks exactly as it did before this existed, which is most sheets. A
   * root is where an *absent* owner is itself worth saying out loud — an unowned root is
   * the state bc-rfnr.5's triage exists to clear, and a row that says "unowned" on the
   * screen you are already looking at is how it gets cleared one bead at a time instead.
   *
   * **The type is in the test since bc-htoy**, not only the priority. An epic at P2 is now
   * a bead somebody has to be answerable for — it roots work, it can take an advocate —
   * and a sheet that stayed silent about its owner would leave the one thing you came to
   * set as the one thing not on the page.
   *
   * Two owners is drawn as two, for `ownersOf`'s reason: it means two machines wrote
   * before either synced, and picking one to display would hide the collision rather
   * than resolve it.
   */
  function ownerRowHtml(b) {
    const owners = ownersOn(b);
    const root = Number(b?.priority) === 0 || String(b?.issue_type ?? b?.type ?? '').trim().toLowerCase() === 'epic';
    if (!owners.length && !root) return '';
    const who = owners.length
      ? owners
          .map((h) => `<span class="owner-who" title="${esc(h)}">${esc(h.split('@')[0])}</span>`)
          .join('<span class="owner-and">·</span>')
      : '<span class="owner-who is-none">unowned</span>';
    // "Owned by" rather than "Owner", because the pills above already carry a word called
    // owner and it is a different fact: `b.owner` is bd's own column, the git identity of
    // the checkout the bead was filed from, which on this Mac is the same string on every
    // row. This one is `owner:<handle>` — who is answerable — and two rows on one sheet
    // both headed "Owner" would be read as one of them being wrong.
    return `<div class="owner-row" id="sheet-owner" data-id="${esc(b.id)}">
      <span class="owner-kind">Owned by</span>${who}<span class="owner-acts" id="sheet-owner-acts"></span>
    </div>`;
  }

  /**
   * The one refusal that never clears itself, and the fix for it. bc-rfnr.7.
   *
   * A bead that is not a root and has no root above it is not workable: no advocate queues
   * it, and the launcher refuses it at the door (lib/underroot.js). Every other hold in
   * this app resolves on its own — a window closes, a pull request merges — so every
   * other one is reported and left alone. This one waits on somebody deciding where the
   * work belongs, which is a decision and therefore a control.
   *
   * Drawn from `noRoot`, which `/api/bead` answers off the cached graph. A server that has
   * never heard of the field leaves it undefined and this draws nothing, which is the
   * same sheet as last week rather than a row claiming a bead is orphaned because an old
   * daemon did not say otherwise.
   *
   * The picker itself arrives late, like `loadOwnerActions` — the sentence is the half
   * that is true regardless, and a `/api/roots` that never answers costs the control and
   * never the explanation.
   */
  function adoptRowHtml(b) {
    if (!b?.noRoot) return '';
    return `<div class="adopt-row" id="sheet-adopt" data-id="${esc(b.id)}">
      <span class="adopt-kind">Nothing decided above this</span>
      <span class="adopt-why">Nothing has decided it, so nothing will open a session on it.</span>
      <span class="adopt-acts" id="sheet-adopt-acts"></span>
    </div>`;
  }

  /**
   * Fill the picker, once we know what there is to adopt it under.
   *
   * `loadOwnerActions`' contract to the letter: not awaited, sequence-checked, and a
   * failure that changes the row rather than the sheet. A `<select>` rather than a button
   * each, unlike the owner row — that one offers at most two handles and this one offers
   * every open root in the workspace, which since bc-htoy is every epic rather than only
   * the handful somebody called urgent, so it is dozens on this tracker and will be more.
   * Each option carries its priority for that reason: a list this long that draws a P0 and
   * a P3 epic identically is asking you to adopt under whichever you happen to scroll to.
   *
   * On success the row is *removed* rather than rewritten, because the thing it exists to
   * report is no longer true: the bead is workable, and a row still saying "nothing decided
   * above this" beside a confirmation that something now does is the sheet contradicting
   * itself. The server's own answer decides that, not the fact that the write returned —
   * adopting under a root makes the bead workable, and the check is what proves it did.
   */
  async function loadAdoptActions(b, seq) {
    const row = $('sheet-adopt');
    const slot = $('sheet-adopt-acts');
    if (!row || !slot) return;
    let out;
    try {
      out = await api(`/api/roots?workspace=${encodeURIComponent(workspace)}`);
    } catch {
      // Silent, and the only silent failure on this sheet: the sentence above is already
      // on screen and is the part that matters. A picker that could not be built is one
      // tap on the graph away from being done by hand.
      return;
    }
    if (seq !== sheetSeq) return;
    const roots = (out?.roots || []).filter((c) => c.id !== b.id);
    if (!roots.length) {
      // Said out loud rather than left empty: a workspace with no open root at all is why
      // this bead is held, and "adopt it under one" with nothing in the list would read
      // as a broken control instead of as the thing to go and do.
      slot.innerHTML = '<span class="adopt-none">nothing open to adopt under in this space yet</span>';
      return;
    }
    const options = roots
      .map(
        (c) =>
          `<option value="${esc(c.id)}">${esc(c.id)}${c.priority != null ? ` P${esc(c.priority)}` : ''} — ${esc(
            String(c.title || '').slice(0, 60)
          )}</option>`
      )
      .join('');
    slot.innerHTML =
      `<select class="adopt-pick" id="sheet-adopt-pick" aria-label="Adopt under">${options}</select>` +
      '<button type="button" class="adopt-btn">Adopt</button>';
    slot.addEventListener('click', async (ev) => {
      const btn = ev.target.closest('.adopt-btn');
      if (!btn || btn.disabled) return;
      const parent = $('sheet-adopt-pick')?.value || '';
      if (!parent) return;
      btn.disabled = true;
      try {
        const done = await post('/api/bead/adopt', { workspace, id: row.dataset.id, parent });
        if (seq !== sheetSeq) return;
        if (done.workable) row.remove();
        else slot.innerHTML = '<span class="adopt-err">adopted, but still nothing decides it</span>';
      } catch (err) {
        slot.innerHTML = `<span class="adopt-err">${esc(err.message)}</span>`;
      }
    });
  }

  /* ------------------------------------------------------------------ the ⋮ menu */

  /**
   * What is behind the sheet's ⋮.
   *
   * The same shape as the inbox card's menu (`menuHtml` in public/app.js, and the
   * `.kebab`/`.menu` rules they share) rather than a second popover invented here: the
   * two are the same gesture on the two surfaces that show a bead, and a phone that
   * learned one should not have to learn the other. It is a *menu* rather than a row of
   * buttons for the reason the card's is — the sheet head already holds the two controls
   * that are about the sheet itself, ⤢ and ✕, and an action that is about the *bead*
   * sitting beside them would read as a third way to close it.
   *
   * **Edit is disabled on a closed bead rather than absent, and it says why.** The route
   * refuses one with a 409 (lib/beadedit.js: a closed bead's description is the record of
   * what was done rather than an instruction), and that refusal is the one a client can
   * predict, because the sheet already knows the status. Predicting it as a *missing*
   * item would leave the reader to work out whether the app has an editor at all; greyed
   * out with the reason under it is the same fact, said.
   *
   * **Move is on every bead, closed ones included** (bc-ka5y.44), which is the opposite
   * call to Edit's and rests on the same distinction. Editing a closed bead rewrites the
   * record of what was done; moving one only says where that record is filed, and a
   * finished bead under a retired epic is exactly the thing somebody tidying the tracker
   * from a phone wants to pick up. lib/beadmove.js refuses nothing on status either, so
   * an item drawn here has a route behind it.
   *
   * **Move to another space is the third** (bc-ka5y.45), and on a closed bead too for
   * Move's reason — but not on one that has already been moved or superseded, which is
   * the one case where the move would make a second live copy of one job.
   */
  function sheetMenuHtml(b) {
    const shut = String(b?.status || '').trim() === 'closed';
    // A superseded original is closed and points at its live copy, and lib/movespace.js
    // would happily copy it a second time — minting a second successor for one job.
    const gone = Boolean(successorOf(b));
    return `<div class="menu" role="menu">
      <button class="menu-item" role="menuitem" data-sheet-act="term">
        <span class="glyph">&gt;_</span> Discuss in a terminal…
      </button>
      <button class="menu-item" role="menuitem" data-sheet-act="edit"${shut ? ' disabled' : ''}>
        <span class="glyph">✎</span> Edit this bead
      </button>
      ${
        shut
          ? // `role="none"` because a `role="menu"` may only hold menu items, and this is
            // the disabled one's explanation rather than a second thing to choose. It sits
            // between the two items and still reads as Edit's, because it is the greyed
            // item it is under that raises the question.
            '<p class="menu-why" role="none">A closed bead is the record of what was done — say it in a comment instead.</p>'
          : ''
      }
      <button class="menu-item" role="menuitem" data-sheet-act="move">
        <span class="glyph">↳</span> Move this bead
      </button>
      <button class="menu-item" role="menuitem" data-sheet-act="space"${gone ? ' disabled' : ''}>
        <span class="glyph">⇄</span> Move to another space
      </button>
      ${
        gone
          ? '<p class="menu-why" role="none">Already moved — the copy it points at is the one to move.</p>'
          : ''
      }
    </div>`;
  }

  /* --------------------------------------------------------------- the edit card */

  /** The types `bd` knows, in the order the filing forms offer them. */
  const EDIT_TYPES = ['task', 'bug', 'feature', 'epic', 'chore', 'decision'];

  /**
   * The labels the card must not show, because a save could not honour taking one off.
   *
   * `isProtectedLabel` in lib/verdict.js is the authority and this is a copy of it —
   * nothing under public/ imports from lib/, the same reason `bylineBase` is restated for
   * the thread below. The shape of the failure is what makes the copy worth keeping in
   * step: the card posts *the label set it is showing*, so "remove what I no longer see"
   * is how a removal is expressed, and a protected label drawn in the box is one the
   * reader can delete and watch come back. Showing fewer than the server protects is
   * merely quiet; showing more is the app lying about what it just did.
   *
   * `human` is protected server-side too now (bc-ka5y.46: it used to survive only the
   * *incoming* set via `normalizeEdits`, while `updateFor`'s removal half still took it
   * off as collateral whenever the card posted a form that did not mention it — which was
   * every save). It stays listed here for the same reason the others are: a card that
   * drew it would let the reader watch a delete they typed come back on refresh.
   */
  const EDIT_HIDDEN = ['unendorsed', 'agent-filed', 'human'];
  const EDIT_HIDDEN_PREFIX = ['owner:', 'for:', 'ran:', 'ctx:', 'filed-while:'];
  const editableLabel = (l) => {
    const s = String(l || '').trim();
    return Boolean(s) && !EDIT_HIDDEN.includes(s) && !EDIT_HIDDEN_PREFIX.some((p) => s.startsWith(p));
  };

  /** The six fields as they stand on the bead — what the card opens with. */
  const editFrom = (b) => ({
    title: b?.title || '',
    type: b?.issue_type || 'task',
    priority: b?.priority == null ? 2 : Number(b.priority),
    description: b?.description || '',
    acceptance: b?.acceptance_criteria || '',
    labels: (b?.labels || []).filter(editableLabel).join(', '),
  });

  /**
   * The bead edit card, in the sheet body where the bead was.
   *
   * The same six fields and the same markup as the adjust form on /endorse
   * (`editHtml` in public/endorse.js, and the `.eq-edit`/`.eq-lab` rules they share),
   * because they are the same six fields: what differs between the two is what the save
   * *means* — a verdict on a proposal there, an edit of a live bead here — and that
   * difference is entirely on the server (`/api/bead/adjust` versus `/api/bead/edit`).
   * Two visually different forms over one set of fields would be the app claiming a
   * difference that is not in the fields.
   *
   * **In place of the sheet rather than under it.** A form below the bead it edits means
   * scrolling past the description to find the box you are about to rewrite it in, and
   * then not being able to see the original while you type. Swapping the body puts the
   * card at the top of a sheet already scrolled to the top, and Cancel puts the bead
   * back exactly as it was — from what the server last said, never from what was typed.
   *
   * There is no "Save & endorse" pair here, and its absence is the point of the separate
   * route: endorsing is a decision about a bead and this card is about its fields.
   */
  function sheetEditHtml(b) {
    const e = editFrom(b);
    const opt = (v, on, label) => `<option value="${esc(v)}"${on ? ' selected' : ''}>${esc(label ?? v)}</option>`;
    return `<div class="eq-edit" id="sheet-edit" data-id="${esc(b?.id || '')}">
      <label class="eq-lab">Title
        <input type="text" data-edit="title" value="${esc(e.title)}">
      </label>
      <div class="eq-two">
        <label class="eq-lab">Type
          <select data-edit="type">${EDIT_TYPES.map((t) => opt(t, t === e.type)).join('')}</select>
        </label>
        <label class="eq-lab">Priority
          <select data-edit="priority">${[0, 1, 2, 3, 4].map((n) => opt(n, Number(e.priority) === n, `P${n}`)).join('')}</select>
        </label>
      </div>
      <label class="eq-lab">What the work is
        <textarea data-edit="description" rows="6">${esc(e.description)}</textarea>
      </label>
      <label class="eq-lab">What done looks like
        <textarea data-edit="acceptance" rows="4">${esc(e.acceptance)}</textarea>
      </label>
      <label class="eq-lab">Labels
        <input type="text" data-edit="labels" value="${esc(e.labels)}" placeholder="comma separated">
      </label>
      <div class="board-actions">
        <button class="board-btn merge" data-sheet-act="save">Save</button>
        <button class="board-btn link" data-sheet-act="cancel">Cancel</button>
      </div>
      <p class="edit-err" id="sheet-edit-err" hidden></p>
      <p class="board-hint">Saving rewrites the bead itself — this is not the endorsement
        queue, so nothing here endorses, revokes or moves any marker. The labels the daemon
        owns are not in the box because a save could not take them off.</p>
    </div>`;
  }

  /* ---------------------------------------------------------------- the move card */

  /** As much of a departing bead's title as the stand-in's prefill carries. */
  const STAND_IN_TITLE_MAX = 90;

  /**
   * What a minted stand-in would be called — `standInFor` in lib/beadmove.js, restated.
   *
   * A copy for `bylineBase`'s reason: nothing under public/ imports from lib/. Unlike the
   * protected-label list, though, drift here is harmless in a way worth saying out loud —
   * the route takes a typed title as authoritative, and this box is always on screen and
   * always filled before Save can be pressed. So the two only ever have to agree about a
   * default, and where they disagree the phone wins, which is the half a person read.
   */
  const standInTitle = (title, id) => {
    const t = String(title || '').trim();
    const short = t.length > STAND_IN_TITLE_MAX ? `${t.slice(0, STAND_IN_TITLE_MAX - 1).trimEnd()}…` : t;
    return `What was under ${short || String(id || '').trim() || 'the bead that moved'}`;
  };

  /**
   * The children question, as both move cards ask it — Move and Move to another space.
   *
   * One renderer for the two because the acceptance on bc-ka5y.45 is that the question
   * *reads the same* on both, and two copies of one sentence are two sentences the moment
   * somebody edits one. The values stay `with`/`leave` on both cards for the same reason:
   * the reparent route takes `with` and lib/movespace.js takes `move`, and that is a fact
   * about the two routes, said once at each post (`saveSpaceMove` maps it), not a
   * difference the reader is shown.
   *
   * The caller decides whether to draw it at all: `kids` is a count, and a bead with none
   * is not asked a question with one answer.
   */
  function childrenChoiceHtml(kids, here) {
    const opt = (value, label, on) => `<option value="${esc(value)}"${on ? ' selected' : ''}>${esc(label)}</option>`;
    const leaveLabel = here ? `leave them under ${here}` : 'leave them under a new epic';
    return `<label class="eq-lab">${esc(kids === 1 ? 'Its one child' : `Its ${kids} children`)}
        <select data-move="children">
          ${opt('with', 'move with it', true)}
          ${opt('leave', leaveLabel, false)}
        </select>
      </label>`;
  }

  /**
   * Where a bead should go, and what happens to what is under it. bc-ka5y.44.
   *
   * The edit card's shape a second time (`.eq-edit`, `.eq-lab`, `.board-actions`) and
   * deliberately not a new one — it swaps into the sheet body the same way, it is
   * dismissed by the same Cancel, and it adds no class `style.css` does not already have.
   *
   * **The destination always starts on where the bead already is**, so the first thing
   * Save can do is nothing. That matters more here than on most forms: this control is
   * reached by tapping ⋮ on a bead you are reading, the list under it is every open root
   * in the workspace, and a picker that defaulted to whichever of those sorted first
   * would put one thumb-slip between reading a bead and reparenting it. When the current
   * parent is an ordinary task it is not in `/api/roots` at all, so it is prepended as its
   * own option — the list is what you may move it *to*, and where it is now has to be one
   * of them or the form cannot express "leave it".
   *
   * **The children question is drawn only when there are children**, and its second
   * option names where they would land: the grandparent by id, or "a new epic" when there
   * is no grandparent to name. That is the whole of what lib/beadmove.js decides, said in
   * the words of this bead's own family rather than in general.
   *
   * **The stand-in's title box is `style="display:none"` rather than `hidden`**, and the
   * toggle sets `style.display` for the same reason: `.eq-lab` is `display: flex`, which
   * outranks the UA's `[hidden]` rule, so a `hidden` attribute on this element would draw
   * it anyway. Doing it this way also keeps the whole card inside the CSS the app already
   * ships — no new rule, so no cached-stylesheet pairing to reason about.
   */
  function sheetMoveHtml(b, { roots = [], children = [], parent = null } = {}) {
    const id = String(b?.id || '');
    const here = String(parent?.id || '').trim();
    const opts = (roots || []).filter((c) => c.id && c.id !== id);
    const known = opts.some((c) => c.id === here);
    const opt = (value, label, on) => `<option value="${esc(value)}"${on ? ' selected' : ''}>${esc(label)}</option>`;
    const destinations = [
      opt('', 'no parent — top level', !here),
      // Where it is now, when the roots list cannot say it. Labelled, because an id in a
      // list of epics with no note beside it is indistinguishable from a place to move to
      // — and labelled *before* the title rather than after it, because a collapsed
      // `<select>` at 360px shows about 36 characters and a note in the 50th is a note
      // nobody sees until they open the list they were meant to be warned about.
      // The title is only there when the edges arrived — `relations` falls back to
      // `{id}` off `b.parent` alone — so it is appended rather than assumed, or a payload
      // that lost the row draws an option ending in a dash with nothing after it.
      here && !known
        ? opt(here, `${here} (where it is now)${parent?.title ? ` — ${String(parent.title).slice(0, 50)}` : ''}`, true)
        : '',
      ...opts.map((c) =>
        opt(c.id, `${c.id}${c.priority != null ? ` P${c.priority}` : ''} — ${String(c.title || '').slice(0, 50)}`, c.id === here)
      ),
    ]
      .filter(Boolean)
      .join('');
    const kids = (children || []).length;
    const kidsRow = kids
      ? `${childrenChoiceHtml(kids, here)}
      ${
        here
          ? ''
          : `<label class="eq-lab" id="sheet-move-standin" style="display:none">The epic to leave them under
        <input type="text" data-move="standin" value="${esc(standInTitle(b?.title, id))}">
      </label>`
      }`
      : '';
    return `<div class="eq-edit" id="sheet-move" data-id="${esc(id)}">
      <label class="eq-lab">Move it under
        <select data-move="parent">${destinations}</select>
      </label>
      <label class="eq-lab">…or any other bead, by id or title
        <input type="search" data-move="find" placeholder="bc-… or a word from the title" autocomplete="off">
      </label>
      <div id="sheet-move-hits" class="board-hint" hidden></div>
      ${kidsRow}
      <div class="board-actions">
        <button class="board-btn merge" data-sheet-act="move-save">Move</button>
        <button class="board-btn link" data-sheet-act="cancel">Cancel</button>
      </div>
      <p class="edit-err" id="sheet-move-err" hidden></p>
      <p class="board-hint">${
        kids
          ? esc(
              here
                ? `Leaving them puts each one under ${here}, which is what decides them today.`
                : 'Nothing decides this bead, so there is no grandparent to leave them with — leaving them mints that epic and puts them under it, rather than dropping them somewhere no session would ever open on.'
            )
          : 'Choosing top level means nothing decides it, and nothing will open a session on it until something does.'
      }</p>
    </div>`;
  }

  /* ------------------------------------------------- the move-to-another-space card */

  /**
   * The bead this one was moved to or superseded by, as `{ workspace, id }`, or `null`.
   *
   * `supersededBy` and `parseSupersedeTarget` in lib/superseded.js, restated for
   * `bylineBase`'s reason — nothing under public/ imports from lib/. A bare id means "in
   * this tracker" (a duplicate somebody marked), and `<bead-space>/<id>` means the
   * successor is in another one, which is what lib/movespace.js always writes. Anything
   * else is not a marker, so it draws nothing rather than a link to nowhere.
   */
  const SUPERSEDE_PREFIX = 'superseded-by:';
  function successorOf(b) {
    for (const raw of b?.labels || []) {
      const label = String(raw).trim();
      if (!label.startsWith(SUPERSEDE_PREFIX)) continue;
      const target = label.slice(SUPERSEDE_PREFIX.length).trim();
      const bare = /^[a-z][a-z0-9]*-[a-z0-9.]+$/i.exec(target);
      if (bare) return { workspace: '', id: target };
      const m = /^([^/\s]+)\/([a-z][a-z0-9]*-[a-z0-9.]+)$/i.exec(target);
      if (m) return { workspace: m[1], id: m[2] };
    }
    return null;
  }

  /**
   * The row on a superseded original that goes to its successor. bc-ka5y.45.
   *
   * A row and not only the close reason, because the close reason is a sentence and this
   * is the way through: the successor of a moved bead is in *another tracker*, which this
   * page cannot reach by `openSheet` — the sheet reads `/api/bead?workspace=` off the
   * page's own `ws=`. So it is a plain link to `/graph?ws=<that space>`, the same shape
   * as every other row here, which drawer.js retargets the frame on like any other.
   */
  function successorRowHtml(b) {
    const next = successorOf(b);
    if (!next) return '';
    const away = next.workspace && next.workspace !== workspace;
    const ws = away ? next.workspace : workspace;
    return `<div class="rel"><div class="rel-group">
      <span class="rel-kind">${away ? 'Moved to' : 'Superseded by'}</span>
      <a class="rel-row" href="${esc(beadUrlIn(ws, next.id))}">
        <span class="pill id">${esc(away ? `${ws}/${next.id}` : next.id)}</span>
        <span class="rel-title">${esc(away ? `the live copy, in ${ws}` : 'the bead that does this job')}</span>
      </a>
    </div></div>`;
  }

  /**
   * Every bead-space the bead could go to: `/api/spaces`'s workspace names, less the one
   * it is in, each with the space it belongs to.
   *
   * `/api/spaces` because it is the picker's own payload (public/spacebar.js), already
   * narrowed to the active account — so this card can never offer a tracker the screens
   * are not showing. The space is carried for the `<optgroup>`; a workspace in no space
   * still appears, just with nothing above it.
   */
  function spaceTargets(payload, here) {
    const spaceOf = new Map();
    for (const s of payload?.spaces || []) for (const w of s.workspaces || []) if (!spaceOf.has(w)) spaceOf.set(w, s.name);
    return (payload?.workspaces || [])
      .map((w) => String(w || '').trim())
      .filter((w, i, all) => w && w !== here && all.indexOf(w) === i)
      .map((name) => ({ name, space: spaceOf.get(name) || '' }));
  }

  /**
   * Where in another tracker a bead should go, and what happens to what is under it.
   *
   * `sheetMoveHtml`'s card a second time and on purpose: the same classes, the same
   * Cancel, and the children question from `childrenChoiceHtml` — so it reads the same,
   * and is absent on a bead with none.
   *
   * **Nothing here says what the move will do.** That is `#sheet-space-plan`, which is
   * filled from the engine's own dry run (`spacePlanHtml`) every time the destination or
   * the children choice changes. The ids, the count crossing, where the children land and
   * what the minted epic is called all come back from lib/movespace.js, and re-deriving
   * any of them here would be a second answer to a question the engine already answered
   * deterministically. Until a plan has arrived the Move button is disabled, so the write
   * can only ever follow a plan somebody could read.
   */
  function sheetSpaceHtml(b, { targets = [], children = [], parent = null } = {}) {
    const id = String(b?.id || '');
    const here = String(parent?.id || '').trim();
    const opt = (t) => `<option value="${esc(t.name)}">${esc(t.name)}</option>`;
    const groups = [];
    for (const t of targets) {
      const last = groups[groups.length - 1];
      if (last && last.space === t.space) last.items.push(t);
      else groups.push({ space: t.space, items: [t] });
    }
    const options = groups
      .map((g) => (g.space ? `<optgroup label="${esc(g.space)}">${g.items.map(opt).join('')}</optgroup>` : g.items.map(opt).join('')))
      .join('');
    const kids = (children || []).length;
    return `<div class="eq-edit" id="sheet-space" data-id="${esc(id)}">
      <label class="eq-lab">Move it into
        <select data-space="to">${options}</select>
      </label>
      ${kids ? childrenChoiceHtml(kids, here) : ''}
      <div id="sheet-space-plan"><p class="board-hint">Asking what the move would do…</p></div>
      <div class="board-actions">
        <button class="board-btn merge" data-sheet-act="space-save" disabled>Move</button>
        <button class="board-btn link" data-sheet-act="cancel">Cancel</button>
      </div>
      <p class="edit-err" id="sheet-space-err" hidden></p>
    </div>`;
  }

  /**
   * What the engine said the move would do — `publicPlan` from a `dryRun: true` post.
   *
   * Read off the plan's own fields and nothing else: `map` is `[old, new]` pairs and its
   * length is what crosses; `leaving` is the children that stay, each with the bead it
   * lands under (`to`), which is empty when `epic.needed` and the epic is what they land
   * under; `droppedEdges` are the links that stay with the original only.
   *
   * **The epic's title is a box, seeded from the plan.** The acceptance is that it is
   * shown and editable *before* the write, and the plan is where the default comes from
   * (`defaultEpicTitle`), so the box is the plan's title and what is typed in it is sent
   * on the next dry run and on the real one as `epicTitle`. A box that only appears after
   * the move is a title you can only fix with a second edit.
   */
  function spacePlanHtml(plan) {
    const map = plan?.map || [];
    const to = String(plan?.to || '');
    const from = String(plan?.from || workspace);
    const row = ([was, now]) =>
      `<span class="rel-row"><span class="pill id">${esc(was)}</span><span class="rel-title">becomes</span><span class="pill id">${esc(now)}</span></span>`;
    const bits = [
      `<div class="rel"><div class="rel-group">
        <span class="rel-kind">${esc(map.length === 1 ? `1 bead crosses to ${to}` : `${map.length} beads cross to ${to}`)}</span>
        ${map.map(row).join('')}
      </div></div>`,
    ];
    const leaving = plan?.leaving || [];
    if (leaving.length) {
      const where = plan?.epic?.needed ? 'a new epic' : String(leaving[0]?.to || '');
      bits.push(`<div class="rel"><div class="rel-group">
        <span class="rel-kind">${esc(`${leaving.length === 1 ? '1 child stays' : `${leaving.length} children stay`} in ${from}, under ${where}`)}</span>
        ${leaving
          .map(
            (k) => `<span class="rel-row"><span class="pill id">${esc(k.id)}</span><span class="rel-title">${esc(k.title || '')}</span></span>`
          )
          .join('')}
      </div></div>`);
    }
    if (plan?.epic?.needed) {
      bits.push(`<label class="eq-lab">The epic to leave them under
        <input type="text" data-space="epic" value="${esc(plan.epic.title || '')}">
      </label>`);
    }
    const dropped = (plan?.droppedEdges || []).length;
    const notes = [
      `The original stays in ${from}, closed and pointing at the new id — every pull request, branch and session that names it still works.`,
      dropped ? `${dropped === 1 ? '1 link to a bead that is not moving stays' : `${dropped} links to beads that are not moving stay`} on the original only.` : '',
      plan?.prCheck && !plan.prCheck.ok && plan.prCheck.reason ? `Open pull requests were not checked: ${plan.prCheck.reason}.` : '',
    ].filter(Boolean);
    bits.push(`<p class="board-hint">${esc(notes.join(' '))}</p>`);
    return bits.join('');
  }

  function sheetHtml(b) {
    const parts = [`<h2 class="sheet-title">${esc(b.title || '')}</h2>`];
    const rel = relations(b);
    const meta = [
      `<span class="pill" style="color:${statusColor(b.status)}">${esc(String(b.status || '').replace('_', ' '))}</span>`,
      b.priority != null ? `<span class="pill">P${esc(b.priority)}</span>` : '',
      b.issue_type ? `<span class="pill">${esc(b.issue_type)}</span>` : '',
      // Just the local part: owners are email addresses and the pill uppercases
      // them, so the domain is two thirds of a very shouty pill saying nothing.
      b.owner ? `<span class="pill">${esc(String(b.owner).split('@')[0])}</span>` : '',
      // Carries an id because it does not survive the rows: `loadLinks` takes it off the
      // moment the edges land, the same way `waits on` is not drawn once they have. It is
      // here at all because the count is what can be said at first paint — and it is only
      // ever a count of edges, so on an epic every one of them is a child, and since
      // bc-arj0.4 some of them are see-alsos to beads that merely named this one. There is
      // no count bd offers that would be better; the rows say it properly a moment later.
      b.dependent_count ? `<span class="pill" id="pill-blocks">blocks ${esc(b.dependent_count)}</span>` : '',
      // Only when the rows are not there to say it better. A count and the list it
      // counts, one above the other, is the sheet saying the same thing twice — and
      // the count is the half you cannot tap. Worse, on a subtask the count is not
      // even true: the edge bd is counting is the one to the parent.
      !rel.known && b.dependency_count ? `<span class="pill">waits on ${esc(b.dependency_count)}</span>` : '',
    ].filter(Boolean);
    parts.push(`<div class="meta">${meta.join('')}</div>`);
    // Straight under the pills, above everything else. On a closed bead the outcome is
    // the fact you came for — the status pill raises the question and this is the only
    // place in the app that answers it — and it is the half of the sheet that is
    // meaningless once you have scrolled past the description looking for it.
    const closed = closedHtml(b);
    if (closed) parts.push(closed);
    // And straight under the outcome, on a bead that was moved or marked a duplicate: the
    // way to the copy that is live. Under the close note because that note is the sentence
    // saying it moved, and this is the tap that follows it. bc-ka5y.45.
    const successor = successorRowHtml(b);
    if (successor) parts.push(successor);
    // Whose this is, under the outcome and above the session. The order is the order the
    // three answer each other on a closed bead — it closed, here is why, here is who was
    // answerable for it — and on an open root it puts the question the board is built
    // around directly under the pills, where it cannot be scrolled past.
    const owner = ownerRowHtml(b);
    if (owner) parts.push(owner);
    // And directly under it, on the beads that are held: nothing has decided this one, so
    // nothing will work it. Here rather than lower down because it is the reason the bead
    // is not moving, and a sheet that explained that below the description would be
    // answering the question after you had given up asking it. Absent on every bead with
    // a root above it, which is almost all of them once the tracker is in shape.
    const adopt = adoptRowHtml(b);
    if (adopt) parts.push(adopt);
    // And under that, on the beads anybody rules on: where the ruling is. Above the
    // session row rather than below it because it is the same kind of fact as the two
    // above — why this bead is or is not moving — where the session row and the model row
    // under it are about the run. Absent entirely outside the approval pipeline, so every
    // other sheet in the app looks exactly as it did.
    const approval = approvalRowHtml(b);
    if (approval) parts.push(approval);
    // And under that, the way through to what actually ran. Above the relations rather
    // than below them because those are more of the tracker and this is the one row on
    // the sheet that leaves it — and because on a closed bead the three read in order:
    // it closed, here is the sentence saying how, here is the session that did it.
    //
    // Drawn on every bead, in its unresolved state, and replaced when `loadSession`
    // answers. Unconditional so the sheet's height does not jump under whatever you
    // started reading, which is the cost `loadLinks` accepts and this one need not:
    // one row is a known height, where a list of children is not.
    parts.push(sessionRowHtml(b.id, null));
    // And directly under it: what that session was routed to, and what it ran on. Under
    // rather than over because the session row is the one that leaves the tracker, and
    // splitting the two would put a fact about the run above the link to the run itself.
    const model = modelRowHtml(b);
    if (model) parts.push(model);
    // And under the run, the arc: the docket, which is this bead's family with its dates
    // on. After the session and model rows because those two are a pair and splitting
    // them would put a fact about the run above the link to it; before the relations
    // because the docket is the long answer to the question those rows answer briefly —
    // what this is under, and what happened around it. bc-xl7n.152.
    parts.push(docketRowHtml(b.id));
    // Above the description, because "what is this under, and what is it stuck
    // behind" is the question you have before you read a word of it — and because
    // a bead with neither draws nothing here, so it looks exactly as it did before.
    const groups = [
      relGroupHtml('Parent', rel.parent ? [rel.parent] : []),
      relGroupHtml('Waits on', rel.waits),
      relGroupHtml('Related', rel.related),
    ].filter(Boolean);
    if (groups.length) parts.push(`<div class="rel">${groups.join('')}</div>`);
    if (b.description) parts.push(`<div class="md">${md(b.description, FROM_BD)}</div>`);
    // Where the block used to sit inline, at the end of the prose it was written
    // into (`withSurface` appends it) — so it comes right after the description it
    // was lifted out of, not buried under acceptance/design/notes.
    parts.push(filesRowHtml(b.files));
    // Where what points at the bead lands, once the second call has been made for it —
    // empty at first paint, and absent entirely on a bead nothing points at. What blocks
    // comes first inside it and the children after, because Blocks is a handful of rows
    // and Children can be thirty.
    //
    // Below the description because that is the question both blocks answer: you read
    // what the bead is *for*, and then what it is made of and who is behind it. And
    // because the sheet opens at the top, they arrive in the space under what you are
    // reading rather than pushing it — the one position where landing late costs nothing.
    // An empty div has no height, so a call that comes back with nothing leaves no gap
    // and no heading behind it.
    if (hasDependents(b)) parts.push('<div id="sheet-links"></div>');
    // The rest of the row, in the order bd itself prints it. `/api/bead` has always
    // returned all of it; the sheet just stopped reading after `description`, so the
    // acceptance criteria — the one part you close a bead against — were readable
    // only from a terminal. Description stays unlabelled, the way it is on the card,
    // so a bead carrying none of these looks exactly as it did before.
    //
    // FROM_BD on every one of them, for the same reason the description has it:
    // these are bd's own fields, hard-wrapped at ~78 columns, and honouring those
    // newlines would break a paragraph into a ragged column.
    for (const [label, text] of [
      ['acceptance', b.acceptance_criteria],
      ['design', b.design],
      ['notes', b.notes],
    ]) {
      if (!String(text || '').trim()) continue;
      parts.push(`<div class="section-label">${label}</div>`);
      parts.push(`<div class="md">${md(text, FROM_BD)}</div>`);
    }
    if (b.comments?.length) {
      parts.push('<div class="section-label">Thread</div>');
      parts.push(
        `<div class="comments">${b.comments
          .map(
            // On the *base* of the byline: a daemon that knows who it is writes
            // `beadcause (carol@example.com)`, and an "an agent said this" stripe over
            // beadcause's own comment is the wrong sentence. Same rule as
            // `writtenByDaemon` in lib/byline.js, restated because nothing under
            // public/ imports from lib/.
            (c) => `<div class="comment${c.author && bylineBase(c.author) !== 'beadcause' ? ' from-agent' : ''}">
              <span class="who">${esc(c.author || '')}</span>
              <div class="md">${md(c.text || '')}</div>
            </div>`
          )
          .join('')}</div>`
      );
    }
    return parts.join('');
  }

  function closeSheet() {
    sheet.classList.remove('open', 'full');
    sheet.hidden = true;
    $('sheet-expand').textContent = '⤢';
    closeSheetMenu();
    // So the next ⋮ cannot be answered out of the bead you were reading a moment ago.
    sheetBead = null;
  }

  /* -------------------------------------------------------- the ⋮ and what it opens */

  /**
   * Open and shut the popover by hand, never through a repaint.
   *
   * The same surgery `closeMenu` does in public/app.js and for a sharper version of the
   * same reason: the sheet body can be a half-typed edit card by the time the menu is
   * dismissed, and rebuilding the sheet to take a popover off it would throw away what
   * was typed. Nothing here touches `sheet-body` at all.
   */
  /**
   * The card ⋮'s terminal, here too (bc-9z15f): public/ctxterm.js's sheet on this bead. In
   * the drawer's frame that script stands down and the page around the frame has the
   * sheet, so it is asked there — the same origin, so `window.top` is reachable.
   */
  function openTerminalSheet(b) {
    let sheetApi = window.beadcause?.ctxterm;
    try {
      sheetApi = sheetApi || window.top?.beadcause?.ctxterm;
    } catch {}
    if (!sheetApi?.openKey?.(`${workspace}/${b.id}`)) alert('The terminal sheet is not loaded on this page.');
  }

  function closeSheetMenu() {
    const btn = $('sheet-menu');
    for (const m of sheet.querySelectorAll('.sheet-head .menu')) m.remove();
    if (!btn) return;
    btn.classList.remove('on');
    btn.setAttribute('aria-expanded', 'false');
  }

  function openSheetMenu() {
    const btn = $('sheet-menu');
    if (!btn || !sheetBead) return;
    btn.classList.add('on');
    btn.setAttribute('aria-expanded', 'true');
    btn.parentElement.insertAdjacentHTML('beforeend', sheetMenuHtml(sheetBead));
  }

  const sheetMenuOpen = () => Boolean(sheet.querySelector('.sheet-head .menu'));

  $('sheet-menu').addEventListener('click', (ev) => {
    ev.stopPropagation();
    if (sheetMenuOpen()) closeSheetMenu();
    else openSheetMenu();
  });

  // A tap anywhere that is not the wrap dismisses it — app.js's rule, restated because
  // the two pages share no script. `stopPropagation` above is what stops the tap that
  // opened the menu from arriving here and closing it again in the same gesture.
  document.addEventListener('click', (ev) => {
    if (sheetMenuOpen() && !ev.target.closest('.menu-wrap')) closeSheetMenu();
  });

  // And Escape, for a keyboard — the popover and nothing else. Deliberately not the
  // sheet: /graph runs inside the drawer's frame, whose own Escape (public/drawer.js,
  // capture and swallowed) means *the drawer*, and a page that also closed a layer of
  // its own on the same key would dismiss two things a reader asked to dismiss one of.
  // What this adds is only the dismissal a popover owes, which nothing here had before.
  // `stopPropagation` so the press that shuts the menu is not also the press that leaves
  // the page.
  document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape' || !sheetMenuOpen()) return;
    ev.stopPropagation();
    closeSheetMenu();
  });

  /**
   * Everything the sheet body's own controls do — Edit, Save, Cancel.
   *
   * Delegated from the body rather than bound per paint, because the body is replaced
   * whole three times in the life of one edit (bead → card → bead) and a listener bound
   * to a node inside it dies with the node.
   */
  $('sheet-body').addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-sheet-act]');
    if (!btn || btn.disabled) return;
    ev.preventDefault();
    if (btn.dataset.sheetAct === 'save') return saveEdit();
    if (btn.dataset.sheetAct === 'move-save') return saveMove();
    if (btn.dataset.sheetAct === 'space-save') return saveSpaceMove();
    // Cancel: the bead as the server last described it, which is the copy `paintSheet`
    // kept. Nothing typed is written anywhere, so there is nothing to undo.
    if (btn.dataset.sheetAct === 'cancel' && sheetBead) {
      const b = sheetBead;
      const seq = sheetSeq;
      $('sheet-body').innerHTML = sheetHtml(b);
      loadLinks(b, seq);
      loadSession(b, seq);
      loadOwnerActions(b, seq);
      loadAdoptActions(b, seq);
    }
  });

  // The ⋮'s own items live in the popover, which hangs off the head rather than the body
  // — so they are caught here, one listener up, rather than by the delegate above. Both
  // of them dismiss the menu first: the card replaces what is under it, and a popover
  // left open over a form is a popover you have to dismiss before you can use the form.
  sheet.addEventListener('click', (ev) => {
    const btn = ev.target.closest('.sheet-head [data-sheet-act]');
    if (!btn || btn.disabled || !sheetBead) return;
    ev.preventDefault();
    const act = btn.dataset.sheetAct;
    closeSheetMenu();
    if (act === 'term') return openTerminalSheet(sheetBead);
    if (act === 'move') return openMoveCard();
    if (act === 'space') return openSpaceCard();
    if (act !== 'edit') return;
    $('sheet-body').innerHTML = sheetEditHtml(sheetBead);
    $('sheet-body').scrollTop = 0;
    $('sheet-body').querySelector('[data-edit="title"]')?.focus();
  });

  /**
   * The one control on the move card that changes the card — see `sheetMoveHtml` on why
   * this sets `style.display` and not `hidden`.
   *
   * Delegated from the body for the click delegate's reason: the card is written into
   * `innerHTML` and a listener bound to a node inside it dies with the node. Guarded on
   * the box existing, because it is drawn only for a bead with no parent — everywhere
   * else "leave them" names a grandparent and nothing has to be typed.
   */
  $('sheet-body').addEventListener('change', (ev) => {
    if (!ev.target.matches?.('[data-move="children"]')) return;
    const box = $('sheet-move-standin');
    if (box) box.style.display = ev.target.value === 'leave' ? '' : 'none';
  });

  /**
   * The Move card's bead search: the inbox typeahead's gesture (`/api/beads?q=`, a beat of
   * debounce, an answer dropped if the box has moved on) narrowed to this space, because a
   * parent in another space cannot exist. A pick becomes the selected option of the
   * roots `<select>`, so `saveMove` still reads one field and the server still refuses
   * a loop or an unrooted destination in its own words.
   */
  let moveFindTimer = null;
  let moveFindAsked = '';
  async function findMoveTargets(q) {
    const out = $('sheet-move-hits');
    if (!out) return;
    const selfId = $('sheet-move')?.dataset.id;
    if (!q) {
      out.hidden = true;
      out.innerHTML = '';
      return;
    }
    moveFindAsked = q;
    try {
      const data = await api(`/api/beads?workspace=${encodeURIComponent(workspace)}&q=${encodeURIComponent(q)}`);
      if (moveFindAsked !== q || !$('sheet-move-hits')) return;
      const hits = (Array.isArray(data.beads) ? data.beads : []).filter((h) => h.id !== selfId && (!h.workspace || h.workspace === workspace));
      out.innerHTML = hits.length
        ? hits
            .map((h) => `<button type="button" class="board-btn link" data-move-pick="${esc(h.id)}" data-move-title="${esc(String(h.title || '').slice(0, 50))}">${esc(h.id)} — ${esc(String(h.title || '').slice(0, 50))}</button>`)
            .join('<br>')
        : esc(data.warming ? 'Still reading the tracker — try again in a moment.' : 'No bead matches that.');
      out.hidden = false;
    } catch (err) {
      if (moveFindAsked !== q || !$('sheet-move-hits')) return;
      out.textContent = err.message === 'token rejected' ? '' : `Search failed — ${err.message || 'the daemon did not answer'}`;
      out.hidden = false;
    }
  }

  $('sheet-body').addEventListener('input', (ev) => {
    if (!ev.target.matches?.('[data-move="find"]')) return;
    clearTimeout(moveFindTimer);
    const q = ev.target.value.trim();
    moveFindTimer = setTimeout(() => findMoveTargets(q), 200);
  });

  $('sheet-body').addEventListener('click', (ev) => {
    const pick = ev.target.closest?.('[data-move-pick]');
    const sel = $('sheet-move')?.querySelector('[data-move="parent"]');
    if (!pick || !sel) return;
    ev.preventDefault();
    const id = pick.dataset.movePick;
    let o = [...sel.options].find((x) => x.value === id);
    if (!o) {
      o = document.createElement('option');
      o.value = id;
      o.textContent = `${id} — ${pick.dataset.moveTitle || ''}`;
      sel.appendChild(o);
    }
    sel.value = id;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    const hits = $('sheet-move-hits');
    hits.hidden = true;
    hits.innerHTML = '';
    clearMoveFind();
  });
  function clearMoveFind() {
    const f = $('sheet-move')?.querySelector('[data-move="find"]');
    if (f) f.value = '';
  }

  /** The card as the route wants it: the six fields, labels split on commas. */
  function editsNow(card) {
    const val = (name) => card.querySelector(`[data-edit="${name}"]`)?.value ?? '';
    return {
      title: val('title'),
      type: val('type'),
      priority: Number(val('priority')),
      description: val('description'),
      acceptance: val('acceptance'),
      labels: String(val('labels'))
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    };
  }

  /**
   * Write the card, then draw the bead the server now holds.
   *
   * The button is disabled for the duration rather than left live, because the one
   * failure this shape has is a double tap: `updateFor` makes the second write a no-op,
   * but the second *repaint* would land under a sheet the first had already replaced.
   *
   * A refusal leaves the card exactly as it is, with everything typed still in it —
   * a 409 on a bead somebody closed while you were typing is the case that matters, and
   * throwing the text away would be the app punishing you for its own stale copy.
   */
  async function saveEdit() {
    const card = $('sheet-edit');
    if (!card) return;
    const id = card.dataset.id;
    const err = $('sheet-edit-err');
    const save = card.querySelector('[data-sheet-act="save"]');
    if (err) err.hidden = true;
    if (save) {
      save.disabled = true;
      save.textContent = 'Saving…';
    }
    try {
      await post('/api/bead/edit', { workspace, id, edits: editsNow(card) });
    } catch (e) {
      if (err) {
        err.textContent = e.message;
        err.hidden = false;
      }
      if (save) {
        save.disabled = false;
        save.textContent = 'Save';
      }
      return;
    }
    await paintSheet(id, sheetSeq);
  }

  /**
   * Ask what there is to move it to, and what is under it — then draw the card.
   *
   * **Both answers first, and a refusal if either is missing.** Every other late call on
   * this sheet degrades to a sheet that reads correctly with one control absent, which is
   * the right trade for a control that only *adds* something. This one is not that: a
   * card drawn without `/api/bead-links` would be a card with no children question on a
   * bead that has six, and Save on it would drag all six across the tracker without ever
   * having asked. So a failed read leaves the bead you were reading exactly as it is,
   * with one line above it saying why there is no card — one line with an id, so a second
   * tap replaces it rather than stacking another under it.
   *
   * `/api/roots` is `wait: true` on the server (it would rather take a second and a half
   * on a cold graph than draw "there is nowhere to put this" over a tracker full of
   * epics), so the wait is real and is said out loud rather than left as a dead tap.
   */
  async function openMoveCard() {
    const b = sheetBead;
    if (!b) return;
    const seq = sheetSeq;
    const notice = (cls, text) => {
      $('sheet-move-err')?.remove();
      $('sheet-body').insertAdjacentHTML('afterbegin', `<p class="${cls}" id="sheet-move-err">${esc(text)}</p>`);
    };
    notice('board-hint', 'Reading the tracker for somewhere to put it…');
    let roots = [];
    let children = [];
    try {
      const [got, links] = await Promise.all([
        api(`/api/roots?workspace=${encodeURIComponent(workspace)}`),
        api(`/api/bead-links?workspace=${encodeURIComponent(workspace)}&id=${encodeURIComponent(b.id)}`),
      ]);
      roots = got?.roots || [];
      children = links?.children || [];
    } catch (err) {
      if (seq !== sheetSeq) return;
      notice('edit-err', `Can't offer a move — ${err.message}`);
      return;
    }
    if (seq !== sheetSeq) return;
    $('sheet-body').innerHTML = sheetMoveHtml(b, { roots, children, parent: relations(b).parent });
    $('sheet-body').scrollTop = 0;
  }

  /**
   * Post the move, then draw the bead the server now holds.
   *
   * `saveEdit`'s shape and its reasons, down to the disabled button: the failure this
   * has is a double tap, and the second *repaint* would land under a sheet the first had
   * already replaced. A refusal leaves the card as it is — the two that matter here are a
   * loop and a destination with nothing decided above it (lib/beadmove.js), and both are
   * answered by picking somewhere else in the select that is still on screen.
   *
   * `children` is `with` when the card drew no question, which is a bead with none: that
   * is the mode the route defaults to anyway, and sending it explicitly keeps the one
   * place that decides it in the card rather than half here and half in the parser.
   */
  async function saveMove() {
    const card = $('sheet-move');
    if (!card) return;
    const id = card.dataset.id;
    const err = $('sheet-move-err');
    const go = card.querySelector('[data-sheet-act="move-save"]');
    const val = (name) => card.querySelector(`[data-move="${name}"]`)?.value ?? '';
    if (err) err.hidden = true;
    if (go) {
      go.disabled = true;
      go.textContent = 'Moving…';
    }
    try {
      await post('/api/bead/reparent', {
        workspace,
        id,
        parent: val('parent'),
        children: card.querySelector('[data-move="children"]') ? val('children') : 'with',
        standIn: val('standin'),
      });
    } catch (e) {
      if (err) {
        err.textContent = e.message;
        err.hidden = false;
      }
      if (go) {
        go.disabled = false;
        go.textContent = 'Move';
      }
      return;
    }
    await paintSheet(id, sheetSeq);
  }

  /* ------------------------------------------------- moving it into another space */

  /**
   * Ask where it could go and what is under it — then draw the card and plan it.
   *
   * `openMoveCard`'s rule, both reads first: a card drawn without `/api/bead-links` would
   * have no children question on a bead that has six. A tracker list with nothing in it
   * but this bead's own space is a refusal said on the sheet, not a card with an empty
   * select.
   */
  async function openSpaceCard() {
    const b = sheetBead;
    if (!b) return;
    const seq = sheetSeq;
    const notice = (cls, text) => {
      $('sheet-move-err')?.remove();
      $('sheet-body').insertAdjacentHTML('afterbegin', `<p class="${cls}" id="sheet-move-err">${esc(text)}</p>`);
    };
    notice('board-hint', 'Reading which spaces it could go to…');
    let targets = [];
    let children = [];
    try {
      const [spaces, links] = await Promise.all([
        api('/api/spaces'),
        api(`/api/bead-links?workspace=${encodeURIComponent(workspace)}&id=${encodeURIComponent(b.id)}`),
      ]);
      targets = spaceTargets(spaces, workspace);
      children = links?.children || [];
    } catch (err) {
      if (seq !== sheetSeq) return;
      notice('edit-err', `Can't offer a move — ${err.message}`);
      return;
    }
    if (seq !== sheetSeq) return;
    if (!targets.length) return notice('edit-err', `There is no other space to move it into — ${workspace} is the only one here.`);
    $('sheet-body').innerHTML = sheetSpaceHtml(b, { targets, children, parent: relations(b).parent });
    $('sheet-body').scrollTop = 0;
    planSpaceMove();
  }

  /** The card as `/api/bead/move` wants it, `dryRun` aside. */
  function spaceMoveBody(card) {
    const val = (sel) => card.querySelector(sel)?.value ?? '';
    const kids = card.querySelector('[data-move="children"]');
    return {
      workspace,
      to: val('[data-space="to"]'),
      id: card.dataset.id,
      // The engine says `move` where the reparent route says `with` — see childrenChoiceHtml.
      children: kids && kids.value === 'leave' ? 'leave' : 'move',
      epicTitle: val('[data-space="epic"]'),
    };
  }

  /**
   * Each dry run gets a number, and only the newest may paint — two quick changes of the
   * select are two plans in the air, and the slower one landing last would leave Move
   * armed over a plan for a destination that is no longer chosen.
   */
  let spacePlanSeq = 0;

  /**
   * Ask the engine what the move would do, and show it. Move is disabled from the moment
   * this starts until a plan for exactly what is on the card has come back, so the write
   * can only ever follow a plan somebody could read.
   */
  async function planSpaceMove() {
    const card = $('sheet-space');
    if (!card) return;
    const mine = ++spacePlanSeq;
    const slot = $('sheet-space-plan');
    const err = $('sheet-space-err');
    const go = card.querySelector('[data-sheet-act="space-save"]');
    if (go) go.disabled = true;
    if (err) err.hidden = true;
    let plan;
    try {
      plan = await post('/api/bead/move', { ...spaceMoveBody(card), dryRun: true });
    } catch (e) {
      if (mine !== spacePlanSeq) return;
      if (slot) slot.innerHTML = '';
      if (err) {
        err.textContent = e.message;
        err.hidden = false;
      }
      return;
    }
    if (mine !== spacePlanSeq || !$('sheet-space')) return;
    if (slot) slot.innerHTML = spacePlanHtml(plan);
    if (go) go.disabled = false;
  }

  // A new destination or a new children choice is a new plan. The epic box is not on this
  // list: its title is sent as typed, and the engine only echoes it back.
  $('sheet-body').addEventListener('change', (ev) => {
    if (!ev.target.closest?.('#sheet-space')) return;
    if (!ev.target.matches?.('[data-space="to"], [data-move="children"]')) return;
    planSpaceMove();
  });

  /**
   * Make the move, then land on the bead in its new space.
   *
   * Landing is a page load, not a repaint: the sheet reads `/api/bead` off this page's
   * `ws=`, and the bead now lives in another one. `location.replace` for drawer.js's
   * reason — back still closes the drawer once.
   *
   * **A move that copied but did not finish is not offered again.** `applyMove` writes the
   * copy first, so a 200 with `applied: false` and `imported` set means the new bead
   * exists and the original was left open; a second Move would mint a second successor.
   * So the card shows the engine's own sentences, links to the copy, and stays disarmed.
   */
  async function saveSpaceMove() {
    const card = $('sheet-space');
    if (!card) return;
    const err = $('sheet-space-err');
    const go = card.querySelector('[data-sheet-act="space-save"]');
    const body = spaceMoveBody(card);
    if (err) err.hidden = true;
    if (go) {
      go.disabled = true;
      go.textContent = 'Moving…';
    }
    let out;
    try {
      out = await post('/api/bead/move', body);
    } catch (e) {
      if (err) {
        err.textContent = e.message;
        err.hidden = false;
      }
      if (go) {
        go.disabled = false;
        go.textContent = 'Move';
      }
      return;
    }
    const next = new Map(out?.map || []).get(body.id);
    if (out?.applied && next) {
      location.replace(beadUrlIn(out.to || body.to, next));
      return;
    }
    if (go) go.textContent = 'Move';
    if (err) {
      err.textContent = (out?.problems || []).join(' ') || 'The move did not finish, and the server did not say why.';
      err.hidden = false;
    }
    if (out?.imported && next) {
      err?.insertAdjacentHTML(
        'afterend',
        `<a class="rel-row" href="${esc(beadUrlIn(out.to || body.to, next))}"><span class="pill id">${esc(next)}</span><span class="rel-title">the copy that was made</span></a>`
      );
    } else if (go) {
      go.disabled = false;
    }
  }

  $('sheet-close').addEventListener('click', closeSheet);
  $('sheet-expand').addEventListener('click', () => {
    const full = sheet.classList.toggle('full');
    $('sheet-expand').textContent = full ? '⤡' : '⤢';
  });

  /* ----------------------------------------------------------- lifecycle */

  // The same one rule every subordinate view's ✕ obeys — drawer.js, and its header
  // is where it is written down.
  $('graph-close').addEventListener('click', () => window.beadcause.closeView());

  async function draw() {
    dismissCard();
    closeSheet();
    userMoved = false;
    loupeOn = false;
    centred = null;
    laid = [];
    family = null;
    delete main.dataset.drawn;
    emptyEl.hidden = true;
    growth.hidden = false;
    growthText.textContent = 'reading its family…';
    resetCanvas();

    titleEl.textContent = bead;
    publishView(null);
    document.title = `${bead} · graph`;

    let data;
    try {
      data = await api(`/api/graph?${new URLSearchParams({ workspace, id: bead })}`);
    } catch (err) {
      return fail(err.message);
    }

    // A tracker too slow to read answers 200 with a sentence rather than a 500
    // (bc-h4y6d, lib/server.js) — and so does a bead with no family in the kept graph,
    // a closed one among them (bc-1kwl.40). Either is a reason this graph cannot be
    // drawn, not an empty one, so it must not fall through to "Nothing to draw".
    if (data.unavailable) return fail(data.unavailable);

    if (!data.nodes.length) {
      growth.hidden = true;
      emptyEl.hidden = false;
      emptyEl.innerHTML = `<strong>Nothing to draw</strong>${esc(bead)} has no family in ${esc(workspace)}.`;
      return;
    }

    now = Date.parse(data.now) || Date.now();
    movedWindow = ago(data.since);
    // Where that window came from. The server picks the cut-off and says how it chose,
    // because "this session" and "recently" are different claims and only one of them
    // is true at a time.
    growth.title =
      data.sinceKind === 'session'
        ? `Moved = touched since the oldest live session in this workspace started, ${movedWindow} ago`
        : `Moved = touched in the last ${movedWindow} — no session is running here`;

    family = data;
    drawFamily(data.nodes, data.links);
  }

  // A resize — a phone turned, a drawer widened — lays the family out again for the new
  // shape, unless you have already panned or pinched it: then it stays where you put it.
  window.addEventListener('resize', () => {
    if (!userMoved && family) layout();
    updateLoupe();
    placeCard();
  });

  // There is no whole-workspace graph any more (bc-1kwl.41): a graph is always one bead's
  // family. A bare /graph — an old bookmark, a hand-typed URL, with or without a ws= —
  // says where to go instead of drawing nothing.
  if (!bead) {
    titleEl.textContent = workspace || 'Graph';
    return fail("A graph is always one bead's — open it from a bead: its id on any card, row or sheet.", 'Open the graph from a bead');
  }
  if (!workspace) return fail('No workspace given.');
  if (!token && localStorage.getItem('beadcause.signedIn') !== '1') return fail('This device is not paired. Open the inbox first.');

  // `&open=1` lands on the bead's own text rather than on the graph it lives in.
  // A link made right after filing something is a link to read the thing you filed,
  // and finding one node in a graph, however still, is a tap that was never the point.
  //
  // openSheet needs nothing but an id — it fetches the rest from /api/bead — so this
  // does not wait for a node to exist. It waits on draw() only because draw() opens
  // by closing the sheet, and it runs even when draw() failed: a graph that would not
  // load is when having the text anyway is worth most. Dismissing the sheet leaves you
  // on that bead's family, which is where this link used to stop.
  const drawn = draw();
  if (params.get('open') === '1') drawn.finally(() => openSheet({ id: bead }));
})();
