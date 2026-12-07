/*
  Why something was rejected — the browser's copy of the list (bc-ip8t0.12).

  lib/rejectreasons.js is the list and says why it exists and why it is short; this is
  the same ids in the same order for the pages that draw chips from it, which are classic
  scripts and cannot import a module. test/rejectreasons.mjs fails if the two drift.

  Read through `window.beadcause.reasons`: `list(kind)` for the chips, `get(id)` for a
  name. `kind` is accepted and ignored today — one list for every kind of no is the
  point — so a later per-kind narrowing is a change here and nowhere else.
*/
(() => {
  const LIST = Object.freeze([
    Object.freeze({ id: 'scope', label: 'Scope' }),
    Object.freeze({ id: 'approach', label: 'Wrong approach' }),
    Object.freeze({ id: 'quality', label: 'Quality' }),
    Object.freeze({ id: 'duplicate', label: 'Duplicate' }),
    Object.freeze({ id: 'stale', label: 'Stale' }),
  ]);
  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  /**
   * The chip row, for a page that has no chip machinery of its own (DemoMode). `picked`
   * is the chosen id; each chip carries `data-reason` and the row's own attributes, so
   * the page's delegated click handler is the only wiring it needs.
   */
  function chipsHtml({ picked = '', attrs = '' } = {}) {
    return `<div class="chip-row verdict-reasons" role="group" aria-label="Why"${attrs ? ` ${attrs}` : ''}>${LIST.map(
      (r) => `<button type="button" class="chip" data-reason="${esc(r.id)}" aria-pressed="${r.id === picked}">${esc(r.label)}</button>`
    ).join('')}</div>`;
  }

  window.beadcause = window.beadcause || {};
  window.beadcause.reasons = {
    list: () => LIST.slice(),
    get: (id) => LIST.find((r) => r.id === id) || null,
    chipsHtml,
  };
})();
