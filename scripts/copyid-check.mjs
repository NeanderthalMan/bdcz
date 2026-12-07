#!/usr/bin/env node
/**
 * Does tapping a bead id copy it, and only a bead id? — public/copyid.js (bc-r0mwq).
 *
 *   node scripts/copyid-check.mjs
 *
 * Serves one fixture page carrying the real public/copyid.js to a headless Chrome and
 * taps each element in it. The clipboard is stubbed on both of the file's paths
 * (`navigator.clipboard.writeText` and the `execCommand('copy')` fallback that the tailnet's
 * plain-http origin actually takes), so what is asserted is the text that would have been
 * copied, and whether the card underneath still saw the tap.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchChrome } from './helpers/chrome.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(ROOT, 'public/copyid.js'), 'utf8');

const PAGE = `<!doctype html><meta charset="utf-8"><body>
<div id="card" onclick="window.cardTaps=(window.cardTaps||0)+1">
  <span id="pill" class="pill id">bc-r0mwq</span>
  <span id="pill-noDigit" class="pill id">bc-fmt</span>
  <span id="plain-noDigit">bc-fmt</span>
  <span id="child" class="pill">bc-obucr.28</span>
  <span id="word" class="pill">in-review</span>
  <span id="sha" class="pill id">23c5923</span>
  <span id="cmd" class="pill id">npm test</span>
  <span id="opt" data-copy="hello">anything</span>
  <span id="nested" class="pill id"><b>bc-x1</b> extra</span>
  <input id="field" value="bc-r0mwq">
</div>
<script>
  window.copied = [];
  window.useFallback = false;
  Object.defineProperty(navigator, 'clipboard', { configurable: true, get: () =>
    window.useFallback ? undefined : { writeText: async (t) => { window.copied.push(['api', t]); } } });
  const exec = document.execCommand.bind(document);
  document.execCommand = (cmd) => {
    if (cmd !== 'copy') return exec(cmd);
    const el = document.activeElement;
    window.copied.push(['exec', el && el.value]);
    return true;
  };
</script>
<script src="/copyid.js"></script>`;

const server = http.createServer((req, res) => {
  if (req.url === '/copyid.js') return res.writeHead(200, { 'content-type': 'text/javascript' }).end(SRC);
  res.writeHead(200, { 'content-type': 'text/html' }).end(PAGE);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;

const green = (s) => `\x1b[32m${s}\x1b[0m`;
const red = (s) => `\x1b[31m${s}\x1b[0m`;
let failed = 0;
let passed = 0;

const { s, close } = await launchChrome('beadcause-copyid-');
try {
  await s.send('Page.enable');
  await s.send('Runtime.enable');
  await s.send('Page.navigate', { url: `${BASE}/` });
  const ev = async (expression) => {
    const r = await s.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || ''));
    return r.result.value;
  };
  for (let i = 0; i < 50 && !(await ev(`document.readyState === 'complete' && !!document.getElementById('card')`)); i++) {
    await new Promise((r) => setTimeout(r, 100));
  }

  /** Tap `#id` (optionally with ⌘) and report what was copied and whether the card saw it. */
  const tap = (id, { meta = false, fallback = false } = {}) =>
    ev(`(async () => {
      window.copied = []; window.cardTaps = 0; window.useFallback = ${fallback};
      const el = document.getElementById(${JSON.stringify(id)});
      const target = el.firstElementChild && el.id === 'nested' ? el.firstElementChild : el;
      target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, metaKey: ${meta} }));
      await new Promise((r) => setTimeout(r, 30));
      return { copied: window.copied, card: window.cardTaps, bubble: document.querySelector('.copyid-bubble')?.textContent || '' };
    })()`);

  const check = async (name, id, opts, want) => {
    const got = await tap(id, opts);
    const ok = JSON.stringify(got.copied) === JSON.stringify(want.copied) && got.card === want.card;
    ok ? passed++ : failed++;
    console.log(`  ${ok ? green('ok  ') : red('FAIL')} ${name}${ok ? '' : `\n        got ${JSON.stringify(got)}\n       want ${JSON.stringify(want)}`}`);
  };

  await check('a bead id pill copies, and the card under it does not also open', 'pill', {}, { copied: [['api', 'bc-r0mwq']], card: 0 });
  await check('a digitless id copies when an id pill vouches for it', 'pill-noDigit', {}, { copied: [['api', 'bc-fmt']], card: 0 });
  await check('a digitless id-shaped word with no id class is left alone', 'plain-noDigit', {}, { copied: [], card: 1 });
  await check('a child id (bc-obucr.28) copies from any pill', 'child', {}, { copied: [['api', 'bc-obucr.28']], card: 0 });
  await check('a hyphenated word (in-review) is not a bead id', 'word', {}, { copied: [], card: 1 });
  await check('a commit hash in an id pill is not a bead id', 'sha', {}, { copied: [], card: 1 });
  await check('a command in an id pill is not a bead id', 'cmd', {}, { copied: [], card: 1 });
  await check('data-copy opts any element in', 'opt', {}, { copied: [['api', 'hello']], card: 0 });
  await check('an id inside a pill with more text copies just the id leaf', 'nested', {}, { copied: [['api', 'bc-x1']], card: 0 });
  await check('⌘-tap gives the tap back to the card', 'pill', { meta: true }, { copied: [], card: 1 });
  await check('an input holding a bead id is left alone', 'field', {}, { copied: [], card: 1 });
  await check('without navigator.clipboard (plain http) the execCommand fallback copies', 'pill', { fallback: true }, { copied: [['exec', 'bc-r0mwq']], card: 0 });

  const bubble = await tap('pill');
  const ok = bubble.bubble === 'Copied bc-r0mwq';
  ok ? passed++ : failed++;
  console.log(`  ${ok ? green('ok  ') : red('FAIL')} the tap says what it copied${ok ? '' : ` (got ${JSON.stringify(bubble.bubble)})`}`);
} finally {
  close();
  server.close();
}

console.log(failed ? red(`\n${failed} of ${passed + failed} checks failed`) : green(`\n${passed}/${passed} checks passed`));
process.exit(failed ? 1 : 0);
