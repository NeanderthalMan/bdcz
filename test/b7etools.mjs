#!/usr/bin/env node
/**
 * bin/b7e-tools and lib/toolset.js — a workspace's declared toolset is read the same way
 * everywhere it is used, and nothing installs without a yes. bc-xl7n.293.
 *
 *     node test/b7etools.mjs
 *
 * The one declaration (`.beadcause/tools.json`) feeds four surfaces: this command, the
 * Install button's terminal, the advocate's survey and every worker brief. What breaks if
 * any of this is wrong is quiet: a bad entry that hid the whole file would leave a worker
 * briefed on no tools at all; a brief drawn for a repo with no file would teach agents the
 * heading is furniture; a recipe keyed for Linux run on a Mac would be a guess with sudo
 * in it; and an install prompt where Enter meant yes would turn "confirmation per tool"
 * (Adam's words) into one keypress for a multi-gigabyte download. Each check below is one
 * of those, plus the one change outside this module the button depends on — a terminal
 * that runs a command rather than `claude`, and so has no conversation to resume.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanupTmp } from './helpers/tmp.mjs';
import {
  checkToolset,
  installPlan,
  isYes,
  loadToolset,
  parseToolsManifest,
  platformKey,
  tally,
  toolsetBrief,
  toolsetSection,
} from '../lib/toolset.js';
import { commandFor } from '../lib/terminal.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const BIN = path.join(ROOT, 'bin', 'b7e-tools');

let failures = 0;
let ran = 0;
const ok = (name) => {
  ran += 1;
  console.log(`  \x1b[32m✓\x1b[0m ${name}`);
};
const bad = (name, detail) => {
  ran += 1;
  failures += 1;
  console.log(`  \x1b[31m✗\x1b[0m ${name}`);
  if (detail) console.log(`      ${detail}`);
};
const check = (name, cond, detail = '') => (cond ? ok(name) : bad(name, detail));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-b7etools-'));

/** A checkout under tmp with `manifest` as its tools.json (or none when null). */
function checkout(name, manifest) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(path.join(dir, '.beadcause'), { recursive: true });
  if (manifest !== null) {
    fs.writeFileSync(
      path.join(dir, '.beadcause', 'tools.json'),
      typeof manifest === 'string' ? manifest : JSON.stringify(manifest)
    );
  }
  return dir;
}

/** A runner that answers from a set of present check lines — no shell is spawned. */
const fakeRun = (present) => async (line) => ({ ok: present.has(line), code: present.has(line) ? 0 : 1, timedOut: false });

/* ------------------------------------------------------------------ the manifest */

{
  const { tools, problems } = parseToolsManifest(
    JSON.stringify({
      tools: [
        { name: 'OpenFOAM', why: 'CFD', check: { linux: 'test -x /opt/of', mac: 'command -v foamRun' }, install: { linux: ['a', 'b'] } },
        { name: 'jq', check: 'command -v jq', install: 'echo jq' },
        { name: 'broken' },
        { name: 'weird', check: { windows: 'x' } },
        { name: 'jq', check: 'again' },
      ],
    })
  );
  check('a bad entry is a problem, and the good ones still load', tools.length === 2 && problems.length === 3, JSON.stringify(problems));
  check('a plain check applies to both platforms', tools[1].check.linux === 'command -v jq' && tools[1].check.mac === 'command -v jq');
  check('a plain install becomes a one-line list on both', tools[1].install.mac.length === 1 && tools[1].install.mac[0] === 'echo jq');
  check('a platform-keyed install stays on its platform', tools[0].install.linux.length === 2 && !tools[0].install.mac);
  check('an unknown platform key is named, not ignored', problems.some((p) => p.includes('"windows"')));
  check('a repeated name is refused', problems.some((p) => p.includes('repeats the name "jq"')));
  check('JSON that does not parse is one problem', parseToolsManifest('{').problems.length === 1);
  check('platformKey maps darwin to mac and refuses win32', platformKey('darwin') === 'mac' && platformKey('linux') === 'linux' && platformKey('win32') === null);
}

/* -------------------------------------------------------------- loading, checking */

const one = checkout('one', {
  tools: [
    { name: 'here', why: 'present', check: 'have-here' },
    { name: 'gone', why: 'missing, with a recipe', check: 'have-gone', install: { linux: 'echo i', mac: 'echo i' } },
    { name: 'linuxonly', check: 'have-lo', install: { linux: 'echo i' } },
    { name: 'nocheck', check: { linux: 'have-nc' } },
  ],
});
const two = checkout('two', { tools: [{ name: 'here', check: 'dup' }, { name: 'extra', check: 'have-extra' }] });
const none = checkout('none', null);

{
  const ts = loadToolset([one, two, none]);
  check('a checkout with no tools.json adds nothing and is not an error', ts.declared && ts.files.length === 2);
  check('a tool two repos declare is listed once, first repo winning', ts.tools.filter((t) => t.name === 'here').length === 1 && ts.tools.find((t) => t.name === 'here').repos.length === 2);
  check('no checkout declaring anything is "not declared"', loadToolset([none]).declared === false);

  const mac = await checkToolset(loadToolset([one]), { platform: 'mac', run: fakeRun(new Set(['have-here'])) });
  const by = Object.fromEntries(mac.map((s) => [s.name, s]));
  check('present when the check passes', by.here.state === 'present');
  check('missing and installable when there is a recipe for this platform', by.gone.state === 'missing' && by.gone.installable);
  check('missing but not installable with only a Linux recipe on a Mac', by.linuxonly.state === 'missing' && !by.linuxonly.installable);
  check('unsupported when there is no check for this platform — never guessed', by.nocheck.state === 'unsupported');
  const n = tally(mac);
  check('tally counts each state', n.present === 1 && n.missing === 2 && n.unsupported === 1, JSON.stringify(n));
  const plan = installPlan(mac);
  check('the install plan offers only what it can install, and names the rest', plan.offer.map((s) => s.name).join() === 'gone' && plan.noRecipe.map((s) => s.name).join() === 'linuxonly');
}

/* ------------------------------------------------------------------------ briefs */

{
  check('no toolset, no section — not an empty heading', (await toolsetSection([none])) === '');
  const status = await checkToolset(loadToolset([one]), { platform: 'linux', run: fakeRun(new Set(['have-here', 'have-nc'])) });
  const brief = toolsetBrief(status, { workspace: 'cfdlab', owner: 'Adam', platform: 'linux' });
  check('the brief names every tool and why', ['here', 'gone', 'linuxonly', 'nocheck', 'missing, with a recipe'].every((w) => brief.includes(w)));
  check('the brief marks what is missing on this host', /\*\*gone\*\*.*Missing on this host/.test(brief));
  check('the brief tells agents not to install, and who does', brief.includes('do not install it yourself') && brief.includes('b7e-tools -w cfdlab --install') && brief.includes('Adam'));
  const allHere = await checkToolset(loadToolset([two]), { platform: 'linux', run: async () => ({ ok: true }) });
  check('with nothing missing there is no install paragraph', !toolsetBrief(allHere, { workspace: 'x' }).includes('do not install'));
}

/* ----------------------------------------------------------- the y/N, and the pty */

check('Enter is no', isYes('') === false && isYes('\n') === false);
check('only an explicit yes is yes', isYes('y') && isYes('Yes ') && !isYes('yeah') && !isYes('n'));

{
  const cmd = commandFor({}, '/tmp/slave', null, { claudeSessionId: null, command: "'/node' '/b7e-tools' '-w' 'x' '--install'" });
  check('a command terminal runs the command through the relay, not claude', cmd.includes('pty-relay.exp') && cmd.endsWith("'--install'") && !/ claude( |$)/.test(cmd), cmd);
  const conv = commandFor({}, '/tmp/slave', null, { claudeSessionId: 'abc' });
  check('a conversation terminal is unchanged', /claude/.test(conv) && conv.includes('--session-id'));
}

/* ------------------------------------------------------------------ the command */

{
  const run = (...args) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', input: '' });
  const real = checkout('real', {
    tools: [
      { name: 'sh', check: 'command -v sh' },
      { name: 'nope', check: 'command -v beadcause-no-such-tool-xl7n', install: { linux: 'echo SHOULD-NOT-RUN', mac: 'echo SHOULD-NOT-RUN' } },
    ],
  });
  const r = run('--dir', real);
  check('status exits 1 when something is missing, and names both', r.status === 1 && r.stdout.includes('✓ sh') && r.stdout.includes('✗ nope'), r.stdout + r.stderr);
  const j = run('--dir', real, '--json');
  let parsed = null;
  try {
    parsed = JSON.parse(j.stdout);
  } catch {
    /* checked below */
  }
  check('--json is the status as JSON', parsed && parsed.tools.length === 2 && parsed.tools[1].state === 'missing', j.stdout);
  const i = run('--dir', real, '--install');
  check('--install with no answer installs nothing', !i.stdout.includes('→ echo') && i.stdout.includes('left alone'), i.stdout);
  check('a checkout with no tools.json is refused, exit 2', run('--dir', none).status === 2);
  check('-w and --dir together are refused', run('--dir', real, '-w', 'x').status === 2);
  check('--help exits 0', run('--help').status === 0);
}

/* --------------------------------------------------------------------- done */

assert.ok(ran > 0);
await cleanupTmp(tmp);
console.log(failures ? `\n${failures}/${ran} failed\n` : `\n${ran}/${ran} passed\n`);
process.exit(failures ? 1 : 0);
