#!/usr/bin/env node
//
// lib/shotevidence.js — does a delivery that changes public/ carry phone-width screenshots
// of exactly the public/ it delivers, in both themes; and where do they go (bc-ip8t0.15).
//
//   npm test
//   node test/shotevidence.mjs
//
// Real git repos and real run records: the question is whether a recorded public/ tree is
// HEAD's, which only git can answer honestly. No Chrome — the PNGs are a few bytes each.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { removeTreeSync } from './helpers/tmp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const se = await import(path.join(ROOT, 'lib', 'shotevidence.js'));
const delivery = await import(path.join(ROOT, 'lib', 'delivery.js'));
const prtext = await import(path.join(ROOT, 'lib', 'prtext.js'));
const decision = await import(path.join(ROOT, 'lib', 'decision.js'));

let failures = 0;
const check = (name, fn) => {
  try {
    fn();
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}`);
    console.log(`      ${err.message}`);
  }
};

const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'beadcause-shotevidence-test-'));
const git = (cwd, ...args) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
  }).trim();
const write = (dir, rel, body) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), body);
};

function makeRepo(name) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  write(dir, '.gitignore', '.claude/\npublic/vendor\n');
  write(dir, 'public/index.html', '<!doctype html><p>hi</p>\n');
  write(dir, 'public/style.css', 'p { color: red; }\n');
  write(dir, 'lib/a.js', 'export const a = 1;\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'base');
  git(dir, 'checkout', '-q', '-b', 'work');
  return dir;
}

/** A pretend eyeball run over the working tree: PNGs on disk and the record beside them. */
function shoot(dir, { themes = ['dark', 'light'], widths = [360, 393], baseline = false, tag = 'a' } = {}) {
  const out = path.join(dir, se.SHOTS_REL);
  const records = [];
  for (const theme of themes)
    for (const width of widths) {
      const png = path.join(out, `eyeball-index-${width}-${theme}.png`);
      write(dir, path.relative(dir, png), `png ${tag} ${width} ${theme}`);
      records.push({ target: '/', width, theme, payload: null, png, shot: true, ok: true });
    }
  return se.writeRunRecord({ root: dir, outDir: out, records, baseline, now: new Date(Date.now() + Math.random() * 1000) });
}

console.log('which files are visual');
check('public/ counts, public/vendor and everything else does not', () => {
  assert.deepEqual(se.visualFiles(['public/app.js', 'public/vendor/x.js', 'lib/a.js', 'docs/x.md']), ['public/app.js']);
});
check('the pages suggested are the changed html pages, and / for the rest', () => {
  assert.deepEqual(se.suggestPages(['public/style.css', 'public/glossary.html', 'public/index.html']), ['/', '/glossary']);
});

console.log('the evidence');
check('a diff with nothing under public/ is not asked', () => {
  const dir = makeRepo('novisual');
  assert.equal(se.pictureEvidence(dir, { files: ['lib/a.js'] }).required, false);
});
check('a change to public/ with no shots is refused, and the message names b7e-eyeball --dir', () => {
  const dir = makeRepo('noshots');
  write(dir, 'public/style.css', 'p { color: blue; }\n');
  git(dir, 'commit', '-qam', 'blue');
  const ev = se.pictureEvidence(dir, { files: ['public/style.css'] });
  assert.equal(ev.required, true);
  assert.equal(ev.ok, false);
  assert.match(ev.message, /b7e-eyeball \/ --dir /);
  assert.match(ev.message, /--no-picture/);
});
check('shots taken over a dirty tree, then committed byte for byte, are evidence for HEAD', () => {
  const dir = makeRepo('dirtythencommit');
  write(dir, 'public/style.css', 'p { color: blue; }\n');
  write(dir, 'public/new.js', 'export {};\n'); // untracked at shot time
  assert.ok(shoot(dir));
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'blue');
  const ev = se.pictureEvidence(dir, { files: ['public/style.css', 'public/new.js'] });
  assert.equal(ev.ok, true, ev.message);
  assert.equal(ev.shots.length, 4);
});
check('shots of an earlier public/ are not evidence for a later one', () => {
  const dir = makeRepo('stale');
  write(dir, 'public/style.css', 'p { color: blue; }\n');
  git(dir, 'commit', '-qam', 'blue');
  shoot(dir);
  write(dir, 'public/style.css', 'p { color: green; }\n');
  git(dir, 'commit', '-qam', 'green');
  assert.equal(se.pictureEvidence(dir, { files: ['public/style.css'] }).ok, false);
});
check('a change outside public/ after the shots does not make them stale', () => {
  const dir = makeRepo('elsewhere');
  write(dir, 'public/style.css', 'p { color: blue; }\n');
  git(dir, 'commit', '-qam', 'blue');
  shoot(dir);
  write(dir, 'lib/a.js', 'export const a = 2;\n');
  git(dir, 'commit', '-qam', 'lib');
  assert.equal(se.pictureEvidence(dir, { files: ['public/style.css', 'lib/a.js'] }).ok, true);
});
check('one theme only is refused, and says which theme is missing', () => {
  const dir = makeRepo('onetheme');
  write(dir, 'public/style.css', 'p { color: blue; }\n');
  git(dir, 'commit', '-qam', 'blue');
  shoot(dir, { themes: ['dark'] });
  const ev = se.pictureEvidence(dir, { files: ['public/style.css'] });
  assert.equal(ev.ok, false);
  assert.match(ev.message, /none in light/);
});
check('desktop-width shots alone are not phone evidence', () => {
  const dir = makeRepo('desktop');
  write(dir, 'public/style.css', 'p { color: blue; }\n');
  git(dir, 'commit', '-qam', 'blue');
  shoot(dir, { widths: [1280] });
  assert.equal(se.pictureEvidence(dir, { files: ['public/style.css'] }).ok, false);
});
check('a --baseline run is the before-shot, never the evidence', () => {
  const dir = makeRepo('baseline');
  write(dir, 'public/style.css', 'p { color: blue; }\n');
  git(dir, 'commit', '-qam', 'blue');
  shoot(dir, { baseline: true });
  assert.equal(se.pictureEvidence(dir, { files: ['public/style.css'] }).ok, false);
});
check('a PNG overwritten after its record was written is not counted', () => {
  const dir = makeRepo('overwritten');
  write(dir, 'public/style.css', 'p { color: blue; }\n');
  git(dir, 'commit', '-qam', 'blue');
  shoot(dir);
  write(dir, path.join(se.SHOTS_REL, 'eyeball-index-360-light.png'), 'something else');
  write(dir, path.join(se.SHOTS_REL, 'eyeball-index-393-light.png'), 'something else');
  const ev = se.pictureEvidence(dir, { files: ['public/style.css'] });
  assert.equal(ev.ok, false);
});
check('--no-picture with a reason lets it through; without one it is refused', () => {
  const dir = makeRepo('declared');
  const yes = se.pictureEvidence(dir, { files: ['public/sw.js'], noPicture: 'cache list only' });
  assert.deepEqual([yes.required, yes.why, yes.reason], [false, 'declared', 'cache list only']);
  const no = se.pictureEvidence(dir, { files: ['public/sw.js'], noPicture: '  ' });
  assert.deepEqual([no.required, no.ok], [true, false]);
});

console.log('where the pictures go');
check('publishShots commits a PNG-only tree, chained on nothing when there is no remote, without touching HEAD', () => {
  const dir = makeRepo('publish');
  write(dir, 'public/style.css', 'p { color: blue; }\n');
  git(dir, 'commit', '-qam', 'blue');
  shoot(dir);
  const head = git(dir, 'rev-parse', 'HEAD');
  const { shots } = se.findShots(dir);
  const got = se.publishShots(dir, { shots, bead: 'bc-x.1', slug: 'o/r', headSha: head, push: false });
  assert.equal(git(dir, 'rev-parse', 'HEAD'), head);
  assert.equal(got.branch, 'beadcause-shots/bc-x.1');
  const names = git(dir, 'ls-tree', '--name-only', got.commit).split('\n').sort();
  assert.deepEqual(names, ['index-360-dark.png', 'index-360-light.png', 'index-393-dark.png', 'index-393-light.png']);
  assert.match(got.files[0].url, new RegExp(`^https://github.com/o/r/blob/${got.commit}/index-\\d+-\\w+\\.png\\?raw=true$`));
});
check('publishShots pushes to the side branch of a real remote, and a redelivery chains on it', () => {
  const dir = makeRepo('publishremote');
  const bare = path.join(tmp, 'remote.git');
  git(tmp, 'init', '-q', '--bare', bare);
  git(dir, 'remote', 'add', 'origin', bare);
  write(dir, 'public/style.css', 'p { color: blue; }\n');
  git(dir, 'commit', '-qam', 'blue');
  shoot(dir);
  const first = se.publishShots(dir, { shots: se.findShots(dir).shots, bead: 'bc-y', slug: 'o/r' });
  assert.equal(git(bare, 'rev-parse', 'refs/heads/beadcause-shots/bc-y'), first.commit);
  const second = se.publishShots(dir, { shots: se.findShots(dir).shots, bead: 'bc-y', slug: 'o/r' });
  assert.equal(git(bare, 'rev-parse', 'refs/heads/beadcause-shots/bc-y^'), first.commit);
  assert.notEqual(second.commit, first.commit);
  assert.equal(git(bare, 'for-each-ref', '--format=%(refname)', 'refs/heads/main'), '');
});
check('keepShots copies into the main checkout, not the worktree', () => {
  const dir = makeRepo('keep');
  const wt = path.join(tmp, 'keep-wt');
  git(dir, 'worktree', 'add', '-q', '-b', 'wtb', wt);
  write(wt, 'public/style.css', 'p { color: blue; }\n');
  git(wt, 'commit', '-qam', 'blue');
  shoot(wt);
  const kept = se.keepShots(wt, { shots: se.findShots(wt).shots, bead: 'bc-z', headSha: 'abcdef0123' });
  assert.equal(kept.length, 4);
  for (const k of kept) {
    assert.ok(k.startsWith(path.join(dir, '.claude', 'shots', 'delivered', 'bc-z', 'abcdef01')), k);
    assert.ok(fs.existsSync(k));
  }
});
check('the pull request section has one table per theme, or the no-picture reason', () => {
  const files = [
    { target: '/', width: 360, theme: 'dark', url: 'https://x/a.png' },
    { target: '/', width: 360, theme: 'light', url: 'https://x/b.png' },
  ];
  const md = se.shotsMarkdown(files);
  assert.match(md, /On a phone/);
  assert.match(md, /<img src="https:\/\/x\/a\.png"/);
  assert.match(md, /\/ · 360px · light/);
  assert.equal(se.shotsMarkdown([], { noPicture: 'cache list' }), '**No screenshots:** cache list');
  assert.equal(se.shotsMarkdown([]), '');
  const body = prtext.prBody({ beadId: 'bc-1', summary: 'did it', shots: md });
  assert.match(body, /On a phone/);
});

console.log('the card');
const d = {
  workspace: 'beadcause',
  bead: 'bc-1',
  repo: 'o/r',
  number: 7,
  url: 'https://github.com/o/r/pull/7',
  branch: 'b',
  base: 'main',
  method: 'merge',
  summary: 's',
  images: ['/home/me/repo/.claude/shots/delivered/bc-1/abc/index-360-dark.png'],
};
check('the delivery card carries the shots as images: in its decision block', () => {
  const body = delivery.deliveryBody(d);
  const q = decision.parseDecision(body).decision;
  assert.deepEqual(q.images, d.images);
});
check('the beadpr block carries them through, so the queue can raise the same card', () => {
  const back = delivery.parseDelivery(delivery.deliveryBlock(d));
  assert.deepEqual(back.images, d.images);
  const again = decision.parseDecision(delivery.deliveryBody(back)).decision;
  assert.deepEqual(again.images, d.images);
});
check('a declared no-picture reason survives the block and is said on the card', () => {
  const back = delivery.parseDelivery(delivery.deliveryBlock({ ...d, images: [], noPicture: 'cache list only' }));
  assert.equal(back.noPicture, 'cache list only');
  assert.match(delivery.deliveryBody(back), /\*\*No screenshots:\*\* cache list only/);
});
check('a card with no shots has no images: line', () => {
  assert.doesNotMatch(delivery.deliveryBody({ ...d, images: [] }), /^images:/m);
});

removeTreeSync(tmp);
if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log('\nall passed');
