#!/usr/bin/env node
/**
 * `scripts/bd-create-claim-nudge.sh` — after a `bd create` that printed ids, the session is
 * told to claim the ones it will work itself, with this checkout's bin/claim.js (bc-tnd4y.1).
 *
 *     npm test
 *     node test/claimnudge.mjs
 *
 * A PostToolUse hook on every Bash call, so the quiet cases matter as much as the nudge:
 * a command that is not a create, a create that printed no id (`--help`, a failure), and
 * the words merely sitting in a heredoc all say nothing. The ids are read from all three
 * shapes bd prints — the default sentence, `--silent`'s bare ids and `--json`.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fs.realpathSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
const SCRIPT = path.join(ROOT, 'scripts', 'bd-create-claim-nudge.sh');

/**
 * The env every case runs under unless it brings its own: an empty config dir and a bd that
 * answers nothing, so no case reads this machine's config or touches its live tracker
 * (review of #788).
 */
const HERMETIC = fs.mkdtempSync(path.join(os.tmpdir(), 'claimnudge-none-'));
fs.mkdirSync(path.join(HERMETIC, 'conf'));
fs.writeFileSync(path.join(HERMETIC, 'bd'), '#!/usr/bin/env bash\nexit 1\n', { mode: 0o755 });
const BARE_ENV = { ...process.env, PATH: `${HERMETIC}:${process.env.PATH}`, BEADCAUSE_CONFIG_DIR: path.join(HERMETIC, 'conf') };
process.on('exit', () => fs.rmSync(HERMETIC, { recursive: true, force: true }));

/** The context the hook injects for one Bash call, or '' when it stays quiet. */
function nudge(command, stdout, { key = 'stdout', env = BARE_ENV } = {}) {
  const input = JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command }, tool_response: { [key]: stdout } });
  const r = spawnSync('bash', [SCRIPT], { input, encoding: 'utf8', timeout: 20000, env });
  assert.equal(r.status, 0, r.stderr);
  if (!r.stdout.trim()) return '';
  const out = JSON.parse(r.stdout);
  assert.equal(out.hookSpecificOutput.hookEventName, 'PostToolUse');
  return out.hookSpecificOutput.additionalContext;
}

let n = 0;
const check = (name, fn) => {
  fn();
  n += 1;
  console.log(`  ok   ${name}`);
};

check('the default output: names the id and the claim command in this checkout', () => {
  const msg = nudge('bd create --title "x" -t task', '✓ Created issue: bc-ab12 — x\n  Priority: P2\n');
  assert.match(msg, /Beads just created: bc-ab12\./);
  assert.ok(msg.includes(`node "${path.join(ROOT, 'bin', 'claim.js')}" <id>`), msg);
  assert.match(msg, /exit 3 means another live session already has it/);
  assert.ok(!/\.claude\/bd-create-mine/.test(msg), 'no pointer to a hand-made helper that only one Mac has');
});

check('--silent and --json shapes, a child id, and several at once', () => {
  assert.match(nudge('bd create --silent -t x', 'bc-ab12\nbc-ab12.3\n'), /Beads just created: bc-ab12 bc-ab12\.3\./);
  assert.match(nudge('bd create --json -t x', '{\n  "id": "al-uv1.36",\n  "title": "x"\n}\n'), /Beads just created: al-uv1\.36\./);
  // bd q prints only the bare id (`bd q --help`: "outputs only the issue ID").
  assert.match(nudge('bd q "Fix login"', 'cl-9z\n'), /Beads just created: cl-9z\./, 'bd q, its real output');
  assert.match(nudge('bd q "x" --parent=cl-9z', 'cl-9z.1\n', { key: 'output' }), /Beads just created: cl-9z\.1\./, 'bd q child, and the output field');
});

check('quiet: not a create, no id printed, or the words in a heredoc', () => {
  assert.equal(nudge('bd list --status open', 'bc-ab12\n'), '');
  assert.equal(nudge('bd create --help', 'Create a new issue\n\nUsage:\n  bd create [title] [flags]\n'), '');
  assert.equal(nudge('bd create -t x', 'Error: title required\n'), '');
  assert.equal(nudge("cat <<'EOF'\nrun bd create later\nEOF", 'run bd create later\n'), '');
  assert.equal(nudge('ls', ''), '');
});

check('the bare-id shape is read only after --silent: a compound command does not nudge to claim a branch', () => {
  assert.equal(nudge('bd create -t x --title y; git branch --show-current', 'Error: title required\nworktree-abc\n'), '');
  const msg = nudge('bd create --title y -t task; git branch --show-current', '✓ Created issue: bc-ab12 — y\nworktree-abc\n');
  assert.match(msg, /Beads just created: bc-ab12\./);
  assert.ok(!msg.includes('worktree-abc'), msg);
});

check('fast path: a Bash call that is not a create never starts jq', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claimnudge-'));
  try {
    const marker = path.join(dir, 'jq-ran');
    const realJq = spawnSync('bash', ['-c', 'command -v jq'], { encoding: 'utf8' }).stdout.trim();
    assert.ok(realJq, 'jq is on PATH');
    fs.writeFileSync(path.join(dir, 'jq'), `#!/usr/bin/env bash\necho >> "${marker}"\nexec "${realJq}" "$@"\n`, { mode: 0o755 });
    const env = { ...process.env, PATH: `${dir}:${process.env.PATH}` };
    assert.equal(nudge('git status', 'On branch worktree-abc\n', { env }), '');
    assert.equal(nudge('ls -la', 'bc-ab12\n', { env }), '');
    assert.ok(!fs.existsSync(marker), 'jq was started for a call that is not bd create');
    assert.match(nudge('bd create -t x', 'Created issue: bc-ab12\n', { env }), /bc-ab12/);
    assert.ok(fs.existsSync(marker), 'the stub jq is the one the hook would run');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * bc-tnd4y.49: the hook reads the new beads back (one `bd show`) and says when one has no
 * acceptance in a workspace under the acceptance hold, or carries labels it inherited
 * from its parent. A stub bd answers `where` and `show`; a temp config dir holds the
 * workspace and the hold.
 */
function fixture({ rows, hold = true, holdOff = false }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claimnudge-bd-'));
  const ws = path.join(dir, 'beads', 'acme', '.beads');
  fs.mkdirSync(ws, { recursive: true });
  const conf = path.join(dir, 'conf');
  fs.mkdirSync(conf);
  fs.writeFileSync(path.join(dir, 'rows.json'), JSON.stringify(rows));
  fs.writeFileSync(
    path.join(dir, 'bd'),
    `#!/usr/bin/env bash\ncase "$1" in\n  where) printf '{"path":"%s"}\\n' "${ws}" ;;\n  show) cat "${path.join(dir, 'rows.json')}" ;;\n  *) exit 1 ;;\nesac\n`,
    { mode: 0o755 }
  );
  fs.writeFileSync(
    path.join(conf, 'config.json'),
    JSON.stringify({ workspaces: [{ name: 'acme', dir: ws }], ...(holdOff ? { advocates: { acceptanceHold: false } } : {}) })
  );
  fs.writeFileSync(path.join(conf, 'acceptance-hold.json'), JSON.stringify({ since: hold ? { acme: '2026-12-01T00:00:00Z' } : {}, lastCardAt: {} }));
  const env = { ...process.env, PATH: `${dir}:${process.env.PATH}`, BEADCAUSE_CONFIG_DIR: conf };
  return { dir, env, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

check('no acceptance under the hold: says the advocate will withhold it, and how to fix it', () => {
  const f = fixture({ rows: [{ id: 'ac-1', issue_type: 'task', labels: [] }] });
  try {
    const msg = nudge('bd create --title x -t task', 'Created issue: ac-1\n', { env: f.env });
    assert.match(msg, /Beads just created: ac-1\./, 'the claim nudge is still there');
    assert.match(msg, /ac-1 has no acceptance criteria, and this workspace is under the acceptance hold: the advocate will WITHHOLD it/);
    assert.ok(msg.includes('bd update <id> --acceptance "…"'), msg);
  } finally {
    f.done();
  }
});

check('no acceptance, but no hold (unstamped, or switched off), or exempt: no acceptance line', () => {
  for (const opts of [{ hold: false }, { holdOff: true }]) {
    const f = fixture({ rows: [{ id: 'ac-1', issue_type: 'task', labels: [] }], ...opts });
    try {
      assert.ok(!/acceptance criteria/.test(nudge('bd create -t task --title x', 'Created issue: ac-1\n', { env: f.env })), JSON.stringify(opts));
    } finally {
      f.done();
    }
  }
  const f = fixture({ rows: [{ id: 'ac-1', issue_type: 'epic', labels: [] }, { id: 'ac-2', issue_type: 'task', labels: ['ship'] }] });
  try {
    assert.ok(!/acceptance criteria/.test(nudge('bd create -t epic --title x', 'Created issue: ac-1\nCreated issue: ac-2\n', { env: f.env })));
  } finally {
    f.done();
  }
});

check('bd create --parent that inherited the parent’s markers: names them and the remove command', () => {
  const labels = ['held:20261220T010101Z:a@b', 'dispatched:20261220', 'planned', 'promoted', 'ran:x', 'advocate-assigned', 'container', 'topic'];
  const f = fixture({ rows: [{ id: 'ac-9.3', parent: 'ac-9', issue_type: 'task', acceptance_criteria: 'it works', labels }] });
  try {
    const msg = nudge('bd create --parent ac-9 --title x -t task --acceptance "it works"', 'Created issue: ac-9.3\n', { env: f.env });
    assert.match(msg, /ac-9\.3 inherited its parent's labels held:20261220T010101Z:a@b, dispatched:20261220, planned, promoted, ran:x, advocate-assigned, container\./);
    assert.ok(msg.includes('bd update ac-9.3 --remove-label held:20261220T010101Z:a@b --remove-label dispatched:20261220 --remove-label planned'), msg);
    assert.ok(!msg.includes('--remove-label topic'), 'a topical label is left alone');
    assert.match(msg, /Pass --no-inherit-labels to the next bd create --parent/);
    assert.ok(!/acceptance criteria/.test(msg), 'it has acceptance');
  } finally {
    f.done();
  }
});

check('--acceptance and --no-inherit-labels: neither line, only the claim nudge', () => {
  const f = fixture({ rows: [{ id: 'ac-9.4', parent: 'ac-9', issue_type: 'task', acceptance_criteria: 'done when x', labels: ['agent-filed'] }] });
  try {
    const msg = nudge('bd create --parent ac-9 --no-inherit-labels --acceptance "done when x" --title x', 'Created issue: ac-9.4\n', { env: f.env });
    assert.match(msg, /Beads just created: ac-9\.4\./);
    assert.ok(!/acceptance criteria|inherited/.test(msg), msg);
  } finally {
    f.done();
  }
});

check('a bead the session claims itself: the acceptance line is a note, and its own worked-by is not flagged', () => {
  const f = fixture({ rows: [{ id: 'ac-9.5', parent: 'ac-9', issue_type: 'task', labels: ['worked-by:123@host'] }] });
  try {
    const msg = nudge('bd create --parent ac-9 --no-inherit-labels --title x --silent && beadcause-claim ac-9.5', 'ac-9.5\n', { env: f.env });
    assert.match(msg, /Note: ac-9\.5 has no acceptance criteria/);
    assert.match(msg, /Claimed, it is not waiting on the advocate/);
    assert.ok(!/WITHHOLD/.test(msg), msg);
    assert.ok(!/inherited/.test(msg), msg);
  } finally {
    f.done();
  }
});

check('a label the command spelled out is meant, not inherited', () => {
  const f = fixture({ rows: [{ id: 'ac-9.6', parent: 'ac-9', issue_type: 'task', acceptance_criteria: 'y', labels: ['human'] }] });
  try {
    assert.ok(!/inherited/.test(nudge('bd create --parent ac-9 --labels human --title x', 'Created issue: ac-9.6\n', { env: f.env })));
  } finally {
    f.done();
  }
});

check('only beads this command created are judged, not every id the output printed (review of #788)', () => {
  // `bd create --json && bd show <existing> --json`: the existing bead is a dotted id with
  // held: and worked-by:, created long ago. Telling the session to strip those would undo
  // another session's claim.
  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const old = { id: 'ac-7.2', parent: 'ac-7', issue_type: 'task', created_at: '2026-01-01T00:00:00Z', labels: ['held:20261220T010101Z:a@b', 'worked-by:99@other'] };
  const fresh = { id: 'ac-7.3', parent: 'ac-7', issue_type: 'task', created_at: now, labels: ['held:20261220T010101Z:a@b'] };
  const f = fixture({ rows: [fresh, old] });
  try {
    const out = `{\n  "id": "ac-7.3",\n  "title": "x"\n}\n[{\n  "id": "ac-7.2",\n  "title": "y"\n}]\n`;
    const msg = nudge('bd create --parent ac-7 --json --title x && bd show ac-7.2 --json', out, { env: f.env });
    assert.match(msg, /ac-7\.3 inherited its parent's labels held:20261220T010101Z:a@b\./, 'a JSON create made just now is still judged');
    assert.match(msg, /^ac-7\.3 has no acceptance criteria/m);
    assert.ok(!msg.includes('bd update ac-7.2'), msg);
    assert.ok(!/ac-7\.2[^\n]*(inherited|acceptance criteria)/.test(msg), msg);
  } finally {
    f.done();
  }
  // A `Created issue:` id is new whatever its timestamp says (bd's clock, a missing field).
  const g = fixture({ rows: [{ id: 'ac-8.1', parent: 'ac-8', issue_type: 'task', acceptance_criteria: 'y', labels: ['planned'] }, old] });
  try {
    const msg = nudge('bd create --parent ac-8 --title x && bd show ac-7.2 --json', 'Created issue: ac-8.1\n[{"id": "ac-7.2"}]\n', { env: g.env });
    assert.match(msg, /ac-8\.1 inherited its parent's labels planned\./);
    assert.ok(!msg.includes('bd update ac-7.2'), msg);
  } finally {
    g.done();
  }
});

check('a title decides neither the claim nor a spelled-out label: only beadcause-claim and -l/--labels do (review of #788)', () => {
  const f = fixture({ rows: [{ id: 'ac-5.1', parent: 'ac-5', issue_type: 'task', labels: ['worked-by:1@other', 'planned', 'human'] }] });
  try {
    const msg = nudge('bd create --parent ac-5 --title "claim nudge: planned human work"', 'Created issue: ac-5.1\n', { env: f.env });
    assert.match(msg, /the advocate will WITHHOLD it/, 'a title saying claim is not a claim');
    assert.match(msg, /ac-5\.1 inherited its parent's labels worked-by:1@other, planned, human\./);
    const meant = nudge('bd create --parent ac-5 --title x -l "planned, human" && node bin/claim.js ac-5.1', 'Created issue: ac-5.1\n', { env: f.env });
    assert.match(meant, /Note: ac-5\.1 has no acceptance criteria/, 'claim.js run is a claim');
    assert.ok(!/inherited/.test(meant), meant);
  } finally {
    f.done();
  }
});

check('a bd that hangs costs the extra lines, not the claim nudge (review of #788)', () => {
  const f = fixture({ rows: [] });
  try {
    fs.writeFileSync(path.join(f.dir, 'bd'), '#!/usr/bin/env bash\nsleep 30\n', { mode: 0o755 });
    const t0 = Date.now();
    const msg = nudge('bd create --title x', 'Created issue: ac-1\n', { env: f.env });
    assert.match(msg, /Beads just created: ac-1\./);
    assert.ok(Date.now() - t0 < 9000, `took ${Date.now() - t0}ms, past the hook's 10s`);
  } finally {
    f.done();
  }
});

check('bd failing or answering garbage: the claim nudge alone, exit 0', () => {
  const f = fixture({ rows: [] });
  try {
    fs.writeFileSync(path.join(f.dir, 'bd'), '#!/usr/bin/env bash\necho not json\nexit 1\n', { mode: 0o755 });
    const msg = nudge('bd create --title x', 'Created issue: ac-1\n', { env: f.env });
    assert.match(msg, /Beads just created: ac-1\./);
    assert.ok(!/acceptance criteria|inherited/.test(msg), msg);
  } finally {
    f.done();
  }
});

check('fails open on a payload that is not JSON', () => {
  const r = spawnSync('bash', [SCRIPT], { input: 'not json bd create', encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
});

console.log(`\nclaimnudge: ${n} passed`);
