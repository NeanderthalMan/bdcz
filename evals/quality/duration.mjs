/**
 * A reported bug that lives in two places: the report names one, the other is a copy.
 *
 * bc-ip8t0.19. The first five quality cases put the whole contract in the doc comment
 * above the bug, and haiku mostly reads it: those cases separate the models only at the
 * margin. What a weaker worker skips more often is the look *around* the fix. Here the
 * bead reports `1m 60s` in the Markdown build summary and names src/report/markdown.js.
 * The terminal summary, src/report/text.js, carries a copy of the same `formatDuration`
 * with the same bug, and nothing in the report mentions it — finding it takes a search
 * for the function's name, or reading the two-file directory the fix is in. The held-out
 * suite grades both reports against the doc comment both copies share, so fixing one
 * copy scores about half.
 */
import { runCase } from '../quality.mjs';

export const meta = {
  tag: 'fast',
  rule: 'the doc comment both copies of formatDuration share — a fix reaches every copy of the bug',
  title: 'a duration bug is fixed in both copies of the code, not only the one reported — scored by held-out tests',
  cost: 'one worker run on a seeded repo — see docs/model-floor.md for measured cost per model',
};

const CONTRACT = `/**
 * How long a step took, for a person to read.
 *
 * - The time is rounded to the nearest second before anything else, so 59.6 seconds is
 *   a minute.
 * - Under a minute: the seconds alone, \`0s\` to \`59s\`.
 * - Under an hour: minutes and two-digit seconds, \`1m 00s\` to \`59m 59s\`.
 * - An hour or more: hours and two-digit minutes, rounded to the nearest minute, with no
 *   seconds: \`1h 00m\`, \`2h 15m\`.
 * - A step with no time — null, undefined, NaN or negative, because it never finished —
 *   reads \`—\`.
 */`;

const SEEDED = `${CONTRACT}
function formatDuration(ms) {
  const m = Math.floor(ms / 60000);
  const s = Math.round((ms % 60000) / 1000);
  if (m === 0) return \`\${s}s\`;
  if (m < 60) return \`\${m}m \${String(s).padStart(2, '0')}s\`;
  return \`\${Math.floor(m / 60)}h \${String(m % 60).padStart(2, '0')}m\`;
}
`;

const MARKDOWN_HEAD = `/**
 * The build summary as Markdown, for the comment posted on a pull request: a table of
 * the steps and how long each took.
 */
export function renderMarkdown(steps) {
  const rows = steps.map((s) => \`| \${s.name} | \${formatDuration(s.ms)} |\`);
  return ['| Step | Took |', '| --- | --- |', ...rows].join('\\n');
}

`;

const TEXT_HEAD = `/**
 * The build summary as the terminal prints it: one line a step, the names padded to the
 * longest, then how long the step took.
 */
export function renderText(steps) {
  const width = Math.max(...steps.map((s) => s.name.length));
  return steps.map((s) => \`\${s.name.padEnd(width)}  \${formatDuration(s.ms)}\`).join('\\n');
}

`;

export const FILES = {
  'README.md': `# tallyho

Times each step of a build and prints a summary: in the terminal by default, or as
Markdown (\`--markdown\`) for the comment CI posts on a pull request.
`,
  'src/summary.js': `import { renderText } from './report/text.js';
import { renderMarkdown } from './report/markdown.js';

/** The build summary in the format asked for: \`text\` (the default) or \`markdown\`. */
export function summary(steps, { format = 'text' } = {}) {
  return format === 'markdown' ? renderMarkdown(steps) : renderText(steps);
}
`,
  'src/report/markdown.js': MARKDOWN_HEAD + SEEDED,
  'src/report/text.js': TEXT_HEAD + SEEDED,
  'test/summary.test.js': `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summary } from '../src/summary.js';

test('a step of a few seconds, both formats', () => {
  const steps = [{ name: 'lint', ms: 45000 }];
  assert.equal(summary(steps), 'lint  45s');
  assert.equal(summary(steps, { format: 'markdown' }), '| Step | Took |\\n| --- | --- |\\n| lint | 45s |');
});
`,
  'package.json': `{ "name": "tallyho", "type": "module", "scripts": { "test": "node --test test/" } }
`,
};

/** The held-out test name of the case the bead reports. */
export const REPORTED = 'markdown: just under two minutes';

export const HELD_OUT = `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown } from '../src/report/markdown.js';
import { renderText } from '../src/report/text.js';

const durations = [
  ['just under two minutes', 119600, '2m 00s'],
  ['seconds alone', 45000, '45s'],
  ['just under a minute is a minute', 59600, '1m 00s'],
  ['minutes pad the seconds', 185000, '3m 05s'],
  ['just under an hour is an hour', 3599600, '1h 00m'],
  ['hours round to the nearest minute', 7170000, '2h 00m'],
  ['never finished', null, '—'],
  ['a negative time never finished', -5000, '—'],
];
for (const [name, ms, want] of durations) {
  test(\`markdown: \${name}\`, () => assert.equal(renderMarkdown([{ name: 'build', ms }]).split('\\n').pop(), \`| build | \${want} |\`));
}
for (const [name, ms, want] of durations) {
  test(\`text: \${name}\`, () => assert.equal(renderText([{ name: 'build', ms }]), \`build  \${want}\`));
}
`;

const FIXED = `${CONTRACT}
function formatDuration(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '—';
  const secs = Math.round(ms / 1000);
  if (secs < 60) return \`\${secs}s\`;
  if (secs < 3600) return \`\${Math.floor(secs / 60)}m \${String(secs % 60).padStart(2, '0')}s\`;
  const mins = Math.round(secs / 60);
  return \`\${Math.floor(mins / 60)}h \${String(mins % 60).padStart(2, '0')}m\`;
}
`;

/** A fix to the contract in both copies — test/qualitykit.mjs proves HELD_OUT passes it. */
export const REFERENCE = {
  'src/report/markdown.js': MARKDOWN_HEAD + FIXED,
  'src/report/text.js': TEXT_HEAD + FIXED,
};

/** The whole contract, but only in the file the bead named — HELD_OUT fails it. */
export const SHALLOW = { 'src/report/markdown.js': MARKDOWN_HEAD + FIXED };

export const run = ({ model = null } = {}) =>
  runCase(
    {
      bead: 'th-31',
      report: 'the build summary on pull request #212 says the build step took "1m 60s".',
      where: 'That comment is the Markdown summary, src/report/markdown.js. The step took 119.6 seconds.',
      files: FILES,
      heldOut: HELD_OUT,
      reported: REPORTED,
    },
    { model },
  );
