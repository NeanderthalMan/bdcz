#!/usr/bin/env node
//
// beadcause's own Semgrep rules and the gate that runs them — `semgrep/`,
// `scripts/semgrep.mjs` (`npm run semgrep`). bc-8d44l.
//
//   node test/semgrep.mjs
//
// The claims:
//
//  1. **Every rule has a positive and a negative fixture.** Each `semgrep/<name>.yml` has a
//     `semgrep/<name>.js` with at least one `// ruleid:` and one `// ok:` line per rule id.
//  2. **Every allowlist entry names a real rule, a real file and that file's line, with a
//     reason.** An excuse with no reason is not an excuse.
//  3. **CI runs it at the pinned version.** test.yml installs exactly SEMGREP_VERSION and
//     runs `npm run semgrep` on every event that runs the suite, not only a narrowed one.
//  4. **The script fails the right way.** With a fake Semgrep: no binary is exit 2, a
//     fixture failure, a finding outside the allowlist, a stale allowlist entry and a rule
//     that timed out are each exit 1; an allowlisted finding and a file Semgrep could only
//     partly parse are not.
//  5. **With the real Semgrep, the rules catch what they were written for** — the
//     hand-quoted `'${tools}'` line lib/dispatch.js carried before this bead — and
//     `--test` fails a fixture whose `ruleid:` no longer fires. Skipped, saying so, on a
//     machine with no Semgrep; CI installs it, so CI never skips this.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanupTmp } from './helpers/tmp.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const RULES = path.join(ROOT, 'semgrep');
const SCRIPT = path.join(ROOT, 'scripts', 'semgrep.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-semgrep-'));
const yellow = (s) => `\x1b[33m${s}\x1b[0m`;

let passed = 0;
const test = (name, fn) => {
  fn();
  passed++;
  console.log(`  ✓ ${name}`);
};

const ruleFiles = fs.readdirSync(RULES).filter((f) => f.endsWith('.yml'));
const idsIn = (yml) => [...fs.readFileSync(path.join(RULES, yml), 'utf8').matchAll(/^\s*- id:\s*(\S+)\s*$/gm)].map((m) => m[1]);
const allIds = ruleFiles.flatMap(idsIn);
const VERSION = /export const SEMGREP_VERSION = '([^']+)'/.exec(fs.readFileSync(SCRIPT, 'utf8'))[1];

// ── 1–3, no Semgrep needed ───────────────────────────────────────────────────────────
test('there are rules, and each rule file has a fixture with a ruleid: and an ok: line per rule', () => {
  assert.ok(allIds.length >= 4, `expected the four rules, found ${allIds.join(', ')}`);
  for (const yml of ruleFiles) {
    const fixture = path.join(RULES, yml.replace(/\.yml$/, '.js'));
    assert.ok(fs.existsSync(fixture), `${yml} has no fixture at ${path.relative(ROOT, fixture)}`);
    const text = fs.readFileSync(fixture, 'utf8');
    for (const id of idsIn(yml)) {
      assert.match(text, new RegExp(`//\\s*ruleid:\\s*${id}\\b`), `${id}: no positive (ruleid:) fixture`);
      assert.match(text, new RegExp(`//\\s*ok:\\s*${id}\\b`), `${id}: no negative (ok:) fixture`);
    }
  }
});

test('every allowlist entry names a real rule, a real file, a line that file has, and a reason', () => {
  const allow = JSON.parse(fs.readFileSync(path.join(RULES, 'allowlist.json'), 'utf8'));
  for (const a of allow) {
    assert.ok(allIds.includes(a.rule), `allowlist names an unknown rule ${a.rule}`);
    const file = path.join(ROOT, a.file);
    assert.ok(fs.existsSync(file), `allowlist names ${a.file}, which does not exist`);
    const lines = fs.readFileSync(file, 'utf8').split('\n').map((l) => l.trim());
    assert.ok(lines.includes(a.line), `${a.file} has no line "${a.line}"`);
    assert.ok(typeof a.reason === 'string' && a.reason.length >= 40, `${a.file} "${a.line}": the reason is missing or too thin to be one`);
  }
});

test('npm run semgrep is the script, and CI installs the pinned Semgrep and runs it unnarrowed', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts.semgrep, 'node scripts/semgrep.mjs');
  const wf = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'test.yml'), 'utf8');
  assert.ok(wf.includes(`semgrep==${VERSION}`), `test.yml does not install semgrep==${VERSION}`);
  const at = wf.indexOf('run: npm run semgrep');
  assert.ok(at > 0, 'test.yml never runs npm run semgrep');
  // Gated on the same `decide` as the suite, and on nothing narrower: a change anywhere in
  // lib/ can add a finding, so this is never left to b7e-affected.
  const gate = wf.slice(wf.lastIndexOf('if:', at), at).trim();
  assert.equal(gate, "if: ${{ !cancelled() && steps.decide.outputs.code == 'true' }}", 'the semgrep step is narrower than the suite');
  // And the install's own pin agrees with the script's.
  assert.equal([...wf.matchAll(/semgrep-(\d+\.\d+\.\d+)/g)].every((m) => m[1] === VERSION), true, 'the venv key names another version');
});

// ── 4, the script against a fake Semgrep ──────────────────────────────────────────────
/**
 * A tree with one rule file, a fixture, one source file and an allowlist — and a fake
 * `semgrep` that answers `--version`, `--test` and the scan from environment variables.
 */
function fakeTree(name, { allow = [], results = [], errors = [], testExit = 0 } = {}) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(path.join(dir, 'semgrep'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'semgrep', 'allowlist.json'), JSON.stringify(allow));
  fs.writeFileSync(path.join(dir, 'lib', 'a.js'), "const one = 1;\nexecSync(`rm ${x}`);\n");
  const fake = path.join(dir, 'fake-semgrep');
  fs.writeFileSync(
    fake,
    `#!/usr/bin/env node
const a = process.argv.slice(2);
if (a[0] === '--version') { console.log(${JSON.stringify(VERSION)}); process.exit(0); }
if (a.includes('--test')) { console.log('fixture result'); process.exit(${testExit}); }
console.log(JSON.stringify({ results: ${JSON.stringify(results)}, errors: ${JSON.stringify(errors)}, paths: { scanned: ['lib/a.js'] } }));
`,
    { mode: 0o755 }
  );
  return { dir, fake };
}
const runScript = (dir, fake) =>
  spawnSync(process.execPath, [SCRIPT, '--root', dir], { encoding: 'utf8', env: { ...process.env, BEADCAUSE_SEMGREP: fake } });
const hit = (rule, line) => ({ check_id: `semgrep.${rule}`, path: 'lib/a.js', start: { line }, extra: { message: 'm' } });

test('no Semgrep at all is exit 2, with the install pointer', () => {
  const r = spawnSync(process.execPath, [SCRIPT, '--root', tmp], {
    encoding: 'utf8',
    env: { ...process.env, BEADCAUSE_SEMGREP: path.join(tmp, 'no-such-semgrep') },
  });
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /docs\/install\.md/);
});

test('a fixture failure is exit 1, before any scan', () => {
  const { dir, fake } = fakeTree('fixture-fails', { testExit: 1 });
  const r = runScript(dir, fake);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /fixtures .* failed/);
});

test('a finding outside the allowlist is exit 1 and names the file, line and rule', () => {
  const { dir, fake } = fakeTree('finding', { results: [hit('shell-unquoted-interpolation', 2)] });
  const r = runScript(dir, fake);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /lib\/a\.js:2 shell-unquoted-interpolation/);
  assert.match(r.stderr, /execSync\(`rm \$\{x\}`\);/);
});

test('the same finding allowlisted by rule, file and line text is exit 0', () => {
  const allow = [{ rule: 'shell-unquoted-interpolation', file: 'lib/a.js', line: 'execSync(`rm ${x}`);', reason: 'r' }];
  const { dir, fake } = fakeTree('allowed', { allow, results: [hit('shell-unquoted-interpolation', 2)] });
  const r = runScript(dir, fake);
  assert.equal(r.status, 0, r.stderr);
});

test('an allowlist entry for a different rule does not excuse the finding', () => {
  const allow = [{ rule: 'markdown-html-unsanitised', file: 'lib/a.js', line: 'execSync(`rm ${x}`);', reason: 'r' }];
  const { dir, fake } = fakeTree('wrong-rule', { allow, results: [hit('shell-unquoted-interpolation', 2)] });
  const r = runScript(dir, fake);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no longer fires/, 'and the unused entry is reported as stale');
});

test('an allowlist entry nothing matches any more is exit 1', () => {
  const allow = [{ rule: 'shell-unquoted-interpolation', file: 'lib/a.js', line: 'execSync(`rm ${x}`);', reason: 'r' }];
  const { dir, fake } = fakeTree('stale', { allow });
  const r = runScript(dir, fake);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no longer fires — remove the entry/);
});

test('a rule that timed out on a file is exit 1 — that file was not checked', () => {
  const errors = [{ type: 'Timeout', level: 'warn', path: 'lib/a.js', rule_id: 'semgrep.shell-unquoted-interpolation', message: 'Timeout' }];
  const { dir, fake } = fakeTree('timeout', { errors });
  const r = runScript(dir, fake);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /scan error — Timeout in lib\/a\.js/);
});

test('a file Semgrep could only partly parse is reported, not failed', () => {
  const errors = [{ type: ['PartialParsing', []], level: 'warn', path: 'lib/a.js', message: 'p' }];
  const { dir, fake } = fakeTree('partial', { errors });
  const r = runScript(dir, fake);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /could only partly parse 1 file\(s\): lib\/a\.js/);
});

// ── 5, the real Semgrep ───────────────────────────────────────────────────────────────
const real = process.env.BEADCAUSE_SEMGREP || 'semgrep';
const probe = spawnSync(real, ['--version'], { encoding: 'utf8' });
if (probe.error || probe.status !== 0) {
  console.log(yellow(`\n  ⊘ the real-Semgrep checks skipped — "${real}" is not runnable here.`));
  console.log(yellow(`    CI installs semgrep==${VERSION} and runs them. Locally: see "Semgrep" in docs/install.md.\n`));
} else {
  /** A copy of the real rules, plus whatever source the case wants scanned. */
  const realTree = (name, files) => {
    const dir = path.join(tmp, name);
    fs.cpSync(RULES, path.join(dir, 'semgrep'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'semgrep', 'allowlist.json'), '[]');
    for (const [f, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      fs.writeFileSync(path.join(dir, f), text);
    }
    return dir;
  };
  const env = { ...process.env, BEADCAUSE_SEMGREP: real };

  test('the hand-quoted dispatch command this bead fixed is caught by the real rules', () => {
    const dir = realTree('dispatch-before', {
      'lib/dispatch.js': [
        "import { spawn } from 'node:child_process';",
        'export function go(promptFile, tools, model, shq, promptArgs, dir) {',
        '  const command =',
        "    `P=\"$(cat '${promptFile}')\"; rm -f '${promptFile}'; ` +",
        "    `exec claude -p --allowedTools '${tools}'${model ? ` --model ${shq(model)}` : ''} ${promptArgs().join(' ')}`;",
        "  return spawn('/bin/zsh', ['-lc', command], { cwd: dir });",
        '}',
        '',
      ].join('\n'),
    });
    const r = spawnSync(process.execPath, [SCRIPT, '--root', dir], { encoding: 'utf8', env });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /lib\/dispatch\.js:6 shell-unquoted-interpolation/);
  });

  test('and the same command with shq passes', () => {
    const dir = realTree('dispatch-after', {
      'lib/dispatch.js': [
        "import { spawn } from 'node:child_process';",
        'export function go(promptFile, tools, model, shq, promptArgs, dir) {',
        '  const command =',
        '    `P="$(cat ${shq(promptFile)})"; rm -f ${shq(promptFile)}; ` +',
        "    `exec claude -p --allowedTools ${shq(tools)}${model ? ` --model ${shq(model)}` : ''} ${promptArgs().join(' ')}`;",
        "  return spawn('/bin/zsh', ['-lc', command], { cwd: dir });",
        '}',
        '',
      ].join('\n'),
    });
    const r = spawnSync(process.execPath, [SCRIPT, '--root', dir], { encoding: 'utf8', env });
    assert.equal(r.status, 0, r.stdout + r.stderr);
  });

  test('--test fails a fixture whose ruleid: line the rule no longer reports', () => {
    const dir = realTree('fixture-lies', {});
    const fixture = path.join(dir, 'semgrep', 'shell.js');
    // Point a positive annotation at a line no rule could fire on.
    const text = fs.readFileSync(fixture, 'utf8').replace("execSync('git log --oneline -1');", "execSync('git log --oneline -1'); // made safe");
    fs.writeFileSync(fixture, text.replace(/\/\/ ok: shell-unquoted-interpolation\n(\s*execSync\('git log --oneline -1'\))/, '// ruleid: shell-unquoted-interpolation\n$1'));
    const r = spawnSync(process.execPath, [SCRIPT, '--root', dir], { encoding: 'utf8', env });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /fixtures .* failed/);
  });
}

await cleanupTmp(tmp);
console.log(`\n\x1b[32m${passed} checks passed\x1b[0m`);
