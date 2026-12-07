#!/usr/bin/env node
/**
 * The install step that puts every package.json "bin" command on PATH (bc-rqxn7).
 *
 *     npm test
 *     node test/binshims.mjs
 *
 * Pins, all against a temporary HOME and bin folder: a shim per entry, executable, that
 * really runs the command from another directory; a re-run changes nothing; a file of the
 * user's own is never overwritten; a shim from another checkout is re-pointed; a command
 * dropped from package.json loses its shim; the PATH block goes in only when the folder is
 * not already on PATH and only once; and uninstall takes back exactly what install wrote.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  binEntries,
  binDir,
  shimText,
  shimOwner,
  installShims,
  uninstallShims,
  readLedger,
  pathBlock,
  onPath,
  BEGIN_MARK,
  LEDGER_NAME,
} from '../lib/binshims.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-binshims-')));
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));

let failures = 0;
const check = (name, fn) => {
  try {
    fn();
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}\n      ${String(err?.message || err).split('\n').join('\n      ')}`);
  }
};

/** A fresh sandbox: HOME, a config dir, and an env whose PATH lacks the bin folder. */
function sandbox(name, { rc = ['.zshrc'], onPathAlready = false } = {}) {
  const home = path.join(tmp, name);
  fs.mkdirSync(home, { recursive: true });
  for (const f of rc) fs.writeFileSync(path.join(home, f), '# mine\nexport FOO=1\n');
  const configDir = path.join(home, '.config', 'beadcause');
  const dir = path.join(home, '.local', 'bin');
  const env = { PATH: onPathAlready ? `${dir}:/usr/bin:/bin` : '/usr/bin:/bin', SHELL: '/bin/zsh' };
  return { home, configDir, dir, env };
}

const entries = binEntries(ROOT);

console.log('\nwhere and what');

check('the folder is ~/.local/bin, the same on macOS and Linux; BEADCAUSE_BIN_DIR overrides it', () => {
  assert.equal(binDir({ env: {}, home: '/h' }), path.join('/h', '.local', 'bin'));
  assert.equal(binDir({ env: { BEADCAUSE_BIN_DIR: '/x/y' }, home: '/h' }), '/x/y');
});

check('a .js entry runs through node, anything else is exec\'d, and a quote in the path survives', () => {
  assert.match(shimText('/r', '/r/bin/merge.js'), /^exec node '\/r\/bin\/merge\.js' "\$@"$/m);
  assert.match(shimText('/r', '/r/bin/b7e-gate'), /^exec '\/r\/bin\/b7e-gate' "\$@"$/m);
  assert.match(shimText("/o'k", "/o'k/bin/x"), /^exec '\/o'\\''k\/bin\/x' "\$@"$/m);
});

console.log('\ninstall');

const a = sandbox('a');
const first = installShims({ root: ROOT, configDir: a.configDir, env: a.env, home: a.home });

check(`writes one executable shim per package.json entry (${entries.length})`, () => {
  assert.equal(first.rows.filter((r) => r.action === 'write').length, entries.length);
  for (const e of entries) {
    const dest = path.join(a.dir, e.name);
    assert.ok(fs.statSync(dest).mode & 0o111, `${e.name} not executable`);
    assert.equal(shimOwner(dest), ROOT);
  }
  assert.equal(readLedger(a.configDir).shims.length, entries.length);
});

check('beadcause-merge runs through its shim from an unrelated directory', () => {
  const r = spawnSync(path.join(a.dir, 'beadcause-merge'), ['--help'], {
    cwd: tmp,
    encoding: 'utf8',
    env: { ...process.env, PATH: `${a.dir}:${process.env.PATH}` },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /usage: beadcause-merge/);
});

check('a bash entry that finds the checkout from its own path still does through the shim', () => {
  const r = spawnSync('b7e-gate', ['--help'], {
    cwd: tmp,
    encoding: 'utf8',
    env: { ...process.env, PATH: `${a.dir}:${process.env.PATH}` },
  });
  assert.equal(r.status, 0, r.stderr);
});

check('adds the PATH block to the rc file, after what was there', () => {
  const text = fs.readFileSync(path.join(a.home, '.zshrc'), 'utf8');
  assert.ok(text.startsWith('# mine\nexport FOO=1\n'));
  assert.ok(text.includes(pathBlock(a.dir, a.home)));
  assert.match(text, /\$HOME\/\.local\/bin/);
});

check('the PATH block, sourced, puts the folder on PATH exactly once', () => {
  const block = pathBlock(a.dir, a.home);
  const r = spawnSync('sh', ['-c', `${block}\n${block}\necho "$PATH"`], {
    encoding: 'utf8',
    env: { HOME: a.home, PATH: '/usr/bin:/bin' },
  });
  assert.ok(onPath(a.dir, r.stdout.trim()));
  assert.equal(r.stdout.trim().split(':').filter((p) => p === a.dir).length, 1);
});

check('a re-run changes nothing', () => {
  const before = fs.readFileSync(path.join(a.home, '.zshrc'), 'utf8');
  const again = installShims({ root: ROOT, configDir: a.configDir, env: a.env, home: a.home });
  assert.deepEqual([...new Set(again.rows.map((r) => r.action))], ['ok']);
  assert.deepEqual(again.rc.map((r) => r.action), ['ok']);
  assert.equal(fs.readFileSync(path.join(a.home, '.zshrc'), 'utf8'), before);
});

check('--dry-run writes nothing', () => {
  const d = sandbox('dry');
  const res = installShims({ root: ROOT, configDir: d.configDir, env: d.env, home: d.home, dryRun: true });
  assert.ok(res.rows.every((r) => r.action === 'write'));
  assert.equal(fs.existsSync(d.dir), false);
  assert.equal(fs.existsSync(path.join(d.configDir, LEDGER_NAME)), false);
  assert.ok(!fs.readFileSync(path.join(d.home, '.zshrc'), 'utf8').includes(BEGIN_MARK));
});

console.log('\nother people\'s files, other checkouts, dropped commands');

const b = sandbox('b', { onPathAlready: true });
fs.mkdirSync(b.dir, { recursive: true });
fs.writeFileSync(path.join(b.dir, 'beadcause-merge'), '#!/bin/sh\necho mine\n', { mode: 0o755 });
fs.writeFileSync(path.join(b.dir, 'b7e-gate'), shimText('/elsewhere/beadcause', '/elsewhere/beadcause/bin/b7e-gate'), { mode: 0o755 });
const bRes = installShims({ root: ROOT, configDir: b.configDir, env: b.env, home: b.home });

check('a file of the user\'s own with a command\'s name is left alone and reported', () => {
  const row = bRes.rows.find((r) => r.name === 'beadcause-merge');
  assert.equal(row.action, 'skip');
  assert.equal(fs.readFileSync(path.join(b.dir, 'beadcause-merge'), 'utf8'), '#!/bin/sh\necho mine\n');
});

check('a shim from another beadcause checkout is re-pointed at this one', () => {
  const row = bRes.rows.find((r) => r.name === 'b7e-gate');
  assert.equal(row.action, 'repoint');
  assert.equal(row.from, '/elsewhere/beadcause');
  assert.equal(shimOwner(path.join(b.dir, 'b7e-gate')), ROOT);
});

check('with the folder already on PATH, no rc file is touched', () => {
  assert.deepEqual(bRes.rc, []);
  assert.equal(fs.readFileSync(path.join(b.home, '.zshrc'), 'utf8'), '# mine\nexport FOO=1\n');
});

check('a command package.json no longer has loses its shim on the next run', () => {
  const stale = path.join(b.dir, 'beadcause-retired');
  fs.writeFileSync(stale, shimText(ROOT, path.join(ROOT, 'bin', 'retired.js')), { mode: 0o755 });
  const ledgerPath = path.join(b.configDir, LEDGER_NAME);
  const ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
  ledger.shims.push({ dest: stale });
  fs.writeFileSync(ledgerPath, JSON.stringify(ledger));
  const res = installShims({ root: ROOT, configDir: b.configDir, env: b.env, home: b.home });
  assert.equal(res.rows.find((r) => r.dest === stale)?.action, 'remove');
  assert.equal(fs.existsSync(stale), false);
  assert.ok(!readLedger(b.configDir).shims.some((s) => s.dest === stale));
});

check('the PATH the installer started with decides, not the one it has since added ~/.local/bin to (bc-36muh)', () => {
  const s = sandbox('userpath', { onPathAlready: true });
  const res = installShims({
    root: ROOT,
    configDir: s.configDir,
    env: { ...s.env, BEADCAUSE_USER_PATH: '/usr/bin:/bin' },
    home: s.home,
  });
  assert.deepEqual(res.rc.map((r) => r.action), ['add']);
  assert.ok(fs.readFileSync(path.join(s.home, '.zshrc'), 'utf8').includes(BEGIN_MARK));
});

check('install.sh records the PATH it started with before any line of it changes PATH', () => {
  const install = fs.readFileSync(path.join(ROOT, 'scripts', 'install.sh'), 'utf8');
  const lines = install.split('\n');
  const capture = lines.findIndex((l) => /^BEADCAUSE_USER_PATH="\$\{BEADCAUSE_USER_PATH:-\$PATH\}"$/.test(l));
  assert.ok(capture > 0, 'no BEADCAUSE_USER_PATH capture in install.sh');
  assert.match(install, /^export BEADCAUSE_USER_PATH$/m);
  const firstChange = lines.findIndex((l) => /\bPATH="/.test(l) && !/BEADCAUSE_USER_PATH/.test(l));
  assert.ok(firstChange === -1 || capture < firstChange, `PATH changed at line ${firstChange + 1}, before the capture`);
});

check('with no rc file at all, the login shell\'s is created', () => {
  const c = sandbox('c', { rc: [] });
  const res = installShims({ root: ROOT, configDir: c.configDir, env: { ...c.env, SHELL: '/bin/bash' }, home: c.home });
  assert.deepEqual(res.rc.map((r) => path.basename(r.file)), ['.bashrc']);
  assert.ok(fs.readFileSync(path.join(c.home, '.bashrc'), 'utf8').includes(BEGIN_MARK));
});

console.log('\nuninstall');

check('removes every shim and the PATH block install wrote, and the ledger', () => {
  const res = uninstallShims({ configDir: a.configDir });
  assert.equal(res.rows.filter((r) => r.action === 'removed').length, entries.length);
  assert.equal(fs.readdirSync(a.dir).length, 0);
  assert.equal(fs.readFileSync(path.join(a.home, '.zshrc'), 'utf8'), '# mine\nexport FOO=1\n');
  assert.equal(fs.existsSync(path.join(a.configDir, LEDGER_NAME)), false);
});

check('keeps a file someone has since replaced, and the user\'s own file it never wrote', () => {
  const mine = path.join(b.dir, 'b7e-gate');
  fs.writeFileSync(mine, '#!/bin/sh\necho replaced\n');
  const res = uninstallShims({ configDir: b.configDir });
  assert.equal(res.rows.find((r) => r.dest === mine)?.action, 'kept');
  assert.equal(fs.readFileSync(mine, 'utf8'), '#!/bin/sh\necho replaced\n');
  assert.equal(fs.readFileSync(path.join(b.dir, 'beadcause-merge'), 'utf8'), '#!/bin/sh\necho mine\n');
});

check('install.sh and uninstall.sh both run the step, and neither lets it be fatal', () => {
  const install = fs.readFileSync(path.join(ROOT, 'scripts', 'install.sh'), 'utf8');
  const uninstall = fs.readFileSync(path.join(ROOT, 'scripts', 'uninstall.sh'), 'utf8');
  assert.match(install, /node scripts\/bin-shims\.mjs \) \|\| BINSHIMS_RC=\$\?/);
  assert.match(uninstall, /node scripts\/bin-shims\.mjs --uninstall \) \|\| \\/);
  // uninstall.sh's Linux branch exits early, so the step must come before it.
  assert.ok(uninstall.indexOf('bin-shims.mjs --uninstall') < uninstall.indexOf('SERVICE_MANAGER=systemd'));
});

if (failures) {
  console.log(`\n\x1b[31m${failures} failed\x1b[0m`);
  process.exit(1);
}
console.log('\n\x1b[32mall passed\x1b[0m');
