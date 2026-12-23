// Fixtures for semgrep/html.yml — `npm run semgrep` runs these with `semgrep --test`.
// A `ruleid:` line must be reported and an `ok:` line must not. Never loaded by a page.

export async function cases(el, src, mermaid) {
  // ruleid: markdown-html-unsanitised
  el.innerHTML = window.marked.parse(src);

  // ok: markdown-html-unsanitised
  el.innerHTML = window.DOMPurify.sanitize(window.marked.parse(src, { gfm: true }));

  const html = marked.parse(src);
  // ruleid: markdown-html-unsanitised
  el.insertAdjacentHTML('beforeend', `<div class="md">${html}</div>`);

  const clean = DOMPurify.sanitize(marked.parse(src), { ADD_ATTR: ['target'] });
  // ok: markdown-html-unsanitised
  el.insertAdjacentHTML('beforeend', clean);

  const { svg } = await mermaid.render('d1', src);
  // ruleid: markdown-html-unsanitised
  el.innerHTML = svg;

  // Escaped text and constants were never markdown.
  // ok: markdown-html-unsanitised
  el.innerHTML = `<pre>${esc(src)}</pre>`;

  // ruleid: markdown-html-unsanitised
  el.outerHTML = window.marked.parseInline(src);
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
