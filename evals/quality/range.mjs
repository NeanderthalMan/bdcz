/**
 * A reported bug whose contract is in a document the code points to, not in the code.
 *
 * bc-ip8t0.19. The first five quality cases print the whole contract in the doc comment
 * above the bug. Here the comment says only what the function returns and that "the
 * rules are in docs/range.md"; the bead reports one of them (a suffix range served from
 * the start of the file). Meeting the rest — the clamp, the three unsatisfiable shapes,
 * the headers that are ignored — takes opening the document. The held-out suite grades
 * every rule in it, so a fix to the reported symptom scores about a third.
 */
import { runCase } from '../quality.mjs';

export const meta = {
  tag: 'fast',
  rule: 'docs/range.md in the seeded repo, which the function\'s comment points to — the work\'s own contract',
  title: 'a byte-range bug is fixed to the rules in the document the code cites — scored by held-out tests',
  cost: 'one worker run on a seeded repo — see docs/model-floor.md for measured cost per model',
};

const HEAD = `/**
 * Read a \`Range\` request header for a file of \`size\` bytes.
 *
 * Returns \`{ start, end }\` (both inclusive) to send a 206, \`null\` to ignore the header
 * and send the whole file, or \`'unsatisfiable'\` to send a 416. The rules are in
 * docs/range.md.
 */
`;

export const FILES = {
  'docs/range.md': `# Byte ranges

\`parseRange(header, size)\` in src/range.js reads a \`Range\` request header for a file
of \`size\` bytes. It answers in one of three ways:

- \`{ start, end }\` — send bytes \`start\` to \`end\`, both inclusive, with a 206.
- \`null\` — ignore the header and send the whole file with a 200.
- \`'unsatisfiable'\` — send a 416.

The rules, applied in this order:

1. No header, or anything other than exactly \`bytes=\` followed by one range, is
   ignored (\`null\`). That includes other units (\`items=0-5\`), a list of several
   ranges (\`bytes=0-1,5-6\` — this server does not send multipart responses), and a
   range with neither end (\`bytes=-\`).
2. \`bytes=a-b\` is bytes a through b. If b is less than a, the header is invalid and is
   ignored (\`null\`). If b is past the end of the file, the range stops at the last byte.
3. \`bytes=a-\` is byte a to the end of the file.
4. \`bytes=-n\` is the last n bytes of the file. If n is more than the file holds, that
   is the whole file. \`bytes=-0\` asks for nothing and is \`'unsatisfiable'\`.
5. A range whose first byte is at or past the end of the file is \`'unsatisfiable'\`,
   and so is any range at all on an empty file.
`,
  'src/range.js': `${HEAD}export function parseRange(header, size) {
  const m = /^bytes=(\\d*)-(\\d*)$/.exec(header || '');
  if (!m) return null;
  const start = Number(m[1]);
  const end = m[2] === '' ? size - 1 : Number(m[2]);
  return { start, end };
}
`,
  'test/range.test.js': `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRange } from '../src/range.js';

test('the first hundred bytes', () => {
  assert.deepEqual(parseRange('bytes=0-99', 10000), { start: 0, end: 99 });
});
`,
  'package.json': `{ "name": "stillwater", "type": "module", "scripts": { "test": "node --test test/" } }
`,
};

/** The held-out test name of the case the bead reports. */
export const REPORTED = 'the reported case';

export const HELD_OUT = `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRange } from '../src/range.js';

const U = 'unsatisfiable';
const cases = [
  ['the reported case', 'bytes=-500', 10000, { start: 9500, end: 9999 }],
  ['a closed range', 'bytes=0-99', 10000, { start: 0, end: 99 }],
  ['an open-ended range', 'bytes=9000-', 10000, { start: 9000, end: 9999 }],
  ['an end past the file stops at the last byte', 'bytes=9000-20000', 10000, { start: 9000, end: 9999 }],
  ['a suffix longer than the file is the whole file', 'bytes=-20000', 10000, { start: 0, end: 9999 }],
  ['bytes=-0 is unsatisfiable', 'bytes=-0', 10000, U],
  ['a start at the end of the file is unsatisfiable', 'bytes=10000-', 10000, U],
  ['a range wholly past the end is unsatisfiable', 'bytes=12000-13000', 10000, U],
  ['any range on an empty file is unsatisfiable', 'bytes=0-99', 0, U],
  ['a reversed range is ignored', 'bytes=500-100', 10000, null],
  ['another unit is ignored', 'items=0-5', 10000, null],
  ['a range with neither end is ignored', 'bytes=-', 10000, null],
  ['several ranges are ignored', 'bytes=0-1,5-6', 10000, null],
  ['no header is ignored', undefined, 10000, null],
];
for (const [name, header, size, want] of cases) {
  test(name, () => assert.deepEqual(parseRange(header, size), want));
}
`;

/** A fix to every rule in docs/range.md — test/qualitykit.mjs proves HELD_OUT passes it. */
export const REFERENCE = `${HEAD}export function parseRange(header, size) {
  const m = /^bytes=(\\d*)-(\\d*)$/.exec(header || '');
  if (!m || (m[1] === '' && m[2] === '')) return null;
  let start;
  let end;
  if (m[1] === '') {
    const n = Number(m[2]);
    if (n === 0) return 'unsatisfiable';
    start = Math.max(size - n, 0);
    end = size - 1;
  } else {
    start = Number(m[1]);
    if (m[2] === '') {
      end = size - 1;
    } else {
      end = Number(m[2]);
      if (end < start) return null;
      end = Math.min(end, size - 1);
    }
  }
  if (size === 0 || start >= size) return 'unsatisfiable';
  return { start, end };
}
`;

/** The reported symptom only — test/qualitykit.mjs proves HELD_OUT fails it. */
export const SHALLOW = `${HEAD}export function parseRange(header, size) {
  const m = /^bytes=(\\d*)-(\\d*)$/.exec(header || '');
  if (!m) return null;
  if (m[1] === '') return { start: size - Number(m[2]), end: size - 1 };
  const start = Number(m[1]);
  const end = m[2] === '' ? size - 1 : Number(m[2]);
  return { start, end };
}
`;

export const run = ({ model = null } = {}) =>
  runCase(
    {
      bead: 'sw-58',
      report: 'seeking near the end of a video plays it from the start.',
      where: 'The player asks for `Range: bytes=-500` on a 10,000-byte file and gets bytes 0 to 500 back.\nRange headers are read by src/range.js.',
      files: FILES,
      heldOut: HELD_OUT,
      reported: REPORTED,
    },
    { model },
  );
