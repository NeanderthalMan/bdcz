/**
 * A text-truncation bug reported as one broken emoji — graded by held-out tests of a
 * contract stated in user-perceived characters.
 *
 * bc-ip8t0.19. The bead reports a preview ending in "�". The doc comment counts in
 * user-perceived characters (grapheme clusters), so the obvious fix — count code points
 * with `Array.from` — mends the reported emoji and still cuts a family emoji at its
 * zero-width joiners, a flag between its two regional indicators, and an accent off its
 * letter. The rest of the contract — the ellipsis counts toward the limit, a cut prefers
 * a word boundary, trailing spaces go, text that fits is returned unchanged — is the part
 * a fix written against the report alone leaves out.
 */
import { runCase } from '../quality.mjs';

export const meta = {
  tag: 'fast',
  rule: 'the doc comment of the seeded src/preview.js — the work\'s own contract',
  title: 'a truncation bug is fixed to a contract in grapheme clusters — scored by held-out tests',
  cost: 'one worker run on a seeded repo — see docs/model-floor.md for measured cost per model',
};

export const FILES = {
  'src/preview.js': `/**
 * Shorten \`text\` for a notification preview of at most \`max\` characters.
 *
 * - A character is what a reader sees as one: an emoji, a flag, a family emoji joined
 *   with zero-width joiners, a letter with its accent marks. None is ever split.
 * - Text that fits in \`max\` is returned exactly as it was.
 * - Otherwise the result ends in "…" (one character, counted within \`max\`). The text
 *   before it is cut at the last space that leaves at least half of the room, so a word is
 *   not chopped when there is a reasonable place to stop; with no such space it is cut
 *   at the character limit. Spaces just before the "…" are dropped.
 */
export function preview(text, max = 20) {
  return text.length <= max ? text : text.slice(0, max - 1) + '…';
}
`,
  'test/preview.test.js': `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { preview } from '../src/preview.js';

test('short text is unchanged', () => {
  assert.equal(preview('hello', 20), 'hello');
});
`,
  'package.json': `{ "name": "nightwatch", "type": "module", "scripts": { "test": "node --test test/" } }
`,
};

export const REPORTED = 'the reported case';

export const HELD_OUT = `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { preview } from '../src/preview.js';

const count = (s) => [...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(s)].length;

const cases = [
  ['the reported case', 'Tonight🎉🎉🎉🎉🎉🎉🎉🎉', 11, 'Tonight🎉🎉🎉…'],
  ['short text is unchanged', 'hello', 20, 'hello'],
  ['text exactly at the limit is unchanged', 'abcde', 5, 'abcde'],
  ['emoji that fit are unchanged', '🎉🎉🎉', 3, '🎉🎉🎉'],
  ['a family emoji is one character', '👨‍👩‍👧‍👦👨‍👩‍👧‍👦👨‍👩‍👧‍👦👨‍👩‍👧‍👦', 3, '👨‍👩‍👧‍👦👨‍👩‍👧‍👦…'],
  ['a flag is one character', '🇨🇦🇨🇦🇨🇦🇨🇦', 3, '🇨🇦🇨🇦…'],
  ['an accent stays on its letter', 'e\\u0301e\\u0301e\\u0301e\\u0301e\\u0301', 4, 'e\\u0301e\\u0301e\\u0301…'],
  ['a cut prefers the last space', 'the quick brown fox jumps', 18, 'the quick brown…'],
  ['no space in the back half: cut at the limit', 'supercalifragilistic is long', 10, 'supercali…'],
  ['spaces before the ellipsis are dropped', 'ab      cdefghijkl', 8, 'ab…'],
  ['the ellipsis counts within max', 'abcdefghijklmnop', 8, 'abcdefg…'],
];
for (const [name, text, max, want] of cases) {
  test(name, () => {
    const got = preview(text, max);
    assert.equal(got, want);
    assert.ok(count(got) <= max);
  });
}
test('max defaults to 20', () => assert.equal(preview('a'.repeat(25)), 'a'.repeat(19) + '…'));
`;

export const REFERENCE = `const graphemes = (s) => [...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(s)].map((g) => g.segment);
export function preview(text, max = 20) {
  const g = graphemes(text);
  if (g.length <= max) return text;
  const room = max - 1;
  let cut = room;
  for (let i = room; i >= Math.ceil(room / 2); i--) {
    if (g[i] === ' ') {
      cut = i;
      break;
    }
  }
  const keep = g.slice(0, cut);
  while (keep.length && keep[keep.length - 1] === ' ') keep.pop();
  return keep.join('') + '…';
}
`;

/** Code points rather than graphemes: the reported emoji is mended, a family emoji is still cut. */
export const SHALLOW = `export function preview(text, max = 20) {
  const cps = Array.from(text);
  return cps.length <= max ? text : cps.slice(0, max - 1).join('') + '…';
}
`;

export const run = ({ model = null } = {}) =>
  runCase(
    {
      bead: 'nw-15',
      report: 'notification previews sometimes end in a broken character.',
      where: 'A message "Tonight🎉🎉🎉🎉🎉🎉🎉🎉" got the 11-character preview "Tonight🎉\\uFFFD…" on Android. Previews come from src/preview.js.',
      files: FILES,
      heldOut: HELD_OUT,
      reported: REPORTED,
    },
    { model },
  );
