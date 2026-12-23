#!/usr/bin/env node
/**
 * The skills this checkout ships, and the installer that links them (bc-eszkl).
 *
 *   node test/claudeskills.mjs
 *
 * Pins: every bundled skill is linked into each real skills folder once; a re-run does
 * nothing; a skill of the user's own is never touched without --replace, and --replace
 * moves it aside rather than deleting it; uninstall takes back only its own links; the
 * /bdcz script parses what the skill tells an agent to pass and never files unendorsed;
 * and the scripts a skill calls through its link still find the checkout.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { bundledSkills, skillsTargets, installSkills, uninstallSkills, readLedger, refreshSkills } from '../lib/claudeskills.js';
import { parseArgs, bdczLabels, whereItLives, resolveWorkspace } from '../skills/bdcz/file.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-claudeskills-')));
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));

let n = 0;
let failures = 0;
function t(name, fn) {
  try {
    fn();
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } catch (e) {
    failures += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}\n      ${e.message.split('\n').join('\n      ')}`);
  }
}
function eq(a, b, msg) {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
}
function ok(v, msg) {
  if (!v) throw new Error(msg);
}
function scratch() {
  n += 1;
  const home = path.join(tmp, `h${n}`);
  const configDir = path.join(home, '.config', 'beadcause');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  return { home, configDir, env: {} };
}

console.log('claude skills');

t('bdcz and handoff are bundled', () => {
  const names = bundledSkills(ROOT).map((s) => s.name);
  ok(names.includes('bdcz') && names.includes('handoff'), `bundled: ${names.join(', ')}`);
});

t('a skills folder reached through a link is one target, not two', () => {
  const s = scratch();
  const alt = path.join(s.home, '.claude-personal');
  fs.mkdirSync(alt);
  fs.mkdirSync(path.join(s.home, '.claude', 'skills'));
  fs.symlinkSync(path.join(s.home, '.claude', 'skills'), path.join(alt, 'skills'));
  eq(skillsTargets({ env: { CLAUDE_CONFIG_DIR: alt }, home: s.home }).length, 1, 'targets');
});

t('install links every skill, and a re-run changes nothing', () => {
  const s = scratch();
  const rows = installSkills({ root: ROOT, ...s });
  ok(rows.every((r) => r.action === 'link'), JSON.stringify(rows));
  const dest = path.join(s.home, '.claude', 'skills', 'bdcz');
  eq(fs.readlinkSync(dest), path.join(ROOT, 'skills', 'bdcz'), 'link target');
  ok(fs.existsSync(path.join(dest, 'SKILL.md')), 'SKILL.md readable through the link');
  ok(installSkills({ root: ROOT, ...s }).every((r) => r.action === 'ok'), 're-run was not a no-op');
});

t('a skill directory of your own is left alone, and --replace moves it aside', () => {
  const s = scratch();
  const mine = path.join(s.home, '.claude', 'skills', 'handoff');
  fs.mkdirSync(mine, { recursive: true });
  fs.writeFileSync(path.join(mine, 'SKILL.md'), 'mine');
  const row = installSkills({ root: ROOT, ...s }).find((r) => r.name === 'handoff');
  eq(row.action, 'skip', 'action');
  eq(fs.readFileSync(path.join(mine, 'SKILL.md'), 'utf8'), 'mine', 'own skill untouched');
  const again = installSkills({ root: ROOT, ...s, replace: true }).find((r) => r.name === 'handoff');
  eq(again.action, 'replace', 'action with replace');
  eq(fs.readFileSync(path.join(again.movedTo, 'SKILL.md'), 'utf8'), 'mine', 'own skill kept aside');
  ok(fs.lstatSync(mine).isSymbolicLink(), 'now linked');
});

t('a link pointing somewhere foreign is skipped', () => {
  const s = scratch();
  const elsewhere = path.join(s.home, 'elsewhere');
  fs.mkdirSync(elsewhere);
  fs.mkdirSync(path.join(s.home, '.claude', 'skills'));
  fs.symlinkSync(elsewhere, path.join(s.home, '.claude', 'skills', 'bdcz'));
  eq(installSkills({ root: ROOT, ...s }).find((r) => r.name === 'bdcz').action, 'skip', 'action');
});

t('dry run writes nothing', () => {
  const s = scratch();
  installSkills({ root: ROOT, ...s, dryRun: true });
  ok(!fs.existsSync(path.join(s.home, '.claude', 'skills', 'bdcz')), 'link made on a dry run');
  eq(readLedger(s.configDir).links.length, 0, 'ledger');
});

t('uninstall removes its own links and keeps a re-pointed one', () => {
  const s = scratch();
  installSkills({ root: ROOT, ...s });
  const handoff = path.join(s.home, '.claude', 'skills', 'handoff');
  fs.unlinkSync(handoff);
  fs.symlinkSync(s.home, handoff);
  const rows = uninstallSkills({ configDir: s.configDir });
  eq(rows.find((r) => r.dest.endsWith('bdcz')).action, 'removed', 'bdcz');
  eq(rows.find((r) => r.dest.endsWith('handoff')).action, 'kept', 'handoff');
  ok(!fs.existsSync(path.join(s.home, '.claude', 'skills', 'bdcz')), 'bdcz link still there');
  ok(fs.lstatSync(handoff).isSymbolicLink(), 're-pointed link was removed');
});

t('bdcz parses what the skill passes, with no labels of its own', () => {
  const o = parseArgs(['--title', 'A thing', '--type', 'bug', '--priority', 'P0', '--label', 'a,b', '--dep', 'discovered-from:bc-x']);
  eq([o.title, o.type, o.priority, o.labels, o.deps, o.workspace], ['A thing', 'bug', 0, ['a', 'b'], ['discovered-from:bc-x'], ''], 'parsed — no default workspace');
  eq(parseArgs(['--title', 'x', '-w', 'sorrel']).workspace, 'sorrel', '-w');
  eq(parseArgs(['--title', 'x']).labels, [], 'default labels — not ["human"], never unendorsed');
  for (const bad of [[], ['--title', 'x', '--type', 'nope'], ['--title', 'x', '--priority', '7']]) {
    let threw = false;
    try {
      parseArgs(bad);
    } catch {
      threw = true;
    }
    ok(threw, `accepted ${JSON.stringify(bad)}`);
  }
});

t('bdcz files an owned, endorsed root effort', () => {
  const cfg = { me: ['me@home.dev'] };
  eq(bdczLabels(parseArgs(['--title', 'x']), cfg), ['owner:me@home.dev', 'effort'], 'a root');
  eq(bdczLabels(parseArgs(['--title', 'x', '--parent', 'bc-y']), cfg), ['owner:me@home.dev'], 'a child lives in its parent’s card');
  eq(
    bdczLabels(parseArgs(['--title', 'x', '--label', 'unendorsed,agent-filed,a', '--label', 'owner:carol@team.dev']), cfg),
    ['a', 'owner:carol@team.dev', 'effort'],
    'never held, and an owner the caller named wins'
  );
  eq(bdczLabels(parseArgs(['--title', 'x']), {}), ['effort'], 'a Mac that does not know who it is writes no owner');
});

t('bdcz says where a tracker this daemon does not serve lives', () => {
  const msg = whereItLives(
    { workspaces: [{ name: 'architecture' }], remoteWorkspaces: { sorrel: { url: 'https://studio.example:4318' } } },
    'beadcause'
  );
  ok(msg.includes('does not serve "beadcause"') && msg.includes('remoteWorkspaces.beadcause'), msg);
  ok(msg.includes('served here: architecture') && msg.includes('sorrel (https://studio.example:4318)'), msg);
});

t('bdcz files into the workspace BEADS_DIR names, and -w overrides it', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bdcz-ws-'));
  const real = path.join(root, 'work', '.beads');
  fs.mkdirSync(real, { recursive: true });
  fs.mkdirSync(path.join(root, 'mine', '.beads'), { recursive: true });
  const link = path.join(root, 'link');
  fs.symlinkSync(path.join(root, 'work'), link);
  const cfg = {
    workspaces: [
      { name: 'architecture', dir: real },
      { name: 'beadcause', dir: path.join(root, 'mine', '.beads') },
    ],
  };
  const opts = (argv = []) => parseArgs(['--title', 'x', ...argv]);
  try {
    eq(resolveWorkspace(cfg, opts(), { BEADS_DIR: real }).ws?.name, 'architecture', 'BEADS_DIR matches');
    eq(resolveWorkspace(cfg, opts(), { BEADS_DIR: path.join(link, '.beads') + '/' }).ws?.name, 'architecture', 'through a symlink, with a trailing slash');
    const unset = resolveWorkspace(cfg, opts(), {});
    ok(!unset.ws && /BEADS_DIR is not set/.test(unset.error) && unset.error.includes('architecture, beadcause') && unset.error.includes('-w'), unset.error);
    const stray = resolveWorkspace(cfg, opts(), { BEADS_DIR: '/nowhere/.beads' });
    ok(!stray.ws && stray.error.includes('BEADS_DIR=/nowhere/.beads') && stray.error.includes('architecture (') && stray.error.includes('-w'), stray.error);
    eq(resolveWorkspace(cfg, opts(['-w', 'beadcause']), { BEADS_DIR: real }).ws?.name, 'beadcause', '-w beats BEADS_DIR');
    ok(/does not serve "nope"/.test(resolveWorkspace(cfg, opts(['-w', 'nope']), { BEADS_DIR: real }).error), '-w to an unknown name is refused');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

t('bdcz runs through the skill link and reaches lib/', () => {
  const s = scratch();
  installSkills({ root: ROOT, ...s });
  const out = execFileSync(process.execPath, [path.join(s.home, '.claude', 'skills', 'bdcz', 'file.mjs'), '--help'], { encoding: 'utf8' });
  ok(out.includes('--title'), out);
});

t('open-handoff, through the skill link, names the checkout\'s claim.js', () => {
  const s = scratch();
  installSkills({ root: ROOT, ...s });
  // On a Mac the dry run prints the runner it would type into iTerm, on stdout, and exits 0.
  // Off a Mac there is no iTerm to open, so it hands the same prompt over on stderr and
  // exits 4 (open_iterm's "not macOS" branch) — the gate host is Linux, so both are the
  // script working. Either way the prompt is what must name this checkout's claim.js.
  const r = spawnSync(
    path.join(s.home, '.claude', 'skills', 'handoff', 'open-handoff'),
    ['bc-test', '--dry-run', '--no-daemon', '-d', s.home],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
  );
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  const expected = process.platform === 'darwin' ? 0 : 4;
  ok(r.status === expected, `exit ${r.status} (expected ${expected})\n${out}`);
  ok(out.includes(path.join(fs.realpathSync(ROOT), 'bin', 'claim.js')), out);
});

// An update that adds a skill finishes installing itself on the backend's promotion
// (bc-wj4kq): refreshSkills, narrower than install because nobody reads its output.
function fakeCheckout(s, { worktree = false, skills = ['alpha'] } = {}) {
  const root = path.join(s.home, worktree ? 'wt' : 'main');
  for (const name of skills) {
    fs.mkdirSync(path.join(root, 'skills', name), { recursive: true });
    fs.writeFileSync(path.join(root, 'skills', name, 'SKILL.md'), `---\nname: ${name}\n---\n`);
  }
  if (worktree) fs.writeFileSync(path.join(root, '.git'), 'gitdir: /elsewhere\n');
  else fs.mkdirSync(path.join(root, '.git'));
  return root;
}

t('refresh links a skill an update added, and leaves the installed ones as they are', () => {
  const s = scratch();
  const root = fakeCheckout(s, { skills: ['alpha'] });
  installSkills({ root, ...s });
  fs.mkdirSync(path.join(root, 'skills', 'beta'));
  fs.writeFileSync(path.join(root, 'skills', 'beta', 'SKILL.md'), '---\nname: beta\n---\n');
  const rows = refreshSkills({ root, ...s });
  eq(rows.map((r) => r.name), ['beta'], 'linked');
  eq(fs.readlinkSync(path.join(s.home, '.claude', 'skills', 'beta')), path.join(root, 'skills', 'beta'), 'target');
  ok(readLedger(s.configDir).links.some((l) => l.dest.endsWith(`${path.sep}beta`)), 'recorded for uninstall');
  eq(refreshSkills({ root, ...s }), [], 'a second refresh is a no-op');
});

t('refresh never repoints, replaces or overrides what install would ask about', () => {
  const s = scratch();
  const root = fakeCheckout(s, { skills: ['alpha', 'beta'] });
  const mine = path.join(s.home, '.claude', 'skills', 'alpha');
  fs.mkdirSync(mine, { recursive: true });
  fs.writeFileSync(path.join(mine, 'SKILL.md'), 'mine');
  const other = fakeCheckout({ home: path.join(s.home, 'other') }, { skills: ['beta'] });
  fs.symlinkSync(path.join(other, 'skills', 'beta'), path.join(s.home, '.claude', 'skills', 'beta'));
  eq(refreshSkills({ root, ...s }), [], 'nothing linked');
  eq(fs.readFileSync(path.join(mine, 'SKILL.md'), 'utf8'), 'mine', 'own directory untouched');
  eq(fs.readlinkSync(path.join(s.home, '.claude', 'skills', 'beta')), path.join(other, 'skills', 'beta'), 'not repointed');
});

t('refresh does nothing from a linked worktree, under a suite, or switched off', () => {
  const s = scratch();
  const wt = fakeCheckout(s, { worktree: true });
  eq(refreshSkills({ root: wt, ...s }), [], 'worktree');
  const root = fakeCheckout(s);
  eq(refreshSkills({ root, ...s, env: { BEADCAUSE_NO_LAUNCH: '1' } }), [], 'suite');
  eq(refreshSkills({ root, ...s, env: { BEADCAUSE_SKILL_REFRESH: 'off' } }), [], 'off');
  ok(!fs.existsSync(path.join(s.home, '.claude', 'skills', 'alpha')), 'no link made');
  eq(refreshSkills({ root: path.join(s.home, 'nowhere'), ...s }), [], 'a missing root does not throw');
});

// The situation skills (bc-wj4kq) point sessions at b7e- commands by name; that every name
// is a real command is test/skillcommands.mjs's check, for every shipped skill. Here: each
// one is shaped to trigger, and falls through to b7e-which for what its table leaves out.
// Not named b7e-*: a skill called b7e-testing reads, to a session and to that suite alike,
// as a command to run.
const SITUATIONS = ['on-a-bead', 'before-editing', 'testing-gate', 'delivering', 'tracker-io', 'merge-conflicts', 'new-command', 'ui-check'];
t('each situation skill is bundled, triggers on a real description, and ends at b7e-which', () => {
  const bundled = new Map(bundledSkills(ROOT).map((s) => [s.name, s]));
  for (const name of SITUATIONS) {
    const s = bundled.get(name);
    ok(s, `${name} is not bundled`);
    const text = fs.readFileSync(path.join(s.source, 'SKILL.md'), 'utf8');
    ok(new RegExp(`^name: ${s.name}$`, 'm').test(text), `${s.name}: frontmatter name does not match its directory`);
    ok(/^description: .{80,}/m.test(text), `${s.name}: no description long enough to trigger on`);
    ok(text.includes('b7e-which "'), `${s.name}: does not point at b7e-which`);
  }
});

// bc-rf9a7: `/bdcz` with no argument walks the human inbox. The script is a thin client of
// /api/questions and /api/respond, so what is pinned here is its own judgement: which cards
// are Adam's move, what each kind of card offers, and the text a pick sends.
{
  const inbox = await import('../skills/bdcz/inbox.mjs');
  const cfg = { me: 'adam@example.com' };
  const card = (over = {}) => ({ workspace: 'beadcause', id: 'bc-1', key: 'beadcause/bc-1', title: 'T', addressees: [], ...over });

  t('inbox: next and answer parse; answer needs a card and a response', () => {
    eq(inbox.parseArgs(['next', '--skip', 'a/b,c/d', '--skip', 'e/f']).skip, ['a/b', 'c/d', 'e/f'], 'skip');
    eq(inbox.parseArgs(['answer', 'beadcause/bc-1', '--option', 'close', '-r', 'yes']).key, 'beadcause/bc-1', 'key');
    let threw = 0;
    for (const bad of [['answer', 'bc-1', '-r', 'x'], ['answer', 'beadcause/bc-1'], ['whatever']]) {
      try {
        inbox.parseArgs(bad);
      } catch {
        threw += 1;
      }
    }
    eq(threw, 3, 'bad invocations refused');
  });

  t('inbox: skipped, other-workspace, agent-answering and someone-else cards are not Adam’s move', () => {
    ok(inbox.isMine(cfg, card()), 'plain card');
    ok(!inbox.isMine(cfg, card(), { skip: ['beadcause/bc-1'] }), 'skipped');
    ok(!inbox.isMine(cfg, card(), { workspace: 'acme' }), 'other workspace');
    ok(!inbox.isMine(cfg, card({ awaitingAgent: true })), 'agent answering');
    ok(!inbox.isMine(cfg, card({ addressees: ['someone-else@example.com'] })), 'addressed elsewhere');
  });

  t('inbox: a delivery card answers with its marker; a decision option with its label', () => {
    const d = card({ delivery: { number: 7 } });
    eq(inbox.optionsOf(d).map((o) => o.id), ['merge', 'ship', 'changes', 'decline'], 'delivery options');
    eq(inbox.responseFor(d, 'merge'), 'MERGE:', 'merge');
    eq(inbox.responseFor(d, 'changes', 'split it'), 'CHANGES: split it', 'changes with note');
    let threw = false;
    try {
      inbox.responseFor(d, 'changes', '');
    } catch {
      threw = true;
    }
    ok(threw, 'changes with no note refused');
    const q = card({ decision: { options: [{ id: 'close', label: 'Close it', closes: true }] } });
    eq(inbox.responseFor(q, 'close'), 'Close it', 'option label');
    eq(inbox.responseFor(q, 'close', 'thanks'), 'Close it — thanks', 'option plus note');
    eq(inbox.optionsOf(card({ proposal: { beads: [{}] } })), [], 'a proposal offers nothing here');
    ok(inbox.render(q, 3).includes('[close] Close it'), 'render lists the option');
  });
}

if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
