#!/usr/bin/env node
/**
 * scripts/rename-session.sh and scripts/session-title.sh, and the linker that puts them
 * in ~/.claude (bc-tnd4y.2).
 *
 *   node test/renamesession.mjs
 *
 * Pins: the script finds its session by walking up to the pid that owns a session record,
 * in $CLAUDE_CONFIG_DIR or ~/.claude; writes the record's name and appends a custom-title
 * without moving the transcript's mtime; --done / --undone / --show and a session named by
 * uuid all work; a write that does not read back exits 3; it and lib/retitle.js leave the
 * same record and title on one fixture; session-title.sh calls the rename-session.sh
 * beside it; and the linker links, re-runs as a no-op, moves a hand-made copy aside only
 * with replace, and uninstalls only its own links.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { retitle, lastCustomTitle } from '../lib/retitle.js';
import { installScripts, uninstallScripts, refreshScripts, readLedger, configTargets } from '../lib/claudescripts.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'rename-session.sh');
const TITLE_SCRIPT = path.join(ROOT, 'scripts', 'session-title.sh');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-renamesession-')));
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));

let n = 0;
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
function eq(a, b, msg) {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
}
function ok(v, msg) {
  if (!v) throw new Error(msg);
}

const SID = '0f3c2a1e-1111-4222-8333-444455556666';
const OLD = new Date('2026-01-02T03:04:05Z');

/**
 * A fake home whose config dir holds a session record for `pid` (default: this process,
 * which is the script's $PPID when spawned directly) and that session's transcript.
 */
function fixture({ pid = process.pid, configDir = null, name = 'deluge-80', firstPrompt = 'fix the thing please' } = {}) {
  n += 1;
  const home = path.join(tmp, `h${n}`);
  const cdir = configDir ? path.join(home, configDir) : path.join(home, '.claude');
  fs.mkdirSync(path.join(cdir, 'sessions'), { recursive: true });
  const projDir = path.join(cdir, 'projects', '-work-repo');
  fs.mkdirSync(projDir, { recursive: true });
  const record = path.join(cdir, 'sessions', `${pid}.json`);
  fs.writeFileSync(record, JSON.stringify({ pid, sessionId: SID, cwd: '/work/repo', name, nameSource: 'derived' }, null, 2));
  const transcript = path.join(projDir, `${SID}.jsonl`);
  fs.writeFileSync(
    transcript,
    `${JSON.stringify({ type: 'user', message: { content: firstPrompt }, sessionId: SID })}\n` +
      `${JSON.stringify({ type: 'assistant', message: { content: 'ok' }, sessionId: SID })}\n`
  );
  fs.utimesSync(transcript, OLD, OLD);
  return { home, cdir, record, transcript, env: { HOME: home, PATH: process.env.PATH, ...(configDir ? { CLAUDE_CONFIG_DIR: cdir } : {}) } };
}

function run(f, args, script = SCRIPT) {
  const r = spawnSync('bash', [script, ...args], { env: f.env, encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
}
const rec = (f) => JSON.parse(fs.readFileSync(f.record, 'utf8'));

console.log('rename-session.sh');

t('names the calling session in both stores, keeping the transcript mtime', () => {
  const f = fixture();
  const r = run(f, ['Beadcause - bc-x a title']);
  eq(r.code, 0, `exit (${r.err})`);
  ok(r.out.includes('renamed: Beadcause - bc-x a title'), r.out);
  const back = rec(f);
  eq([back.name, back.nameSource, back.nameSessionId], ['Beadcause - bc-x a title', 'user', SID], 'record');
  eq(lastCustomTitle(f.transcript), 'Beadcause - bc-x a title', 'transcript title');
  eq(fs.statSync(f.transcript).mtimeMs, OLD.getTime(), 'mtime kept');
});

t('finds the record under $CLAUDE_CONFIG_DIR when ~/.claude has none', () => {
  const f = fixture({ configDir: '.claude-other' });
  const r = run(f, ['in the other config dir']);
  eq(r.code, 0, `exit (${r.err})`);
  eq(rec(f).name, 'in the other config dir', 'record');
  eq(lastCustomTitle(f.transcript), 'in the other config dir', 'transcript');
});

t('--done prefixes once, --undone strips, --show reports the source', () => {
  const f = fixture();
  run(f, ['named']);
  eq(run(f, ['--done']).code, 0, 'done');
  eq(rec(f).name, 'done- named', 'after --done');
  run(f, ['--done']);
  eq(rec(f).name, 'done- named', 'a second --done does not stack');
  eq(run(f, ['--undone']).code, 0, 'undone');
  eq(rec(f).name, 'named', 'after --undone');
  const s = run(f, ['--show']);
  eq(s.code, 0, 'show');
  ok(s.out.includes('title:      named') && s.out.includes('from:       custom-title'), s.out);
});

t('--show with no title yet falls back to the session record', () => {
  const f = fixture();
  const s = run(f, ['--show']);
  ok(s.out.includes('title:      deluge-80') && s.out.includes('session record'), s.out);
});

t('a session named by uuid gets only its transcript title, from any process', () => {
  const f = fixture({ pid: 999999 });
  const r = run(f, ['by uuid', SID]);
  eq(r.code, 0, `exit (${r.err})`);
  eq(lastCustomTitle(f.transcript), 'by uuid', 'transcript');
  eq(rec(f).name, 'deluge-80', 'the record is not touched');
});

t('no session above the caller is exit 1, no arguments exit 2', () => {
  const f = fixture({ pid: 999998 });
  eq(run(f, ['x']).code, 1, 'no session');
  eq(run(f, []).code, 2, 'usage');
});

t('a store that does not read back fails the self-test with exit 3', () => {
  const f = fixture();
  // A transcript whose last line is unterminated swallows the appended title into one
  // unparseable line — the shape of a format change the write cannot see.
  fs.appendFileSync(f.transcript, '{"type":"assistant","partial":');
  const r = run(f, ['will not read back']);
  eq(r.code, 3, `exit (${r.err})`);
  ok(r.err.includes('SELF-TEST FAILED'), r.err);
});

t('the script and lib/retitle.js leave the same record and title', () => {
  const a = fixture();
  const b = fixture();
  run(a, ['the same name']);
  const res = retitle(
    { claudeSessionsDir: path.join(b.cdir, 'sessions'), claudeProjectsDir: path.join(b.cdir, 'projects') },
    { pid: process.pid, sessionId: SID, cwd: '/work/repo' },
    'the same name'
  );
  eq([res.record, res.transcript], [true, true], 'retitle wrote both');
  eq(rec(a), rec(b), 'records');
  const last = (file) => {
    const { type, customTitle, sessionId } = JSON.parse(fs.readFileSync(file, 'utf8').trim().split('\n').pop());
    return { type, customTitle, sessionId };
  };
  eq(last(a.transcript), last(b.transcript), 'custom-title lines');
  eq(fs.statSync(b.transcript).mtimeMs, OLD.getTime(), 'retitle keeps mtime too');
});

t('lib/retitle.js reports a transcript title that does not read back as not written', () => {
  const f = fixture();
  fs.appendFileSync(f.transcript, '{"type":"assistant","partial":');
  const res = retitle(
    { claudeSessionsDir: path.join(f.cdir, 'sessions'), claudeProjectsDir: path.join(f.cdir, 'projects') },
    { pid: process.pid, sessionId: SID, cwd: '/work/repo' },
    'x'
  );
  eq([res.record, res.transcript], [true, false], 'record yes, transcript no');
});

console.log('session-title.sh');

t('calls the rename-session.sh beside it, through a link', () => {
  const f = fixture();
  fs.symlinkSync(SCRIPT, path.join(f.cdir, 'rename-session.sh'));
  fs.symlinkSync(TITLE_SCRIPT, path.join(f.cdir, 'session-title.sh'));
  const r = run(f, ['titled'], path.join(f.cdir, 'session-title.sh'));
  eq(r.code, 0, `exit (${r.err})`);
  eq(rec(f).name, 'titled', 'record');
});

console.log('claude-scripts linker');

function linkHome() {
  n += 1;
  const home = path.join(tmp, `l${n}`);
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  return { home, configDir: path.join(home, '.config', 'beadcause'), env: {} };
}

t('links both scripts into ~/.claude; a re-run does nothing', () => {
  const s = linkHome();
  const rows = installScripts({ root: ROOT, ...s });
  eq(rows.map((r) => [r.name, r.action]), [['rename-session.sh', 'link'], ['session-title.sh', 'link']], 'first');
  eq(fs.readlinkSync(path.join(s.home, '.claude', 'rename-session.sh')), SCRIPT, 'link target');
  eq(installScripts({ root: ROOT, ...s }).map((r) => r.action), ['ok', 'ok'], 'second');
});

t('a config dir reached through a link is one target', () => {
  const s = linkHome();
  fs.symlinkSync(path.join(s.home, '.claude'), path.join(s.home, '.claude-personal'));
  eq(configTargets({ home: s.home, env: { CLAUDE_CONFIG_DIR: path.join(s.home, '.claude-personal') } }).length, 1, 'targets');
});

t('a hand-made copy is kept without replace, moved aside with it', () => {
  const s = linkHome();
  const dest = path.join(s.home, '.claude', 'rename-session.sh');
  fs.writeFileSync(dest, '#!/bin/bash\necho mine\n');
  eq(installScripts({ root: ROOT, ...s })[0].action, 'skip', 'without replace');
  eq(fs.lstatSync(dest).isSymbolicLink(), false, 'untouched');
  const rows = installScripts({ root: ROOT, ...s, replace: true });
  eq(rows[0].action, 'replace', 'with replace');
  eq(fs.readFileSync(rows[0].movedTo, 'utf8'), '#!/bin/bash\necho mine\n', 'kept aside');
  eq(fs.readlinkSync(dest), SCRIPT, 'linked');
});

t('a link to something else is never replaced', () => {
  const s = linkHome();
  const other = path.join(s.home, 'elsewhere.sh');
  fs.writeFileSync(other, '');
  fs.symlinkSync(other, path.join(s.home, '.claude', 'rename-session.sh'));
  eq(installScripts({ root: ROOT, ...s, replace: true })[0].action, 'skip', 'skipped');
});

t('uninstall removes only its own links', () => {
  const s = linkHome();
  installScripts({ root: ROOT, ...s });
  const titleLink = path.join(s.home, '.claude', 'session-title.sh');
  fs.unlinkSync(titleLink);
  fs.symlinkSync('/somewhere/else', titleLink);
  const rows = uninstallScripts({ configDir: s.configDir });
  eq(rows.map((r) => r.action), ['removed', 'kept'], 'rows');
  ok(!fs.existsSync(path.join(s.home, '.claude', 'rename-session.sh')), 'ours gone');
  eq(fs.readlinkSync(titleLink), '/somewhere/else', 'theirs kept');
  eq(readLedger(s.configDir).links, [], 'ledger gone');
});

t('refresh links what is missing and nothing else, only from a main checkout', () => {
  const s = linkHome();
  const root = path.join(tmp, `root${n}`);
  fs.mkdirSync(path.join(root, '.git'), { recursive: true });
  fs.mkdirSync(path.join(root, 'scripts'));
  for (const f of ['rename-session.sh', 'session-title.sh']) fs.writeFileSync(path.join(root, 'scripts', f), '');
  fs.writeFileSync(path.join(s.home, '.claude', 'session-title.sh'), 'mine');
  eq(refreshScripts({ root, ...s }).map((r) => r.name), ['rename-session.sh'], 'linked the missing one');
  eq(fs.readFileSync(path.join(s.home, '.claude', 'session-title.sh'), 'utf8'), 'mine', 'hand-made copy left for install');
  eq(refreshScripts({ root, ...s }), [], 'second refresh');
  const wt = path.join(tmp, `wt${n}`);
  fs.mkdirSync(path.join(wt, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(wt, '.git'), 'gitdir: x');
  fs.writeFileSync(path.join(wt, 'scripts', 'rename-session.sh'), '');
  eq(refreshScripts({ root: wt, ...linkHome() }), [], 'worktree');
  eq(refreshScripts({ root, ...linkHome(), env: { BEADCAUSE_NO_LAUNCH: '1' } }), [], 'suite');
  eq(refreshScripts({ root, ...linkHome(), env: { BEADCAUSE_SCRIPT_REFRESH: 'off' } }), [], 'off');
});

t('scripts/claude-scripts.mjs links, and uninstalls, in a fake home', () => {
  const s = linkHome();
  const cli = path.join(ROOT, 'scripts', 'claude-scripts.mjs');
  const env = { PATH: process.env.PATH, HOME: s.home, BEADCAUSE_CONFIG_DIR: s.configDir };
  const dry = spawnSync(process.execPath, [cli, '--dry-run'], { env, encoding: 'utf8' });
  eq(dry.status, 0, `dry-run exit (${dry.stderr})`);
  ok(dry.stdout.includes('would link rename-session.sh'), dry.stdout);
  ok(!fs.existsSync(path.join(s.home, '.claude', 'rename-session.sh')), 'dry run writes nothing');
  const real = spawnSync(process.execPath, [cli], { env, encoding: 'utf8' });
  eq(real.status, 0, `exit (${real.stderr})`);
  eq(fs.readlinkSync(path.join(s.home, '.claude', 'session-title.sh')), TITLE_SCRIPT, 'linked');
  const un = spawnSync(process.execPath, [cli, '--uninstall'], { env, encoding: 'utf8' });
  eq(un.status, 0, `uninstall exit (${un.stderr})`);
  ok(!fs.existsSync(path.join(s.home, '.claude', 'session-title.sh')), 'unlinked');
});

t('install.sh and uninstall.sh run the linker', () => {
  ok(fs.readFileSync(path.join(ROOT, 'scripts', 'install.sh'), 'utf8').includes('node scripts/claude-scripts.mjs --replace'), 'install');
  ok(fs.readFileSync(path.join(ROOT, 'scripts', 'uninstall.sh'), 'utf8').includes('node scripts/claude-scripts.mjs --uninstall'), 'uninstall');
});

if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log('\nall passed');
