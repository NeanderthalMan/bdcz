#!/usr/bin/env node
/**
 * bc-xl7n.272 — renderMarkdown must fail soft when /vendor/marked.js or purify.js did not load.
 * Each page's renderMarkdown is lifted out of its source and run with a bare `window`.
 *
 *     node test/markdownvendor.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const root = new URL('../public/', import.meta.url);
let n = 0;
for (const file of ['app.js', 'console.js', 'foundations.js']) {
  const src = fs.readFileSync(new URL(file, root), 'utf8');
  const esc = src.match(/ {2}const esc = \(s\) =>\n[^\n]*\n/)[0];
  const helper = src.match(/ {2}let vendorMissingReported[\s\S]*?\n {2}const hasMarkdown = [^\n]*\n[^\n]*\n/)[0];
  const rm = src.match(/ {2}function renderMarkdown\([\s\S]*?\n {2}\}\n/)[0];
  const errors = [];
  const ctx = {
    window: {},
    console: { error: (m) => errors.push(m) },
    assetUrl: (x) => x, docUrl: (x) => x, isLocalPath: () => false,
  };
  vm.createContext(ctx);
  vm.runInContext(`${esc}\n${helper}\n${rm}\nthis.renderMarkdown = renderMarkdown;`, ctx);
  const out = ctx.renderMarkdown('# hi <script>x</script> & more');
  assert.match(out, /^<pre/, `${file}: plain <pre>`);
  assert.ok(!out.includes('<script>'), `${file}: escaped`);
  assert.ok(out.includes('&lt;script&gt;') && out.includes('&amp; more'), `${file}: text kept`);
  ctx.renderMarkdown('again');
  assert.equal(errors.length, 1, `${file}: reported once`);
  // with the bundle present it still goes through marked + DOMPurify
  ctx.window.marked = { parse: (s) => `<p>${s}</p>` };
  ctx.window.DOMPurify = { sanitize: (h) => `S${h}` };
  assert.equal(ctx.renderMarkdown('x'), 'S<p>x</p>', `${file}: vendor path`);
  n++;
}
console.log(`ok — ${n} renderMarkdown copies fail soft`);
