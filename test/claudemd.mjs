#!/usr/bin/env node
/**
 * lib/claudemd.js and scripts/claude-md.mjs — the `@`-import of claude/beadcause-rules.md
 * that install adds to the global CLAUDE.md (bc-tnd4y.3).
 *
 *   node test/claudemd.mjs
 *
 * Pins: the shipped rules file exists and names no machine's home; a missing CLAUDE.md is
 * created holding just the block; an existing one gets the block appended with every byte
 * of the person's content kept; a re-run is a no-op; a hand-added import of this checkout
 * counts — a `~/` one too, expanded against the home directory — one of another file is
 * reported and left; a marked import of another checkout
 * is re-pointed by install but not by the promotion refresh; a symlinked CLAUDE.md is
 * written through; a target that throws leaves the ones written before it in the ledger;
 * uninstall removes only the marked lines and deletes only a file it
 * created; and the CLI does the same against $CLAUDE_CONFIG_DIR.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  installClaudeMd,
  uninstallClaudeMd,
  refreshClaudeMd,
  importLine,
  rulesPath,
  MARKER,
  readLedger,
} from '../lib/claudemd.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-claudemd-')));
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));

let failures = 0;
function t(name, fn) {
  try {
    fn();
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } catch (e) {
    failures += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}\n      ${String(e.message).split('\n').join('\n      ')}`);
  }
}
function eq(a, b, what) {
  if (a !== b) throw new Error(`${what}\n      want: ${JSON.stringify(b)}\n      got:  ${JSON.stringify(a)}`);
}
function ok(v, what) {
  if (!v) throw new Error(what);
}

let k = 0;
/** A fresh home with `.claude/` and a beadcause config dir. */
function world() {
  k += 1;
  const home = path.join(tmp, `h${k}`);
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  const configDir = path.join(home, '.config', 'beadcause');
  return { home, configDir, env: {}, md: path.join(home, '.claude', 'CLAUDE.md') };
}
const read = (f) => fs.readFileSync(f, 'utf8');
const BLOCK = `${MARKER}\n${importLine(ROOT)}\n`;

console.log('claudemd');

t('the shipped rules file exists and names no machine-specific home', () => {
  const text = read(rulesPath(ROOT));
  ok(text.includes('EnterWorktree'), 'rules lack the worktree rule');
  ok(text.includes('rename-session.sh'), 'rules lack the rename rule');
  ok(text.includes('beadcause-claim'), 'rules lack the claim rule');
  ok(!/\/Users\/|\/home\//.test(text), 'rules name an absolute home path');
});

t('a missing CLAUDE.md is created holding just the block, and recorded as created', () => {
  const w = world();
  const rows = installClaudeMd({ root: ROOT, ...w });
  eq(rows.map((r) => r.action).join(), 'create', 'action');
  eq(read(w.md), BLOCK, 'file');
  eq(readLedger(w.configDir).files[0].created, true, 'ledger created');
});

t('an existing CLAUDE.md keeps every byte and gets the block after one blank line', () => {
  const w = world();
  const mine = '# Mine\n\nSome rules of my own.\n\n\n';
  fs.writeFileSync(w.md, mine);
  eq(installClaudeMd({ root: ROOT, ...w })[0].action, 'append', 'action');
  const text = read(w.md);
  ok(text.startsWith('# Mine\n\nSome rules of my own.'), 'own content changed');
  eq(text, `# Mine\n\nSome rules of my own.\n\n${BLOCK}`, 'file');
  eq(installClaudeMd({ root: ROOT, ...w })[0].action, 'ok', 're-run');
  eq(read(w.md), text, 're-run changed the file');
});

t('a hand-added import of this checkout counts; one of another file is left and reported', () => {
  const w = world();
  fs.writeFileSync(w.md, `mine\n${importLine(ROOT)}\n`);
  eq(installClaudeMd({ root: ROOT, ...w })[0].action, 'ok', 'same path');
  const other = '@/elsewhere/claude/beadcause-rules.md';
  fs.writeFileSync(w.md, `mine\n${other}\n`);
  const r = installClaudeMd({ root: ROOT, ...w })[0];
  eq(r.action, 'skip', 'other path');
  eq(read(w.md), `mine\n${other}\n`, 'file changed');
});

t('a ~/ import of this checkout counts with no home passed, as the CLI and the refresh call it', () => {
  // Neither scripts/claude-md.mjs nor refreshClaudeMd passes `home`, so `~/` must expand
  // against os.homedir() — which reads $HOME — and not against the cwd (bc-tnd4y.18.2).
  const w = world();
  const fake = path.join(w.home, 'src', 'beadcause');
  fs.mkdirSync(path.join(fake, 'claude'), { recursive: true });
  fs.copyFileSync(rulesPath(ROOT), path.join(fake, 'claude', 'beadcause-rules.md'));
  const tilde = '@~/src/beadcause/claude/beadcause-rules.md';
  const saved = process.env.HOME;
  process.env.HOME = w.home;
  try {
    // Never let this reach the real ~/.claude: stop unless $HOME really moved it.
    eq(os.homedir(), w.home, 'os.homedir() ignored $HOME');
    const own = `mine\n${tilde}\n`;
    fs.writeFileSync(w.md, own);
    const r = installClaudeMd({ root: fake, configDir: w.configDir, env: {} })[0];
    eq(r.action, 'ok', `hand-written ~/ import: ${r.reason || ''}`);
    eq(read(w.md), own, 'hand-written file changed');
    const marked = `mine\n\n${MARKER}\n${tilde}\n`;
    fs.writeFileSync(w.md, marked);
    eq(installClaudeMd({ root: fake, configDir: w.configDir, env: {} })[0].action, 'ok', 'marked ~/ import');
    eq(read(w.md), marked, 'marked file re-pointed');
    eq(readLedger(w.configDir).files.length, 0, 'recorded in the ledger');
  } finally {
    if (saved === undefined) delete process.env.HOME;
    else process.env.HOME = saved;
  }
});

t('a marked import of another checkout is re-pointed by install, not by the refresh', () => {
  const w = world();
  const stale = `mine\n\n${MARKER}\n@/old/checkout/claude/beadcause-rules.md\n`;
  fs.writeFileSync(w.md, stale);
  eq(installClaudeMd({ root: ROOT, ...w, onlyNew: true })[0].action, 'repoint', 'planned');
  eq(read(w.md), stale, 'onlyNew re-pointed');
  eq(installClaudeMd({ root: ROOT, ...w })[0].action, 'repoint', 'install');
  eq(read(w.md), `mine\n\n${BLOCK}`, 'file');
});

t('an existing CLAUDE.md that cannot be read is skipped, not replaced or recorded as created', () => {
  if (process.getuid?.() === 0) return; // root reads a mode-0200 file anyway
  const w = world();
  fs.writeFileSync(w.md, 'mine, unreadable\n');
  fs.chmodSync(w.md, 0o200); // writable but not readable: a blind write would succeed
  try {
    const r = installClaudeMd({ root: ROOT, ...w })[0];
    eq(r.action, 'skip', 'action');
    ok(/EACCES/.test(r.reason), `reason: ${r.reason}`);
  } finally {
    fs.chmodSync(w.md, 0o600);
  }
  eq(read(w.md), 'mine, unreadable\n', 'file replaced');
  eq(readLedger(w.configDir).files.length, 0, 'recorded in the ledger');
});

t('a symlinked CLAUDE.md is written through, the link kept', () => {
  const w = world();
  const real = path.join(w.home, 'dotfiles-CLAUDE.md');
  fs.writeFileSync(real, 'dotfile\n');
  fs.symlinkSync(real, w.md);
  installClaudeMd({ root: ROOT, ...w });
  ok(fs.lstatSync(w.md).isSymbolicLink(), 'link replaced');
  eq(read(real), `dotfile\n\n${BLOCK}`, 'real file');
});

t('a dangling CLAUDE.md link is created through, and uninstall keeps the link', () => {
  // ~/.claude/CLAUDE.md -> dotfiles/CLAUDE.md, whose directory exists but the file does
  // not (bc-tnd4y.46). Install creates the file the link names and records that file, not
  // the link; uninstall deletes it and leaves the person's link dangling, as it was.
  const w = world();
  const dots = path.join(w.home, 'dotfiles');
  fs.mkdirSync(dots);
  const real = path.join(dots, 'CLAUDE.md');
  fs.symlinkSync(path.join('..', 'dotfiles', 'CLAUDE.md'), w.md);
  eq(installClaudeMd({ root: ROOT, ...w }).map((r) => r.action).join(), 'create', 'install');
  ok(fs.lstatSync(w.md).isSymbolicLink(), 'install replaced the link');
  eq(read(real), BLOCK, 'real file');
  eq(JSON.stringify(readLedger(w.configDir).files), JSON.stringify([{ file: real, created: true }]), 'ledger');
  eq(uninstallClaudeMd({ configDir: w.configDir }).map((r) => r.action).join(), 'deleted', 'uninstall');
  ok(fs.lstatSync(w.md, { throwIfNoEntry: false })?.isSymbolicLink(), 'uninstall deleted the link');
  ok(!fs.existsSync(real), 'uninstall left the marked import in the real file');
});

t('uninstall from a ledger that recorded the link itself deletes the file, not the link', () => {
  // Ledgers written before bc-tnd4y.46 name the link path with created: true.
  const w = world();
  const dots = path.join(w.home, 'dotfiles');
  fs.mkdirSync(dots);
  const real = path.join(dots, 'CLAUDE.md');
  fs.symlinkSync(real, w.md);
  fs.writeFileSync(real, BLOCK);
  fs.mkdirSync(w.configDir, { recursive: true });
  fs.writeFileSync(path.join(w.configDir, 'claude-md.json'), JSON.stringify({ files: [{ file: w.md, created: true }] }));
  eq(uninstallClaudeMd({ configDir: w.configDir }).map((r) => r.action).join(), 'deleted', 'uninstall');
  ok(fs.lstatSync(w.md, { throwIfNoEntry: false })?.isSymbolicLink(), 'uninstall deleted the link');
  ok(!fs.existsSync(real), 'uninstall left the marked import in the real file');
});

t('$CLAUDE_CONFIG_DIR and ~/.claude both get it, deduplicated', () => {
  const w = world();
  const cfg = path.join(w.home, 'cfg');
  fs.mkdirSync(cfg);
  const rows = installClaudeMd({ root: ROOT, ...w, env: { CLAUDE_CONFIG_DIR: cfg } });
  eq(rows.length, 2, 'targets');
  eq(read(path.join(cfg, 'CLAUDE.md')), BLOCK, 'config dir file');
  eq(read(w.md), BLOCK, 'home file');
  eq(installClaudeMd({ root: ROOT, ...w, env: { CLAUDE_CONFIG_DIR: path.join(w.home, '.claude') } }).length, 1, 'dedup');
});

t('a target that throws leaves the one written before it in the ledger, for uninstall to remove', () => {
  // Uninstall works only from the ledger, so it is written per target: a throw on the
  // second target must not lose the first (bc-tnd4y.18.4). The second, ~/.claude, is a
  // dangling link into a missing directory: it plans as `create`, then the write fails
  // with ENOENT — as root too, where a permission bit would not stop it.
  const w = world();
  const cfg = path.join(w.home, 'cfg');
  fs.mkdirSync(cfg);
  fs.symlinkSync(path.join(w.home, 'gone', 'CLAUDE.md'), w.md);
  let thrown = null;
  try {
    installClaudeMd({ root: ROOT, ...w, env: { CLAUDE_CONFIG_DIR: cfg } });
  } catch (e) {
    thrown = e;
  }
  ok(thrown?.code === 'ENOENT', `the second target should fail to write: ${thrown ? thrown.message : 'nothing threw'}`);
  const first = path.join(cfg, 'CLAUDE.md');
  eq(read(first), BLOCK, 'first target');
  eq(JSON.stringify(readLedger(w.configDir).files), JSON.stringify([{ file: first, created: true }]), 'ledger');
  eq(uninstallClaudeMd({ configDir: w.configDir }).map((r) => r.action).join(), 'deleted', 'uninstall');
  ok(!fs.existsSync(first), 'uninstall left the first target behind');
});

t('uninstall removes only the marked lines; it deletes only a file it created', () => {
  const w = world();
  fs.writeFileSync(w.md, '# Mine\n\nkeep me\n');
  installClaudeMd({ root: ROOT, ...w });
  fs.appendFileSync(w.md, '\nadded after install\n');
  const rows = uninstallClaudeMd({ configDir: w.configDir });
  eq(rows[0].action, 'removed', 'action');
  eq(read(w.md), '# Mine\n\nkeep me\n\nadded after install\n', 'file');

  const w2 = world();
  installClaudeMd({ root: ROOT, ...w2 });
  eq(uninstallClaudeMd({ configDir: w2.configDir })[0].action, 'deleted', 'created file');
  ok(!fs.existsSync(w2.md), 'created file not deleted');

  const w3 = world();
  installClaudeMd({ root: ROOT, ...w3 });
  fs.appendFileSync(w3.md, 'something of mine\n');
  eq(uninstallClaudeMd({ configDir: w3.configDir })[0].action, 'removed', 'created file with content');
  eq(read(w3.md), 'something of mine\n', 'content kept');
});

t('the refresh adds only from a main checkout and never under a suite', () => {
  const w = world();
  eq(refreshClaudeMd({ root: ROOT, ...w, env: { BEADCAUSE_NO_LAUNCH: '1' } }).length, 0, 'under a suite');
  eq(refreshClaudeMd({ root: ROOT, ...w, env: { BEADCAUSE_CLAUDEMD_REFRESH: 'off' } }).length, 0, 'off');
  const fake = path.join(tmp, 'fake-main');
  fs.mkdirSync(path.join(fake, '.git'), { recursive: true });
  fs.mkdirSync(path.join(fake, 'claude'));
  fs.copyFileSync(rulesPath(ROOT), path.join(fake, 'claude', 'beadcause-rules.md'));
  const rows = refreshClaudeMd({ root: fake, ...w, env: {} });
  eq(rows.map((r) => r.action).join(), 'create', 'main checkout');
  eq(read(w.md), `${MARKER}\n${importLine(fake)}\n`, 'file');
  eq(refreshClaudeMd({ root: fake, ...w, env: {} }).length, 0, 're-run');
});

t('the CLI installs, re-runs quietly, and uninstalls against $CLAUDE_CONFIG_DIR', () => {
  const w = world();
  const env = { ...process.env, HOME: w.home, CLAUDE_CONFIG_DIR: path.join(w.home, '.claude'), BEADCAUSE_CONFIG_DIR: w.configDir };
  const run = (...a) => spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'claude-md.mjs'), ...a], { env, encoding: 'utf8' });
  fs.writeFileSync(w.md, 'mine\n');
  const dry = run('--dry-run');
  eq(dry.status, 0, `dry-run exit: ${dry.stderr}`);
  eq(read(w.md), 'mine\n', 'dry-run wrote');
  const a = run();
  eq(a.status, 0, `install exit: ${a.stderr}`);
  ok(/add beadcause's rules import/.test(a.stdout), `install output: ${a.stdout}`);
  eq(read(w.md), `mine\n\n${BLOCK}`, 'file');
  eq(run().stdout, '', 're-run output');
  const u = run('--uninstall');
  eq(u.status, 0, `uninstall exit: ${u.stderr}`);
  eq(read(w.md), 'mine\n', 'after uninstall');
});

if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
