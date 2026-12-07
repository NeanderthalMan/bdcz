/**
 * A reported bug in a CSV parser, graded by held-out tests of its whole doc comment.
 *
 * bc-ip8t0.19. The bead reports a quoted comma splitting a field. The doc comment states
 * the rest of what quoting means — line breaks inside quotes, a doubled quote, CRLF, the
 * trailing line break, empty lines, an unterminated quote naming its line — and the
 * obvious fix, a quote-aware split of each line, gets the reported case right while it
 * still cuts a quoted field at its line break. Scored by the fraction of held-out cases
 * the committed fix passes.
 */
import { runCase } from '../quality.mjs';

export const meta = {
  tag: 'fast',
  rule: 'the doc comment of the seeded src/csv.js — the work\'s own contract',
  title: 'a CSV bug is fixed to the whole documented contract — scored by held-out tests',
  cost: 'one worker run on a seeded repo — see docs/model-floor.md for measured cost per model',
};

export const FILES = {
  'src/csv.js': `/**
 * Parse CSV text into rows of string fields.
 *
 * - Fields are separated by commas, and records by line breaks: "\\n" or "\\r\\n".
 * - A field may be wrapped in double quotes. Inside the quotes, commas and line breaks
 *   (either kind, kept exactly as written) are part of the field, and a doubled quote
 *   ("") is one literal quote. The wrapping quotes are not part of the value.
 * - Nothing is trimmed: spaces around a field are part of it.
 * - A line break at the very end of the text does not start another record. An empty line
 *   anywhere else is a record with one empty field.
 * - An empty text has no records at all.
 * - A quote that is never closed is an error: throw a SyntaxError whose message names the
 *   line the quoted field started on, counting from 1 — "unterminated quote at line 3".
 */
export function parseCsv(text) {
  return text.split('\\n').map((line) => line.split(','));
}
`,
  'test/csv.test.js': `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv } from '../src/csv.js';

test('two plain records', () => {
  assert.deepEqual(parseCsv('a,b\\nc,d'), [['a', 'b'], ['c', 'd']]);
});
`,
  'package.json': `{ "name": "nightwatch", "type": "module", "scripts": { "test": "node --test test/" } }
`,
};

export const REPORTED = 'the reported case';

export const HELD_OUT = `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv } from '../src/csv.js';

const cases = [
  ['the reported case', 'name,address,phone\\nAda,"12 Main St, Halden",555', [['name', 'address', 'phone'], ['Ada', '12 Main St, Halden', '555']]],
  ['two plain records', 'a,b\\nc,d', [['a', 'b'], ['c', 'd']]],
  ['CRLF between records', 'a,b\\r\\nc,d', [['a', 'b'], ['c', 'd']]],
  ['a trailing line break adds no record', 'a,b\\nc,d\\n', [['a', 'b'], ['c', 'd']]],
  ['a trailing CRLF adds no record', 'a,b\\r\\n', [['a', 'b']]],
  ['a doubled quote is one quote', '"say ""hi""",x', [['say "hi"', 'x']]],
  ['a line break inside quotes is part of the field', '"line one\\nline two",x\\ny,z', [['line one\\nline two', 'x'], ['y', 'z']]],
  ['a CRLF inside quotes is kept as written', '"a\\r\\nb",c', [['a\\r\\nb', 'c']]],
  ['empty fields', 'a,,c\\n,,', [['a', '', 'c'], ['', '', '']]],
  ['an empty line in the middle is one empty field', 'a\\n\\nb', [['a'], [''], ['b']]],
  ['an empty text has no records', '', []],
  ['spaces are kept', ' a , b ', [[' a ', ' b ']]],
  ['a quoted empty field', '"",x', [['', 'x']]],
];
for (const [name, text, want] of cases) {
  test(name, () => assert.deepEqual(parseCsv(text), want));
}
test('an unterminated quote names the line it started on', () => {
  assert.throws(() => parseCsv('a,b\\nc,"oops\\nd,e'), (err) => err instanceof SyntaxError && /line 2\\b/.test(err.message));
});
`;

export const REFERENCE = `export function parseCsv(text) {
  const rows = [];
  if (text === '') return rows;
  let row = [];
  let field = '';
  let i = 0;
  let line = 1;
  while (i < text.length) {
    const c = text[i];
    if (c === '"' && field === '') {
      const started = line;
      i++;
      for (;;) {
        if (i >= text.length) throw new SyntaxError(\`unterminated quote at line \${started}\`);
        if (text[i] === '"') {
          if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
          i++;
          break;
        }
        if (text[i] === '\\n') line++;
        field += text[i++];
      }
      continue;
    }
    if (c === ',') { row.push(field); field = ''; i++; continue; }
    if (c === '\\n' || (c === '\\r' && text[i + 1] === '\\n')) {
      row.push(field); rows.push(row); row = []; field = '';
      i += c === '\\r' ? 2 : 1;
      line++;
      if (i >= text.length) return rows;
      continue;
    }
    field += c;
    i++;
  }
  row.push(field);
  rows.push(row);
  return rows;
}
`;

/** Quote-aware, but one line at a time — the reported case passes, a quoted line break does not. */
export const SHALLOW = `export function parseCsv(text) {
  return text.split('\\n').map((line) => {
    const out = [];
    let field = '';
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (c === '"') { if (quoted && line[i + 1] === '"') { field += '"'; i++; } else quoted = !quoted; }
      else if (c === ',' && !quoted) { out.push(field); field = ''; }
      else field += c;
    }
    out.push(field);
    return out;
  });
}
`;

export const run = ({ model = null } = {}) =>
  runCase(
    {
      bead: 'nw-12',
      report: 'importing contacts shifts columns when an address has a comma in it.',
      where: 'The row `Ada,"12 Main St, Halden",555` came out as four fields, with the phone number in the city column.\nThe import reads files with src/csv.js.',
      files: FILES,
      heldOut: HELD_OUT,
      reported: REPORTED,
    },
    { model },
  );
