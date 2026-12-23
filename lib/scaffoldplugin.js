/**
 * `lib/scaffoldplugin.js` — plugin mode of `b7e-scaffold` (bc-xl7n.356):
 * `b7e-scaffold <ns>-<name> --dir <checkout>` scaffolds a tool for a repo that declares
 * its own tool family in `.beadcause/tools.json`
 * (`{ "namespace": "d5a", "dir": "tools/d5a/bin", "docs": "tools/d5a/README.md" }`).
 *
 * Eight sessions of one such repo each hand-built a `d5a-<x>` tool and its four registrations.
 * `planPlugin` only reads the checkout and returns what to write, so a refusal (exit 2 in
 * the bin file) has changed nothing; `bin/b7e-scaffold` imports it from here and does the writing.
 */
import fs from 'node:fs';
import path from 'node:path';

const PLUGIN_NAME = /^([a-z][a-z0-9]*)-([a-z][a-z0-9]*(-[a-z0-9]+)*)$/;

const SUITES_DICT = /^SUITES\s*=\s*\{\n([\s\S]*?)^\}/m;
const SUITE_KEY = /^\s*"([^"]+)"\s*:/;

/** The keys of the SUITES dict in a check script, or null when it has none. */
export function suiteKeys(text) {
  const m = SUITES_DICT.exec(text);
  if (!m) return null;
  return m[1].split('\n').map((l) => SUITE_KEY.exec(l)).filter(Boolean).map((k) => k[1]);
}

/** Insert `"<tool>": "<suite>",` into the SUITES dict of a check script, in sorted position. */
export function insertSuite(text, tool, suite) {
  const m = SUITES_DICT.exec(text);
  if (!m) return null;
  const bodyStart = m.index + m[0].indexOf('{\n') + 2;
  const lines = m[1].split('\n'); // last element is '' (after the final newline)
  let at = lines.findIndex((l) => {
    const k = SUITE_KEY.exec(l);
    return k && k[1] > tool;
  });
  if (at < 0) at = lines.length - 1;
  // An entry written without its trailing comma (legal for the last one) would run into ours.
  for (let i = at - 1; i >= 0; i -= 1) {
    if (!lines[i].trim() || /^\s*#/.test(lines[i])) continue;
    if (SUITE_KEY.test(lines[i]) && !/,\s*$/.test(lines[i])) lines[i] = `${lines[i].replace(/\s+$/, '')},`;
    break;
  }
  lines.splice(at, 0, `    "${tool}": "${suite}",`);
  return text.slice(0, bodyStart) + lines.join('\n') + text.slice(bodyStart + m[1].length);
}

/**
 * What a plugin-mode scaffold would do: `{ error }` (nothing written), or
 * `{ writes: [{ path, content, mode? }], edits: [{ path, content }] }` with absolute paths.
 */
export function planPlugin(name, checkout, { pythonLib = false } = {}) {
  const root = path.resolve(checkout);
  const decl = path.join(root, '.beadcause', 'tools.json');
  let cfg;
  try {
    cfg = JSON.parse(fs.readFileSync(decl, 'utf8'));
  } catch (err) {
    return { error: `${decl} is missing or not JSON (${err.code || err.message}) — plugin mode needs the repo to declare its tools there` };
  }
  if (!cfg || typeof cfg.namespace !== 'string' || typeof cfg.dir !== 'string') {
    return { error: `${decl} has no "namespace" and "dir"` };
  }
  const ns = cfg.namespace;
  const m = PLUGIN_NAME.exec(name || '');
  if (!m) return { error: `"${name}" doesn't look like <ns>-<name> (lowercase, hyphen-separated)` };
  if (m[1] !== ns) return { error: `"${name}" is not in this repo's namespace "${ns}" (${decl}) — expected ${ns}-<name>` };

  const binDir = path.join(root, cfg.dir);
  const binFile = path.join(binDir, name);
  const testDir = path.join(path.dirname(binDir), 'test');
  const suite = `${ns}${m[2].replace(/-/g, '')}.mjs`;
  const testFile = path.join(testDir, suite);
  const checkFile = path.join(root, 'scripts', `check_${ns}_tools.py`);
  const docsFile = cfg.docs ? path.join(root, cfg.docs) : null;
  const pyName = `${m[2].replace(/-/g, '_')}.py`;
  const pyFile = path.join(path.dirname(binDir), 'lib', pyName);
  const rootLib = path.join(path.dirname(binDir), 'lib', 'root.js');

  for (const f of [binFile, testFile, ...(pythonLib ? [pyFile] : [])]) {
    if (fs.existsSync(f)) return { error: `${path.relative(root, f)} already exists — nothing was changed` };
  }
  if (!fs.existsSync(binDir)) return { error: `${cfg.dir} does not exist in ${root}` };
  if (!fs.existsSync(rootLib)) {
    return { error: `${path.relative(root, rootLib)} is missing — the generated tool imports resolveRoot from it; nothing was changed` };
  }
  if (!fs.existsSync(checkFile)) return { error: `scripts/check_${ns}_tools.py is missing — nowhere to register the suite` };
  const checkText = fs.readFileSync(checkFile, 'utf8');
  if ((suiteKeys(checkText) || []).includes(name)) return { error: `${name} is already in scripts/check_${ns}_tools.py SUITES — nothing was changed` };
  const newCheck = insertSuite(checkText, name, suite);
  if (newCheck === null) return { error: `scripts/check_${ns}_tools.py has no SUITES = { … } dict to add to` };
  let newDocs = null;
  if (docsFile) {
    if (!fs.existsSync(docsFile)) return { error: `${cfg.docs} (the declared docs file) does not exist` };
    const d = fs.readFileSync(docsFile, 'utf8');
    if (d.includes(`### \`${name}\``)) return { error: `${cfg.docs} already has a section for ${name} — nothing was changed` };
    newDocs = `${d.replace(/\n*$/, '\n')}\n### \`${name}\`\n\nTODO: what ${name} answers, its flags and exit codes, and the sessions that each did it by hand. Suite \`test/${suite}\`.\n`;
  }

  const writes = [
    { path: binFile, content: pluginBin(name, { pythonLib, pyName }), mode: 0o755 },
    { path: testFile, content: pluginTest(name) },
  ];
  if (pythonLib) writes.push({ path: pyFile, content: pluginPy(name) });
  const edits = [{ path: checkFile, content: newCheck }];
  if (newDocs !== null) edits.push({ path: docsFile, content: newDocs });
  return { writes, edits };
}

function pluginBin(name, { pythonLib, pyName }) {
  const run = pythonLib
    ? `// The engine is lib/${pyName}; this file is argv and exit codes.
const script = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', 'lib', '${pyName}');
if (!fs.existsSync(script)) { console.error('${name}: ' + script + ' is missing'); process.exit(5); }
const run = spawnSync('python3', [script, '--root', r.root, ...pass], { cwd: r.root, stdio: 'inherit' });
process.exit(run.error ? 5 : run.status);
`
    : `// TODO: the tool's own work, reading from r.root.
console.log('${name}: not implemented yet (root ' + r.root + ')');
process.exit(0);
`;
  return `#!/usr/bin/env node
/**
 * TODO: one clause — what ${name} answers and what sessions did by hand before it.
 *
 *   ${name} TODO
 *   ${name} … --dir <root>          another checkout — how it is tested
 *
 * Exit: 0 ok, 2 bad usage, 4 unknown -w${pythonLib ? ', 5 python3 or the engine missing' : ''}.
 *
 * TODO: decide the grant — \`@grant read\` below is right only if this tool never writes;
 * change it to \`@grant write\` or \`@grant excluded\` (with the reason) if it does.
 *
 * @grant read
 */
${pythonLib ? "import { spawnSync } from 'node:child_process';\nimport fs from 'node:fs';\nimport path from 'node:path';\n" : ''}import { resolveRoot } from '../lib/root.js';

const args = process.argv.slice(2);
const pass = [];
let dir = null;
let ws = null;
for (let i = 0; i < args.length; i += 1) {
  const a = args[i];
  if (a === '--help' || a === '-h') {
    console.log('usage: ${name} TODO [--dir <root>]');
    process.exit(0);
  } else if (a === '--dir') dir = args[++i];
  else if (a === '-w') ws = args[++i];
  else pass.push(a);
}
if (dir === undefined || ws === undefined) { console.error('${name}: --dir/-w need a value'); process.exit(2); }

const r = resolveRoot({ dirGiven: dir, wsName: ws });
if (r.error) { console.error(r.error); process.exit(r.code); }
${run}`;
}

function pluginTest(name) {
  return `#!/usr/bin/env node
// ${name} — --help and exit codes. TODO: add cases for what the tool actually answers.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', '${name}');
const run = (a) => spawnSync('node', [BIN, ...a], { encoding: 'utf8' });

let failures = 0; let ran = 0;
function check(label, fn) {
  ran += 1;
  try { fn(); console.log(\`  ok   \${label}\`); } catch (e) { failures += 1; console.error(\`  FAIL \${label}\\n       \${e.message}\`); }
}

check('--help and -h print usage and exit 0', () => {
  for (const f of ['--help', '-h']) {
    const o = run([f]);
    assert.equal(o.status, 0, o.stderr);
    assert.match(o.stdout, /^usage: ${name}/);
  }
});
check('--dir with no value exits 2', () => {
  assert.equal(run(['--dir']).status, 2);
});
check('an unknown -w exits 4', () => {
  assert.equal(run(['-w', 'no-such-workspace']).status, 4);
});

console.log(\`\\n\${ran - failures}/\${ran} ${name} checks passed\`);
process.exit(failures ? 1 : 0);
`;
}

function pluginPy(name) {
  return `#!/usr/bin/env python3
"""${name} engine — TODO. Called by bin/${name} as: python3 <this> --root <checkout> [args]."""
import sys

if __name__ == "__main__":
    print("${name}: not implemented yet", file=sys.stderr)
    sys.exit(0)
`;
}
