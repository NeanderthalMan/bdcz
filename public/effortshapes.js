/*
  The effort graph's three shapes, as layout and nothing else (bc-kaxkj.1).

  Adam is choosing between them and asked to try all three before he does: "one rising
  'done' line with event dots on it, separate lanes per kind, or a single strip of dots?"
  public/efforts.js draws whichever the viewer picked; this file is the arithmetic the
  three share, kept apart from the DOM so test/efforts.mjs can run it in node.

  - **Burn-up** — two step lines (filed, done) with the events binned onto them.
  - **Lanes** — one row per kind on one time axis; the bead row also carries a thin
    filed→closed bar per bead, packed into a few sub-rows.
  - **Strip** — every event binned onto one line, coloured and shaped by kind.

  Every shape bins its events into columns BIN pixels wide, per line, so a ~1,000-event
  effort draws at most (plot width / BIN) nodes a line and every node is one click.
*/
(() => {
  'use strict';

  const SHAPES = [
    { key: 'burnup', label: 'Burn-up' },
    { key: 'lanes', label: 'Lanes' },
    { key: 'strip', label: 'Strip' },
  ];
  const DEFAULT_SHAPE = 'burnup';
  const isShape = (s) => SHAPES.some((k) => k.key === s);

  /** Lane order, top to bottom: what needs a person first, background last. */
  const LANES = [
    { key: 'ask', label: 'Questions' },
    { key: 'session', label: 'Sessions' },
    { key: 'bead', label: 'Beads' },
    { key: 'pr', label: 'PRs' },
    { key: 'note', label: 'Comments' },
  ];

  /**
   * Put events into columns. `x(t)` maps an instant to a pixel; `lineOf(e)` names the
   * line an event sits on (one per lane, or a single one for the strip). Returns a Map of
   * `<line>:<col>` → { line, col, evs } in insertion order, every event in exactly one.
   */
  function binEvents(events, { x, padL, bin, plotW, lineOf }) {
    const maxCol = Math.max(0, Math.floor(plotW / bin));
    const bins = new Map();
    for (const e of events) {
      const line = lineOf(e);
      const col = Math.max(0, Math.min(Math.floor((x(e.t) - padL) / bin), maxCol));
      const id = `${line}:${col}`;
      if (!bins.has(id)) bins.set(id, { line, col, evs: [] });
      bins.get(id).evs.push(e);
    }
    return bins;
  }

  /**
   * One bar per bead, filed → closed (or → `t1` while still open), packed greedily into at
   * most `maxRows` sub-rows so bars in a row never overlap. When a 161-bead effort needs
   * more rows than that, the overflow shares the least recently freed row: crowded, but
   * every bead still has its bar.
   */
  function packBars(beads, t0, t1, maxRows = 6) {
    const bars = beads
      .map((b) => {
        const from = Date.parse(b.createdAt);
        const closed = Date.parse(b.closedAt);
        return Number.isFinite(from)
          ? { id: b.id, from: Math.max(from, t0), to: Number.isFinite(closed) ? Math.min(closed, t1) : t1, open: !Number.isFinite(closed) }
          : null;
      })
      .filter(Boolean)
      .sort((a, b) => a.from - b.from || a.to - b.to);
    const ends = [];
    for (const bar of bars) {
      let row = ends.findIndex((end) => end < bar.from);
      if (row < 0 && ends.length < maxRows) row = ends.length;
      if (row < 0) row = ends.indexOf(Math.min(...ends));
      ends[row] = Math.max(ends[row] ?? -Infinity, bar.to);
      bar.row = row;
    }
    return { bars, rows: Math.max(1, ends.length) };
  }

  /**
   * Where each lane sits: only lanes with something in them, in LANES order. The bead
   * lane grows by `barRow` pixels per packed row so its bars sit under its dots.
   */
  function laneLayout(present, { top = 4, laneH = 24, barRows = 0, barRow = 4 } = {}) {
    let y = top;
    const out = [];
    for (const l of LANES) {
      if (!present.has(l.key)) continue;
      const h = l.key === 'bead' ? laneH + barRows * barRow : laneH;
      out.push({ key: l.key, label: l.label, y, h, mid: y + laneH / 2 });
      y += h;
    }
    return { lanes: out, bottom: y };
  }

  window.beadcause = window.beadcause || {};
  window.beadcause.effortShapes = { SHAPES, DEFAULT_SHAPE, isShape, LANES, binEvents, packBars, laneLayout };
})();
