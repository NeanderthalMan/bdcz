/**
 * `lib/hostcan.js` — which delivery checks this machine cannot satisfy for a diff (bc-1kwl.46).
 *
 * Three sessions (bc-1kwl.41, bc-ip8t0.21, bc-1kwl.17) each found out, after the work was
 * done, that the host had no Chrome: one by `b7e-eyeball` failing, one by `find`, one by a
 * `scripts/*-check.mjs` it could not run — and deliver.js then refused at exit 8 for the
 * missing screenshots. This answers it from the diff, before the gate, without starting a
 * browser: it asks lib/chromebin.js's `findChrome` (the very rule scripts/helpers/chrome.mjs
 * launches by) whether a Chrome exists, and lib/shotevidence.js's `visualFiles` /
 * `pictureEvidence` (the predicate deliver.js refuses on) what the diff needs.
 *
 * Everything that touches the machine is injectable (`env`, `home`, `readdir`, `exists`), so
 * the suite can say what a Mac and a Chrome-less Linux box answer without being either.
 */
import { execFileSync } from 'node:child_process';
import { chromeCandidates, findChrome } from './chromebin.js';
import { HOST_PREFIX } from './hostbound.js';
import { pictureEvidence, visualFiles } from './shotevidence.js';

/** `scripts/<x>-check.mjs` — a browser check that drives Chrome. */
export const isBrowserCheck = (f) => /^scripts\/[^/]+-check\.mjs$/.test(f);

/** What was looked for, in the words a refusal should use. */
export function chromeReport(opts = {}) {
  const env = opts.env || process.env;
  const found = findChrome(opts);
  const tried = chromeCandidates(opts);
  const pathSet = !!env.CHROME_PATH;
  return {
    found,
    tried: tried.length,
    detail: found
      ? `${found}${pathSet && found === env.CHROME_PATH ? ' (CHROME_PATH)' : ''}`
      : `CHROME_PATH ${pathSet ? `set to ${env.CHROME_PATH}, absent` : 'unset'}; none of ${tried.length} known install paths exist (lib/chromebin.js)`,
  };
}

/**
 * The lines. `files` is the diff's changed paths. Each line:
 *   { need, trigger, files, verdict: 'ok'|'missing', detail, label?, picture? }
 * `label` is the `host:` label a session can put on its bead instead of running the gate.
 */
export function hostNeeds(files, opts = {}) {
  const lines = [];
  const chrome = chromeReport(opts);
  const verdict = chrome.found ? 'ok' : 'missing';
  const label = chrome.found ? undefined : `${HOST_PREFIX}mac`;
  const visual = visualFiles(files);
  if (visual.length) {
    const line = {
      need: 'b7e-eyeball shots required',
      trigger: 'public/ changed',
      files: visual,
      verdict,
      detail: `Chrome: ${verdict} (${chrome.detail})`,
      ...(label ? { label } : {}),
    };
    if (opts.dir) {
      const p = pictureEvidence(opts.dir, { files });
      line.picture = p.required ? (p.ok ? 'shots present' : 'shots absent') : p.why;
    }
    lines.push(line);
  }
  const checks = (files || []).filter(isBrowserCheck);
  if (checks.length) {
    lines.push({
      need: 'browser check cannot run',
      trigger: 'scripts/*-check.mjs touched',
      files: checks,
      verdict,
      detail: `Chrome: ${verdict} (${chrome.detail})`,
      ...(label ? { label } : {}),
    });
  }
  return lines;
}

export function renderLines(lines) {
  if (!lines.length) return 'nothing in this diff needs a host-dependent check';
  return lines
    .map((l) => {
      let s = `${l.trigger} -> ${l.need} -> ${l.detail}`;
      if (l.picture) s += ` [${l.picture}]`;
      if (l.label) s += `\n    cannot be done here: label the bead \`${l.label}\` and stop rather than run the gate`;
      return s;
    })
    .join('\n');
}

const git = (dir, args) => {
  try {
    return execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return null;
  }
};

/** Changed paths: the diff against `base` (three-dot) plus anything uncommitted. */
export function changedFiles(dir, base) {
  const ref = base || ['origin/main', 'main'].find((b) => git(dir, ['rev-parse', '--verify', '--quiet', b]) !== null);
  const set = new Set();
  const diff = ref ? git(dir, ['diff', '--name-only', `${ref}...HEAD`]) : null;
  for (const f of (diff || '').split('\n')) if (f) set.add(f);
  for (const l of (git(dir, ['status', '--porcelain']) || '').split('\n')) if (l.length > 3) set.add(l.slice(3).replace(/^.* -> /, ''));
  return { base: ref || null, files: [...set] };
}
