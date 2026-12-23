#!/usr/bin/env node
/**
 * Listen — a document read aloud (bc-kb8rq).
 *
 *     npm test
 *     node test/readaloud.mjs
 *
 * No synthesiser exists in Node, so this covers what can go wrong around one:
 *
 * 1. **The chunks.** A paragraph goes to the engine in sentence-sized pieces: Chrome's
 *    synthesiser stalls on a long utterance and Android's refuses input past 4000
 *    characters. Packing must keep whole sentences where it can, never pass the cap, and
 *    never drop a word.
 * 2. **What the phone is handed.** Pressing Listen with the native bridge present sends
 *    the service the whole document once, as paragraphs of chunks, from the right place —
 *    and the service's events (`at`, `state`, `end`) move the page along.
 * 3. **The two languages agree.** The page calls `BeadcauseSpeech.*` by name and Kotlin
 *    calls back with event names. A rename on one side fails silently — no button, or a
 *    button that never follows the voice — so both spellings are checked here.
 * 4. **No button where nothing can speak.** Android WebView has no `speechSynthesis`; an
 *    APK without the bridge must get no Listen at all.
 * 5. **It is wired in.** The reader and the app load it, the service worker has it in
 *    the shell, and the manifest declares the service, its permissions and the TTS query.
 *
 * Pure Node: the real `public/readaloud.js` in a vm with a hand-made window and DOM, the
 * way test/dictate.mjs loads dictate.js.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const SRC = read('public/readaloud.js');
const KT = read('android/app/src/main/java/n12n/beadcause/ReadAloudService.kt');

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
  } catch (err) {
    console.error(`✗ ${name}`);
    throw err;
  }
}

/* ------------------------------------------------------------- a tiny DOM */

function classList() {
  const set = new Set();
  return {
    add: (c) => set.add(c),
    remove: (c) => set.delete(c),
    contains: (c) => set.has(c),
    toggle: (c, on) => (on ?? !set.has(c) ? set.add(c) : set.delete(c)),
  };
}

/** A paragraph: one text node, a tag, and the handful of methods readaloud.js calls. */
function para(text, top) {
  return {
    tagName: 'P',
    childNodes: [{ nodeType: 3, nodeValue: text }],
    textContent: text,
    classList: classList(),
    isConnected: true,
    closest: () => null,
    matches: () => true,
    querySelector: () => null,
    getBoundingClientRect: () => ({ top, bottom: top + 40, height: 40 }),
    scrollIntoView() {},
  };
}

function load({ native = null, synth = false, paras = [], make = null } = {}) {
  const store = new Map();
  const body = { appendChild: (el) => (body.child = el) };
  const document = {
    body,
    title: 'Doc',
    documentElement: { lang: 'en', classList: classList() },
    createTextNode: (t) => ({ nodeType: 3, nodeValue: t }),
    createElement: (tag) => (make && tag !== 'div' ? make(tag) : {
      dataset: {},
      hidden: false,
      innerHTML: '',
      setAttribute() {},
      addEventListener(type, fn) {
        this.onclick = fn;
      },
    }),
    getSelection: () => '',
  };
  const window = {
    addEventListener() {},
    innerHeight: 800,
  };
  if (native) window.BeadcauseSpeech = native;
  if (synth) {
    window.speechSynthesis = { speak() {}, cancel() {} };
    window.SpeechSynthesisUtterance = function (t) {
      this.text = t;
    };
  }
  const localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
  };
  const ctx = vm.createContext({
    window,
    document,
    localStorage,
    navigator: { language: 'en' },
    location: { href: 'http://x/doc?p=/a.md', pathname: '/doc', search: '?p=/a.md' },
    setTimeout,
    clearTimeout,
    JSON,
  });
  vm.runInContext(SRC, ctx);
  const els = paras.map((t, i) => para(t, 100 + i * 50));
  const root = {
    dataset: {},
    addEventListener() {},
    querySelectorAll: (sel) => (sel === '.ra-cur' ? els.filter((e) => e.classList.contains('ra-cur')) : els),
    querySelector: () => null,
  };
  const ra = window.beadcause.readaloud;
  const click = (act) => body.child.onclick({ target: { closest: () => ({ dataset: { ra: act } }) } });
  return { ra, root, els, body, click, store };
}

/* ---------------------------------------------------------------- 1. chunks */

test('a short paragraph is one chunk', () => {
  const { ra } = load({ synth: true });
  assert.deepEqual([...ra._t.chunks('One. Two!  Three?', 220)], ['One. Two! Three?']);
});

test('sentences are packed whole and never past the cap', () => {
  const { ra } = load({ synth: true });
  const s = 'The water rose a hand higher than the tide-marks said. '.repeat(12);
  const out = ra._t.chunks(s, 120);
  assert.ok(out.length > 1);
  for (const c of out) {
    assert.ok(c.length <= 120, `${c.length} > 120`);
    assert.match(c, /\.$/, 'ends on a whole sentence');
  }
  assert.equal(out.join(' '), s.trim(), 'no word dropped');
});

test('one sentence longer than the cap is cut at a comma or space, not mid-word', () => {
  const { ra } = load({ synth: true });
  const s = 'word, '.repeat(100) + 'end.';
  const out = ra._t.chunks(s, 100);
  for (const c of out) assert.ok(c.length <= 100);
  assert.equal(out.join(' ').replace(/\s+/g, ' '), s.trim());
  assert.ok(out.every((c) => !/^\S*,\S/.test(c)));
});

test('nothing to say is no chunks', () => {
  const { ra } = load({ synth: true });
  assert.equal(ra._t.chunks('   ', 100).length, 0);
});

/* ------------------------------------------------------- 2. the phone's half */

function bridge() {
  const calls = [];
  const rec = (name) => (...a) => calls.push([name, ...a]);
  return {
    calls,
    speechAvailable: () => true,
    speak: rec('speak'),
    pause: rec('pause'),
    resume: rec('resume'),
    seek: rec('seek'),
    setRate: rec('setRate'),
    stop: rec('stop'),
    speechState: () => JSON.stringify({ active: false }),
  };
}

test('Listen hands the service the whole document once, from the top', () => {
  const b = bridge();
  const { ra, root, click } = load({ native: b, paras: ['First paragraph. It has two sentences.', 'Second.'] });
  assert.ok(ra.attach(root, { id: '/a.md', title: 'A' }));
  click('listen');
  const speak = b.calls.find((c) => c[0] === 'speak');
  assert.ok(speak, 'speak was called');
  const doc = JSON.parse(speak[1]);
  assert.equal(doc.id, '/a.md');
  assert.equal(doc.title, 'A');
  assert.equal(doc.p, 0);
  assert.deepEqual(doc.paras, [['First paragraph. It has two sentences.'], ['Second.']]);
});

test("the service's events move the highlight and end the reading", () => {
  const b = bridge();
  const { ra, root, els, click, store } = load({ native: b, paras: ['One.', 'Two.', 'Three.'] });
  ra.attach(root, { id: '/a.md', title: 'A' });
  click('listen');
  ra.native(JSON.stringify({ e: 'at', id: '/a.md', p: 1, k: 0 }));
  assert.ok(els[1].classList.contains('ra-cur'));
  assert.ok(!els[0].classList.contains('ra-cur'));
  assert.match(store.get('beadcause.readaloud.v1'), /"\/a\.md":\{"p":1/, 'where you are is remembered');
  ra.native(JSON.stringify({ e: 'at', id: '/other.md', p: 2, k: 0 }));
  assert.ok(els[1].classList.contains('ra-cur'), "another document's progress is not this one's");
  ra.native(JSON.stringify({ e: 'end', id: '/a.md' }));
  assert.ok(!els[1].classList.contains('ra-cur'), 'the mark goes when it ends');
  assert.ok(!/\/a\.md/.test(store.get('beadcause.readaloud.v1')), 'a finished document starts from the top next time');
});

test('at the top of a document heard before, Listen resumes where it stopped', () => {
  const b = bridge();
  const { ra, root, click, store } = load({ native: b, paras: ['One.', 'Two.', 'Three.'] });
  store.set('beadcause.readaloud.v1', JSON.stringify({ '/a.md': { p: 2, n: 3, at: 1 } }));
  ra.attach(root, { id: '/a.md' });
  click('listen');
  assert.equal(JSON.parse(b.calls.find((c) => c[0] === 'speak')[1]).p, 2);
});

test('pause, next and speed go to the service', () => {
  const b = bridge();
  const { ra, root, click } = load({ native: b, paras: ['One.', 'Two.', 'Three.'] });
  ra.attach(root, { id: '/a.md' });
  click('listen');
  click('toggle');
  click('next');
  click('rate');
  const names = b.calls.map((c) => c[0]);
  assert.ok(names.includes('pause'));
  assert.deepEqual(b.calls.find((c) => c[0] === 'seek'), ['seek', 1]);
  assert.deepEqual(b.calls.find((c) => c[0] === 'setRate'), ['setRate', '1.25']);
});

test('a new document on the service clears the old one off this page (bc-xl7n.445.3)', () => {
  const b = bridge();
  const { ra, root, els, click, body } = load({ native: b, paras: ['One.', 'Two.', 'Three.'] });
  ra.attach(root, { id: '/brief', title: 'Brief' });
  click('listen');
  ra.native(JSON.stringify({ e: 'at', id: '/brief', p: 1, k: 0 }));
  assert.ok(els[1].classList.contains('ra-cur'));
  // Another page hands the service a different file: it says so with a state for that id.
  ra.native(JSON.stringify({ e: 'state', id: '/notes.txt', title: 'notes', active: true, playing: true }));
  assert.ok(!els[1].classList.contains('ra-cur'), 'the old highlight goes');
  assert.match(body.child.innerHTML, /ra-foreign/, 'the bar shows the other document');
  assert.match(body.child.innerHTML, /Reading notes/);
  assert.doesNotMatch(body.child.innerHTML, /data-ra="next"/, 'no prev/next bound to the old paragraphs');
  b.calls.length = 0;
  click('next');
  assert.deepEqual(b.calls, [], "next does not move the other document by this one's index");
  click('toggle');
  assert.deepEqual(b.calls.map((c) => c[0]), ['pause'], 'pause drives the document that is playing');
});

/* ---------------------------------------------- the plain-text file, by paragraph */

/** A hand-made element enough for preParas: text nodes, children, a className. */
function el(tag, rects) {
  const node = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    classList: classList(),
    childNodes: [],
    isConnected: true,
    scrolled: 0,
    get children() {
      return this.childNodes.filter((n) => n.nodeType === 1);
    },
    set className(c) {
      this.classList.add(c);
    },
    get textContent() {
      return this.childNodes.map((n) => (n.nodeType === 3 ? n.nodeValue : n.textContent)).join('');
    },
    set textContent(t) {
      this.childNodes = [{ nodeType: 3, nodeValue: t }];
    },
    replaceChildren(...n) {
      this.childNodes = n;
    },
    closest: (sel) => (sel.includes('pre') && tag === 'pre' ? node : null),
    querySelector: () => null,
    getBoundingClientRect: () => rects?.shift() || { top: 0, bottom: 0, height: 0 },
    scrollIntoView() {
      this.scrolled++;
    },
  };
  return node;
}

test("a plain-text file's paragraphs are each their own element", () => {
  const text = 'First para,\nsame para.\n\nSecond.\n\n\nThird.\n';
  const t = load({ native: bridge(), make: el });
  const pre = el('pre');
  pre.textContent = text;
  const list = t.ra._t.blocks({ querySelectorAll: () => [pre], querySelector: () => null });
  assert.deepEqual([...list.map((x) => x.text)], ['First para, same para.', 'Second.', 'Third.']);
  assert.equal(pre.children.length, 3);
  assert.ok(list.every((x, i) => x.el === pre.children[i] && x.el.classList.contains('ra-para')), 'each block is its own span');
  assert.equal(pre.textContent, text, 'the text is unchanged, blank lines and all');
  const again = t.ra._t.blocks({ querySelectorAll: () => [pre], querySelector: () => null });
  assert.ok(again.every((x, i) => x.el === list[i].el), 'a second reading finds the same spans');
});

test('a plain-text file starts, taps, highlights and scrolls by paragraph, not by <pre>', () => {
  const b = bridge();
  const t = load({ native: b, make: el });
  const pre = el('pre');
  pre.textContent = 'Zero.\n\nOne.\n\nTwo.\n\nThree.';
  let tap = null;
  const root = {
    dataset: {},
    addEventListener: (type, fn) => (tap = fn),
    querySelectorAll: (sel) => (sel === '.ra-cur' ? [pre, ...pre.children].filter((e) => e.classList.contains('ra-cur')) : [pre]),
    querySelector: () => null,
  };
  // Paragraphs 0 and 1 scrolled off the top; 2 is the first on screen; 3 is below the fold.
  const at = { 0: [-300, -250], 1: [-200, -150], 2: [100, 140], 3: [900, 940] };
  t.ra.attach(root, { id: '/notes.txt', title: 'notes' });
  const origBlocks = t.ra._t.blocks(root);
  origBlocks.forEach((x, i) => (x.el.getBoundingClientRect = () => ({ top: at[i][0], bottom: at[i][1], height: 40 })));
  t.click('listen');
  const doc = JSON.parse(b.calls.find((c) => c[0] === 'speak')[1]);
  assert.equal(doc.paras.length, 4);
  assert.equal(doc.p, 2, 'Listen starts at the paragraph on screen, not paragraph 0');
  const [s0, s1, s2, s3] = pre.children;
  t.ra.native(JSON.stringify({ e: 'at', id: '/notes.txt', p: 3, k: 0 }));
  assert.ok(s3.classList.contains('ra-cur') && !pre.classList.contains('ra-cur'), 'the highlight is the paragraph');
  assert.equal(s3.scrolled, 1, 'the paragraph below the fold is scrolled to');
  assert.equal(pre.scrolled, 0, 'the <pre> itself is never scrolled');
  t.ra.native(JSON.stringify({ e: 'at', id: '/notes.txt', p: 2, k: 0 }));
  assert.equal(s2.scrolled, 0, 'a paragraph already on screen is left where it is');
  b.calls.length = 0;
  tap({
    currentTarget: root,
    target: { closest: (sel) => (sel === '.ra-para' ? s1 : sel.startsWith('a,') ? null : pre) },
  });
  assert.deepEqual(b.calls.find((c) => c[0] === 'seek'), ['seek', 1], 'a tap jumps to the tapped paragraph');
  assert.ok(s1.classList.contains('ra-cur') && !s0.classList.contains('ra-cur'));
});

/* -------------------------------------------------- 3. the two languages */

test('every BeadcauseSpeech method the page calls is a @JavascriptInterface in Kotlin', () => {
  const called = new Set([...SRC.matchAll(/nativeBridge\(\)\?\.(\w+)\(|\bn\.(speech\w+)\(/g)].map((m) => m[1] || m[2]));
  const exposed = new Set([...KT.matchAll(/@JavascriptInterface\s+fun (\w+)/g)].map((m) => m[1]));
  assert.ok(called.size >= 7, `found ${[...called]}`);
  for (const name of called) assert.ok(exposed.has(name), `Kotlin has no @JavascriptInterface fun ${name}`);
});

test('every event Kotlin sends is one the page handles', () => {
  const sent = new Set([...KT.matchAll(/put\("e", "(\w+)"\)/g)].map((m) => m[1]));
  assert.deepEqual([...sent].sort(), ['at', 'end', 'error', 'state']);
  for (const e of sent) assert.ok(SRC.includes(`m.e === '${e}'`), `readaloud.js ignores '${e}'`);
  assert.ok(KT.includes('"BeadcauseSpeech"') && SRC.includes('window.BeadcauseSpeech'), 'one name for the bridge');
  assert.ok(KT.includes('window.beadcause.readaloud.native('), 'Kotlin calls the handler the page exports');
});

/* ---------------------------------------------------- 4. nothing to speak with */

test('no bridge and no speechSynthesis: no Listen at all', () => {
  const { ra, root } = load({ paras: ['One.'] });
  assert.equal(ra.available(), '');
  assert.equal(ra.attach(root, { id: '/a.md' }), null);
});

test('a bridge that says no engine falls back to the browser, or to nothing', () => {
  const b = { ...bridge(), speechAvailable: () => false };
  assert.equal(load({ native: b }).ra.available(), '');
  assert.equal(load({ native: b, synth: true }).ra.available(), 'web');
});

/* -------------------------------------------------------------- 5. wiring */

test('the reader, the app and the shell all carry it', () => {
  assert.match(read('public/doc.html'), /<script src="\/readaloud\.js"><\/script>\s*<script src="\/doc\.js">/);
  assert.match(read('public/index.html'), /<script src="\/readaloud\.js"><\/script>/);
  assert.match(read('public/sw.js'), /'\/readaloud\.js'/);
  assert.match(read('public/doc.js'), /readaloud\?\.attach\(out/);
});

test('the manifest declares the service, its permissions and the TTS query', () => {
  const m = read('android/app/src/main/AndroidManifest.xml');
  assert.match(m, /android:name="\.ReadAloudService"[\s\S]*?android:foregroundServiceType="mediaPlayback"/);
  assert.match(m, /FOREGROUND_SERVICE_MEDIA_PLAYBACK/);
  assert.match(m, /android\.permission\.WAKE_LOCK/);
  assert.match(m, /android\.intent\.action\.TTS_SERVICE/);
  for (const a of ['DocActivity', 'MainActivity']) {
    assert.match(read(`android/app/src/main/java/n12n/beadcause/${a}.kt`), /SpeechBridge\.install\(/, `${a} installs the bridge`);
  }
});

console.log(`readaloud: ${passed} passed`);
