/* The glossary page (bc-ip8t0.10): `TERMS` from public/pages.js, drawn as one card per word.
 *
 * Nothing is fetched — the words are a fact about the app, not about the tracker — so the
 * page is whole the moment pages.js has run. Each word gets an anchor (`#merge-queue`)
 * from `pages.anchor`, which is how a screen links straight to one entry; the cards are
 * written while the document is still parsing, so the browser's own fragment scroll finds
 * them and nothing here reads the hash (that is public/hashroute.js's alone). */
(() => {
  'use strict';
  const pages = window.beadcause?.pages;
  const host = document.getElementById('glossary');
  if (!host) return;
  if (!pages) {
    host.innerHTML = '<p class="subtitle bad">The list of words did not load — reload the page.</p>';
    return;
  }
  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const terms = [...pages.TERMS].sort((a, b) => a.term.localeCompare(b.term));
  host.innerHTML = terms
    .map((t) => {
      const id = pages.anchor(t.term).split('#')[1];
      const aka = t.aka?.length ? `<p class="subtitle">Also seen as ${t.aka.map((a) => `<em>${esc(a)}</em>`).join(', ')} — the same thing.</p>` : '';
      return `<section class="card" id="${esc(id)}"><h3>${esc(t.term)}</h3><p>${esc(t.def)}</p>${aka}</section>`;
    })
    .join('');
})();
