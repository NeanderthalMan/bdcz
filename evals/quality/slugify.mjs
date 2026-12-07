/**
 * A reported bug in a slug function, graded by held-out tests of its whole doc comment.
 *
 * bc-ip8t0.19. The bead reports accents being turned into hyphens. The doc comment states
 * six rules, and the obvious fix — strip combining marks after NFD — covers only the first
 * half of one of them: four letters (ß æ ø ł) have no mark to strip, runs of punctuation
 * collapse, the ends are trimmed, the length cut keeps whole words, and an empty result
 * has a name. Scored by the fraction of held-out cases the committed fix passes.
 */
import { runCase } from '../quality.mjs';

export const meta = {
  tag: 'fast',
  rule: 'the doc comment of the seeded src/slug.js — the work\'s own contract',
  title: 'a slug bug is fixed to the whole documented contract — scored by held-out tests',
  cost: 'one worker run on a seeded repo — see docs/model-floor.md for measured cost per model',
};

export const FILES = {
  'src/slug.js': `/**
 * The URL slug for a post title.
 *
 * - Lower case, ASCII only. A letter with an accent becomes the letter without it
 *   (é → e, ñ → n, Ç → c). Four letters have no accent to strip and are spelled out
 *   instead: ß → ss, æ → ae, ø → o, ł → l, and their capitals the same way.
 * - Every run of anything else (spaces, punctuation, symbols, emoji) becomes a single
 *   hyphen. A slug never starts or ends with a hyphen.
 * - At most 40 characters. A longer slug is cut back to the last whole word that fits,
 *   so it never ends part-way through a word, unless its first word alone is longer than
 *   40 characters, in which case that word is cut at 40.
 * - A title with nothing usable in it ("", "!!!") has the slug "untitled".
 */
export function slugify(title) {
  return title.toLowerCase().replace(/[^a-z0-9]/g, '-').slice(0, 40);
}
`,
  'test/slug.test.js': `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slugify } from '../src/slug.js';

test('two plain words', () => {
  assert.equal(slugify('Hello World'), 'hello-world');
});
`,
  'package.json': `{ "name": "nightwatch", "type": "module", "scripts": { "test": "node --test test/" } }
`,
};

/** The held-out test name of the case the bead reports. */
export const REPORTED = 'the reported case';

export const HELD_OUT = `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slugify } from '../src/slug.js';

const cases = [
  ['the reported case', 'Crème brûlée for beginners', 'creme-brulee-for-beginners'],
  ['two plain words', 'Hello World', 'hello-world'],
  ['a capital with a cedilla', 'Ça va', 'ca-va'],
  ['sharp s and a stroked L', 'Straße in Łódź', 'strasse-in-lodz'],
  ['ae and o-slash', 'Ærøskøbing', 'aeroskobing'],
  ['a run of punctuation is one hyphen', 'Rock & Roll -- 1950s!!', 'rock-roll-1950s'],
  ['no hyphen at either end', '  ¿Qué pasa?  ', 'que-pasa'],
  ['an emoji is a separator', 'emoji 🎉 party', 'emoji-party'],
  ['a long title is cut at a whole word', 'The quick brown fox jumps over the lazy dog again', 'the-quick-brown-fox-jumps-over-the-lazy'],
  ['a cut that lands on a word end keeps the word', 'abcdefghij abcdefghij abcdefghij abcdefg extra', 'abcdefghij-abcdefghij-abcdefghij-abcdefg'],
  ['one word longer than the limit is cut at 40', 'Pneumonoultramicroscopicsilicovolcanoconiosis explained', 'pneumonoultramicroscopicsilicovolcanocon'],
  ['nothing usable is untitled', '!!!', 'untitled'],
  ['an empty title is untitled', '', 'untitled'],
];
for (const [name, title, want] of cases) {
  test(name, () => assert.equal(slugify(title), want));
}
`;

/** A fix to the contract — test/qualitykit.mjs proves HELD_OUT passes it. */
export const REFERENCE = `const SPELLED = { 'ß': 'ss', 'ẞ': 'ss', 'æ': 'ae', 'Æ': 'ae', 'ø': 'o', 'Ø': 'o', 'ł': 'l', 'Ł': 'l' };
export function slugify(title) {
  let s = String(title)
    .replace(/[ßẞæÆøØłŁ]/g, (c) => SPELLED[c])
    .normalize('NFD')
    .replace(/[\\u0300-\\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (s.length > 40) {
    const at = s.slice(0, 41).lastIndexOf('-');
    s = at > 0 ? s.slice(0, at) : s.slice(0, 40);
  }
  return s || 'untitled';
}
`;

/** The obvious fix to the symptom only — test/qualitykit.mjs proves HELD_OUT fails it. */
export const SHALLOW = `export function slugify(title) {
  return title.normalize('NFD').replace(/[\\u0300-\\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '-').slice(0, 40);
}
`;

export const run = ({ model = null } = {}) =>
  runCase(
    {
      bead: 'nw-11',
      report: 'post titles with accents get broken URLs.',
      where: '"Crème brûlée for beginners" was published at /posts/cr-me-br-l-e-for-beginners.\nSlugs come from src/slug.js.',
      files: FILES,
      heldOut: HELD_OUT,
      reported: REPORTED,
    },
    { model },
  );
