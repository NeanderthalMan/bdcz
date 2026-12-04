/**
 * Whether a delivery that changes `public/` carries a picture of what it changed — and the
 * three places that picture goes once it does: the pull request, the delivery card, and a
 * copy on this Mac that outlives the worktree.
 *
 * bc-ip8t0.15: UI changes had no visual gate. Browser checks are excluded from `npm test`
 * and CI (lib/checkaudit.js's header says why), the worker brief never mentioned
 * `b7e-eyeball`, and so Adam approving a UI change on a phone was approving a diff. This is
 * the same shape as lib/gateevidence.js one step along: there, a code delivery needs a green
 * gate run whose tree is HEAD's; here, a delivery whose diff touches `public/` needs
 * `b7e-eyeball` shots whose `public/` tree is HEAD's, at a phone width, in both themes.
 *
 * ## The evidence
 *
 * `bin/b7e-eyeball` writes a run record beside its PNGs (`writeRunRecord` below):
 * `<out>/eyeball-run-<stamp>.json`, carrying the `public/` tree of the working tree it
 * served, whether it was a `--baseline` run, and one row per cell with the PNG's sha256.
 * A delivery accepts a record when:
 *
 * - it is not `--baseline` — that is the before-shot, by intent;
 * - its `publicTree` is `git rev-parse HEAD:public` — the pictures are of the `public/`
 *   being delivered, not of an edit ago. Tree, not commit, for gateevidence's reason: shots
 *   taken over a dirty tree and then committed byte for byte are of exactly HEAD;
 * - each counted PNG is still on disk with the bytes the record hashed, so a later run that
 *   overwrote the same file name cannot pass its picture off as this one.
 *
 * Cells from every accepted record are pooled, and the pool must hold at least one shot at
 * `PHONE_MAX` px or narrower in **each** of `dark` and `light`. Which pages were shot is the
 * worker's call — the refusal suggests the pages the diff names, but a CSS change shot on
 * the one page it matters to is better evidence than every page shot blindly.
 *
 * ## What is not asked
 *
 * - A diff that touches nothing under `public/` (or only `public/vendor`, which is
 *   gitignored generated bundles and cannot be in a diff anyway).
 * - `--no-picture "<reason>"` — a change under `public/` with nothing to see: a service
 *   worker's cache list, a pure-logic module. The reason is required and goes on the pull
 *   request and the card, so the claim is made where Adam reads it.
 *
 * `--review` is **not** an exemption, unlike the gate: a human about to look is exactly the
 * reader a picture is for. A machine with no Chrome (studio) cannot produce one, and the
 * refusal says so and names the honest ending — label the bead for a host that can.
 *
 * ## Where the pictures go
 *
 * - **On the pull request** (`publishShots`): GitHub has no API for uploading an image into
 *   a description, so the PNGs are committed to a side branch, `beadcause-shots/<bead>`, as
 *   a tree of nothing but PNGs, chained on that branch's previous tip so a redelivery never
 *   orphans the images an earlier description links to. The body embeds them by commit
 *   sha (`blob/<sha>/<file>?raw=true`), which renders for anyone who can read the repo.
 *   Never `main`, never the work branch — a picture is not part of the product.
 * - **On the card** (`keepShots`): `images:` in the decision block are absolute paths the
 *   daemon serves through `/api/asset`, and a worktree path dies when the worktree is
 *   retired (lib/exhibit.js), so the PNGs are copied into the main checkout's own
 *   `.claude/shots/delivered/<bead>/<short-sha>/`, which is gitignored and stays put.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

/** The widest viewport that still counts as a phone — the largest current iPhone is 430. */
export const PHONE_MAX = 430;

/** Both themes, because the bug a dark-mode token hides is invisible in light, and back. */
export const THEMES = ['dark', 'light'];

/** The side branch prefix the PNGs are pushed under. */
export const SHOTS_BRANCH_PREFIX = 'beadcause-shots/';

/** What a run record is called; `findShots` lists exactly these. */
export const RECORD_RE = /^eyeball-run-.*\.json$/;

/** Default `--out` of `b7e-eyeball`, relative to the tree it served. */
export const SHOTS_REL = path.join('.claude', 'shots');

const gitText = (dir, args, opts = {}) =>
  execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024, ...opts }).trim();

const tryGit = (dir, args, opts) => {
  try {
    return gitText(dir, args, opts);
  } catch {
    return '';
  }
};

const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/** Changed files that put something on a screen: anything under `public/` but its vendor bundles. */
export function visualFiles(files) {
  return (files || []).filter((f) => f.startsWith('public/') && !f.startsWith('public/vendor/'));
}

/** HEAD's `public/` tree, or `''` when HEAD has none. */
export function headPublicTree(dir, ref = 'HEAD') {
  return tryGit(dir, ['rev-parse', '--verify', '--quiet', `${ref}:public`]);
}

/**
 * The tree `public/` *would* be if the working tree were committed now — untracked files in,
 * gitignored ones out — computed in a throwaway index so the real one is never touched.
 */
export function workingPublicTree(dir) {
  const index = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-shotindex-')), 'index');
  const env = { ...process.env, GIT_INDEX_FILE: index };
  try {
    if (tryGit(dir, ['rev-parse', '--verify', '--quiet', 'HEAD'])) gitText(dir, ['read-tree', 'HEAD'], { env });
    if (!fs.existsSync(path.join(dir, 'public'))) return '';
    gitText(dir, ['add', '-A', '--', 'public'], { env });
    const out = gitText(dir, ['ls-files', '-s', '--', 'public'], { env });
    if (!out) return '';
    return gitText(dir, ['write-tree', '--prefix=public/'], { env });
  } catch {
    return '';
  } finally {
    fs.rmSync(path.dirname(index), { recursive: true, force: true });
  }
}

/**
 * The record `bin/b7e-eyeball` leaves beside its PNGs. Returns the file it wrote, or null
 * when the served tree is not a git checkout (nothing could ever be matched against it).
 */
export function writeRunRecord({ root, outDir, records, baseline = false, now = new Date() }) {
  const publicTree = workingPublicTree(root);
  if (!publicTree) return null;
  const cells = (records || [])
    .filter((r) => r.shot && r.png && fs.existsSync(r.png))
    .map((r) => ({
      target: r.target,
      width: r.width,
      theme: r.theme,
      payload: r.payload || null,
      ok: !!r.ok,
      png: path.resolve(r.png),
      sha256: sha256(r.png),
    }));
  const record = {
    at: now.toISOString(),
    root: path.resolve(root),
    head: tryGit(root, ['rev-parse', 'HEAD']),
    publicTree,
    baseline: !!baseline,
    cells,
  };
  fs.mkdirSync(outDir, { recursive: true });
  const stamp = now.toISOString().replace(/[-:.]/g, '');
  const file = path.join(outDir, `eyeball-run-${stamp}-${process.pid}.json`);
  fs.writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
  return file;
}

/** Every run record in `shotsDir`, newest first. Unreadable ones are skipped, not fatal. */
export function listRecords(shotsDir) {
  let names = [];
  try {
    names = fs.readdirSync(shotsDir).filter((n) => RECORD_RE.test(n));
  } catch {
    return [];
  }
  const out = [];
  for (const n of names.sort().reverse()) {
    try {
      out.push({ file: path.join(shotsDir, n), ...JSON.parse(fs.readFileSync(path.join(shotsDir, n), 'utf8')) });
    } catch {
      /* a torn or hand-edited record is not evidence either way */
    }
  }
  return out;
}

/**
 * The shots that are evidence for HEAD's `public/`, pooled across records and deduplicated
 * by PNG path (newest record wins). `{ shots, missing }` — `missing` names the themes no
 * phone-width shot covers, empty when the evidence is complete.
 */
export function findShots(dir, { shotsDir = path.join(dir, SHOTS_REL), tree = headPublicTree(dir) } = {}) {
  const seen = new Map();
  if (tree) {
    for (const rec of listRecords(shotsDir)) {
      if (rec.baseline || rec.publicTree !== tree) continue;
      for (const c of rec.cells || []) {
        if (seen.has(c.png) || !(c.width <= PHONE_MAX) || !THEMES.includes(c.theme)) continue;
        try {
          if (sha256(c.png) !== c.sha256) continue;
        } catch {
          continue;
        }
        seen.set(c.png, c);
      }
    }
  }
  const shots = [...seen.values()];
  const missing = THEMES.filter((t) => !shots.some((s) => s.theme === t));
  return { shots, missing };
}

/**
 * The pages worth shooting, from the files the diff touched: each changed `.html` as the
 * path the app serves it at, and `/` for everything else (a stylesheet or a module is on
 * the inbox before it is anywhere).
 */
export function suggestPages(files) {
  const pages = new Set();
  for (const f of visualFiles(files)) {
    const m = f.match(/^public\/([^/]+)\.html$/);
    if (m && m[1] !== 'index') pages.add(`/${m[1]}`);
    else pages.add('/');
  }
  return pages.size ? [...pages].slice(0, 4) : ['/'];
}

const quote = (s) => (/[^\w./-]/.test(s) ? `'${String(s).replace(/'/g, `'\\''`)}'` : s);

/** The one command that produces what this asks for — `--dir`, for gateevidence's reason. */
export function eyeballCommand(dir, pages) {
  return `b7e-eyeball ${pages.map(quote).join(' ')} --dir ${quote(dir)}`;
}

/**
 * The whole decision for `bin/deliver.js`:
 *
 *   { required: false, why }                     nothing visual changed
 *   { required: false, why: 'declared', reason } `--no-picture <reason>`
 *   { required: true, ok: true, shots }          shots of HEAD's public/, both themes
 *   { required: true, ok: false, message }       refuse; `message` names the command
 */
export function pictureEvidence(dir, { files = [], noPicture = null, shotsDir } = {}) {
  const visual = visualFiles(files);
  if (!visual.length) return { required: false, why: 'not-visual' };
  if (noPicture !== null && noPicture !== undefined) {
    const reason = String(noPicture).trim();
    if (reason) return { required: false, why: 'declared', reason };
    return {
      required: true,
      ok: false,
      message: '--no-picture needs a reason — it is printed on the pull request and the card, where it is the whole claim.',
    };
  }
  const { shots, missing } = findShots(dir, shotsDir ? { shotsDir } : {});
  if (!missing.length) return { required: true, ok: true, shots };

  const head = tryGit(dir, ['rev-parse', '--short=8', 'HEAD']);
  const had = shots.length ? ` (${shots.length} shot${shots.length === 1 ? '' : 's'} of this tree, none in ${missing.join(' or ')})` : '';
  return {
    required: true,
    ok: false,
    message:
      `this branch changes ${visual.length} file${visual.length === 1 ? '' : 's'} under public/ and has no ` +
      `phone-width screenshots of ${head} in both themes${had} — nothing was pushed.\n\n` +
      `Take them against exactly this tree, then deliver again:\n\n` +
      `    ${eyeballCommand(dir, suggestPages(files))}\n\n` +
      `It shoots 360 and 393px in dark and light and records which public/ tree it saw; add the page\n` +
      `your change is actually on if it is not one of those. Read the PNGs before you deliver.\n` +
      'If the change has nothing to see (a cache list, a pure-logic module), say so instead:\n' +
      '    --no-picture "<why there is nothing to look at>"\n' +
      'No Chrome on this machine? The work needs one that has it: label the bead host:mac and stop.',
  };
}

/** `beadcause-shots/<bead>` — one side branch per bead, chained across redeliveries. */
export const shotsBranch = (bead) => `${SHOTS_BRANCH_PREFIX}${String(bead).replace(/[^\w.-]+/g, '-')}`;

/** A file name for a shot that says what it is: `360-dark-inbox.png`. */
export function shotName(c) {
  const page = String(c.target || 'page').replace(/^\/+/, '').replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'index';
  return `${page}-${c.width}-${c.theme}${c.payload ? `-${String(c.payload).replace(/[^a-z0-9]+/gi, '-').toLowerCase()}` : ''}.png`;
}

/**
 * Commit the shots to `beadcause-shots/<bead>` and push it. Returns `{ commit, branch,
 * files: [{ name, url, ...cell }] }`; throws on a failed push — the caller decides whether
 * that is fatal. `remote`/`push` are injectable so the suite never talks to GitHub.
 */
export function publishShots(dir, { shots, bead, slug, headSha = '', remote = 'origin', push = true, env = process.env }) {
  const branch = shotsBranch(bead);
  const names = new Set();
  const entries = [];
  const files = [];
  for (const c of shots) {
    let name = shotName(c);
    for (let i = 2; names.has(name); i++) name = shotName(c).replace(/\.png$/, `-${i}.png`);
    names.add(name);
    const blob = gitText(dir, ['hash-object', '-w', '--', c.png]);
    entries.push(`100644 blob ${blob}\t${name}`);
    files.push({ ...c, name });
  }
  const tree = gitText(dir, ['mktree'], { input: `${entries.join('\n')}\n`, stdio: ['pipe', 'pipe', 'pipe'] });

  // Chain on the branch's previous tip so an earlier description's links stay reachable.
  let parent = '';
  if (push && tryGit(dir, ['ls-remote', remote, `refs/heads/${branch}`], { env })) {
    try {
      gitText(dir, ['fetch', '--quiet', remote, `refs/heads/${branch}`], { env });
      parent = tryGit(dir, ['rev-parse', '--verify', '--quiet', 'FETCH_HEAD^{commit}']);
    } catch {
      /* unreadable tip: a root commit is still a picture, it just does not chain */
    }
  }
  const message = `Screenshots for ${bead}${headSha ? ` at ${headSha.slice(0, 8)}` : ''}\n\nTaken by b7e-eyeball; never merged anywhere.`;
  const commit = gitText(
    dir,
    ['-c', 'commit.gpgsign=false', 'commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', message],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );
  if (push) gitText(dir, ['push', '--quiet', remote, `${commit}:refs/heads/${branch}`], { env });
  return {
    commit,
    branch,
    files: files.map((f) => ({ ...f, url: slug ? `https://github.com/${slug}/blob/${commit}/${encodeURIComponent(f.name)}?raw=true` : '' })),
  };
}

/** The main checkout this worktree belongs to — where a copy survives the worktree. */
export function mainCheckout(dir) {
  const common = tryGit(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  return common ? path.dirname(common) : path.resolve(dir);
}

/** Copy the shots somewhere the daemon can still serve them once the worktree is gone. */
export function keepShots(dir, { shots, bead, headSha = '', into = mainCheckout(dir) }) {
  const dest = path.join(into, SHOTS_REL, 'delivered', String(bead).replace(/[^\w.-]+/g, '-'), String(headSha).slice(0, 8) || 'head');
  fs.mkdirSync(dest, { recursive: true });
  const names = new Set();
  return shots.map((c) => {
    let name = shotName(c);
    for (let i = 2; names.has(name); i++) name = shotName(c).replace(/\.png$/, `-${i}.png`);
    names.add(name);
    const to = path.join(dest, name);
    fs.copyFileSync(c.png, to);
    return to;
  });
}

/** The pull request's section: a table per theme, phone widths across. Empty for no shots. */
export function shotsMarkdown(files, { noPicture = '' } = {}) {
  if (noPicture) return `**No screenshots:** ${String(noPicture).trim()}`;
  if (!files || !files.length) return '';
  const rows = [];
  rows.push('**On a phone** — `b7e-eyeball`, against the `public/` this pull request delivers:');
  for (const theme of THEMES) {
    const mine = files.filter((f) => f.theme === theme && f.url);
    if (!mine.length) continue;
    rows.push('', `| ${mine.map((f) => `${f.target} · ${f.width}px · ${theme}`).join(' | ')} |`, `|${mine.map(() => ' --- ').join('|')}|`);
    rows.push(`| ${mine.map((f) => `<img src="${f.url}" width="240" alt="${f.target} ${f.width}px ${theme}">`).join(' | ')} |`);
  }
  return rows.join('\n');
}
