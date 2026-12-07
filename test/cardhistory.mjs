#!/usr/bin/env node
/**
 * An open card's brief shows what you are deciding, and folds everything else into History.
 *
 *     npm test
 *     node test/cardhistory.mjs
 *
 * `briefHtml` used to be one column: the agent's context, the exhibits, the docket and
 * graph links, the bead's whole body, the whole thread, and a foot repeating the head.
 * What is pinned here:
 *
 * 1. **The lead is the `context:`, or the description only when there is no context**,
 *    and whichever leads is never drawn a second time inside History.
 * 2. **The current exchange stays visible** (the last thing each side said); every older
 *    comment goes into History, and a retired decision block says it is retired.
 * 3. **History is shut unless it was opened on this card**, and its summary counts what
 *    is inside it.
 * 4. **The card foot is gone from the brief.**
 *
 * public/app.js is one IIFE with nothing exported, so the declarations are sliced out and
 * run in a `vm`, with the Proxy stub floor test/cardpending.mjs uses.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');

let failures = 0;
function check(name, fn) {
  try {
    fn();
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}\n    ${err.message}`);
  }
}

function lift(src, opener) {
  const at = src.indexOf(opener);
  assert.notEqual(at, -1, `public/app.js no longer declares \`${opener}\``);
  if (/^function/.test(opener)) {
    // The body's brace, not a destructured parameter's: `commentHtml(c, { shut } = {})`.
    let depth = 0;
    for (let i = src.indexOf(') {', at) + 2; i < src.length; i += 1) {
      if (src[i] === '{') depth += 1;
      else if (src[i] === '}') {
        depth -= 1;
        if (!depth) return src.slice(at, i + 1);
      }
    }
    throw new Error(`unbalanced braces after ${opener}`);
  }
  let depth = 0;
  for (let i = at; i < src.length; i += 1) {
    const c = src[i];
    if (c === '{' || c === '(' || c === '[') depth += 1;
    else if (c === '}' || c === ')' || c === ']') depth -= 1;
    else if (c === ';' && depth === 0) return src.slice(at, i + 1);
  }
  throw new Error(`no statement end after ${opener}`);
}

const STUB = () => '';
const real = {
  String,
  JSON,
  Date,
  Math,
  Object,
  Boolean,
  Array,
  Set,
  RegExp,
  state: null,
  // Markdown is out of scope: wrap it so the assertions can find the text.
  renderMarkdown: (md) => `<md>${md}</md>`,
  relTime: () => '2d ago',
  // A sentinel, so "the foot is gone" is a real assertion rather than a stub's ''.
  cardFootHtml: () => '<div class="card-foot"></div>',
};
const ctx = vm.createContext(
  new Proxy(real, {
    has: () => true,
    get: (t, k) => (k in t ? t[k] : STUB),
  })
);
vm.runInContext(
  [
    lift(APP, 'const esc = ('),
    lift(APP, 'const bylineBase = ('),
    lift(APP, 'const fromMe = ('),
    lift(APP, 'const peek = ('),
    lift(APP, 'function openThreadIndexes(comments)'),
    lift(APP, 'const commentId = ('),
    lift(APP, 'const isShut = ('),
    lift(APP, 'function commentHtml(c,'),
    lift(APP, 'function briefLead(q)'),
    lift(APP, 'const isRetiredBlock = ('),
    lift(APP, 'function historyHtml(q,'),
    lift(APP, 'function briefHtml(q)'),
  ].join('\n'),
  ctx
);

const draw = (q, { historyOpen = false } = {}) => {
  real.state = { thread: new Map(), history: new Set(historyOpen ? [q.key] : []) };
  return vm.runInContext('briefHtml(Q)', Object.assign(ctx, { Q: q }));
};

/** The brief split at the History section: [visible, history]. */
const zones = (html) => {
  const at = html.indexOf('<div class="history');
  assert.notEqual(at, -1, 'no History section drawn');
  return [html.slice(0, at), html.slice(at)];
};

const comment = (id, author, text) => ({ id, author, text, created_at: '2026-12-01T00:00:00Z' });

const question = (extra = {}) => ({
  key: 'beadcause/bc-h1',
  workspace: 'beadcause',
  id: 'bc-h1',
  title: 'Fold the history',
  question: 'Which way?',
  createdAt: '2026-12-01T00:00:00Z',
  decision: { context: 'WHY-NOW', options: [] },
  sections: [
    { field: 'description', markdown: 'THE-DESCRIPTION' },
    { field: 'notes', markdown: 'THE-NOTES' },
  ],
  comments: [
    comment('c1', 'beadcause', 'OLD-MINE'),
    comment('c2', 'agent', '**Retired by `b7e-recard` — superseded.**\n\nold block'),
    comment('c3', 'agent', 'OLD-AGENT'),
    comment('c4', 'beadcause', 'LAST-MINE'),
    comment('c5', 'agent', 'LAST-AGENT'),
  ],
  ...extra,
});

check('the context leads, and the description and notes go into History', () => {
  const [now, past] = zones(draw(question()));
  assert.match(now, /<md>WHY-NOW<\/md>/);
  assert.ok(!now.includes('THE-DESCRIPTION'), 'the description is still in the visible zone');
  assert.ok(!now.includes('THE-NOTES'), 'the notes are still in the visible zone');
  assert.match(past, /<md>THE-DESCRIPTION<\/md>/);
  assert.match(past, /<md>THE-NOTES<\/md>/);
});

check('with no context, the description leads and is not repeated in History', () => {
  const html = draw(question({ decision: { options: [] } }));
  const [now, past] = zones(html);
  assert.match(now, /<md>THE-DESCRIPTION<\/md>/);
  assert.ok(!past.includes('THE-DESCRIPTION'), 'the description is drawn twice');
  assert.match(past, /<md>THE-NOTES<\/md>/);
});

check('the last thing each side said stays visible; the rest is History', () => {
  const [now, past] = zones(draw(question()));
  assert.match(now, /section-label">Latest</);
  assert.ok(now.includes('LAST-MINE') && now.includes('LAST-AGENT'), 'the current exchange is not visible');
  assert.ok(!now.includes('OLD-MINE') && !now.includes('OLD-AGENT'), 'old comments leaked into the visible zone');
  assert.ok(past.includes('OLD-MINE') && past.includes('OLD-AGENT'), 'old comments are missing from History');
  assert.ok(!past.includes('LAST-MINE'), 'the current exchange is drawn twice');
});

check('a retired decision block is marked retired, and only that one', () => {
  const [, past] = zones(draw(question()));
  assert.equal((past.match(/class="retired-tag"/g) || []).length, 1);
  assert.match(past, /class="comment from-agent shut retired"/);
});

check('History is shut by default and open when opened on this card', () => {
  const [, shut] = zones(draw(question()));
  assert.match(shut, /^<div class="history shut">/);
  assert.match(shut, /aria-expanded="false"/);
  const [, open] = zones(draw(question(), { historyOpen: true }));
  assert.match(open, /^<div class="history">/);
  assert.match(open, /aria-expanded="true"/);
});

check('the summary counts what History holds', () => {
  const [, past] = zones(draw(question({ answeredBefore: { count: 2, at: '2026-12-01T00:00:00Z' } })));
  assert.match(past, /3 earlier comments · asked 3× · created 2d ago/);
  const [, pending] = zones(draw(question({ answeredBefore: { pending: { at: 'x' } }, comments: [] })));
  assert.ok(!/asked/.test(pending), 'a pending reply counted as an earlier answer');
});

check('the docket and graph links live in History', () => {
  const [now, past] = zones(draw(question({ dependentCount: 2 })));
  assert.ok(!now.includes('graph-link'), 'a navigation link is in the visible zone');
  assert.match(past, /The docket/);
  assert.match(past, /What this is blocking/);
});

check('the card foot is no longer drawn in the brief', () => {
  assert.ok(!draw(question()).includes('card-foot'));
});

check('a bead with no comments draws no Latest section', () => {
  assert.ok(!draw(question({ comments: [] })).includes('>Latest<'));
});

if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
