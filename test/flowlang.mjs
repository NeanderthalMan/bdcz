#!/usr/bin/env node
/**
 * lib/flowlang.js — the flow language's pattern registry, and the header keys
 * `version:` and `uses:`, as lib/relaydefs.js reads them out of `.beadcause/relays.yaml`.
 *
 *     npm test
 *     node test/flowlang.mjs
 *
 * bc-7um40.2. What has to hold:
 *
 * 1. **A file written before the language reads exactly as it did.** No `version:`, no
 *    `uses:`, no `flows:` is version 1 using core, and its relays are the same relays.
 *    test/relaydefs.mjs, test/relay.mjs, test/relaywiring.mjs and test/deptqueue.mjs run
 *    unedited over the same code; this suite only adds the new half.
 * 2. **`relay` is a registered pattern, and a relay under `flows:` is a relay.** It joins
 *    `relays`, so selection and chains read it like any other, and it is refused for the
 *    same reasons with the same sentences.
 * 3. **Every way of naming something that is not there refuses the whole file**, with the
 *    thing named: an unknown pattern, an extension the file did not list, one that is not
 *    installed, one at the wrong major, a version newer than this beadcause.
 * 4. **An extension's pattern validates once it is installed and listed**, including its own
 *    validator and its limits' shape, and a cached read made before the install is not served
 *    after it.
 * 5. **Nothing reserved can be stated or registered.** `packet:` refuses a flow, and a
 *    pattern that lists it cannot be registered at all.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import { chainIn } from '../lib/relay.js';
import { RELAY_DIR, forgetRelayDefs, relayDefFor, relaysIn, replacesConfig } from '../lib/relaydefs.js';
import {
  LANGUAGE_VERSION,
  flowProblem,
  patternFor,
  patternNames,
  readHeader,
  registerExtension,
  registerPattern,
} from '../lib/flowlang.js';
import { cleanupTmp } from './helpers/tmp.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-flowlang-'));

let failures = 0;
let ran = 0;
function check(name, fn) {
  ran += 1;
  try {
    fn();
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures += 1;
    console.error(`  FAIL ${name}`);
    console.error(String(err?.stack || err).split('\n').slice(0, 6).join('\n'));
  }
}

let seq = 0;
/** A checkout whose `.beadcause/relays.yaml` is `body`. */
function checkout(body) {
  seq += 1;
  const dir = path.join(tmp, `repo-${seq}`);
  fs.mkdirSync(path.join(dir, RELAY_DIR), { recursive: true });
  fs.writeFileSync(path.join(dir, RELAY_DIR, 'relays.yaml'), body);
  forgetRelayDefs();
  return dir;
}

const STORY = `
    filer: steward
    departments:
      dept:story:
        lead: author
        members: [author, editor, critic]
        check: [editor, critic]`;

/** A tiny extension, the shape compliance would register. */
const AUDIT = {
  name: 'audit',
  major: 1,
  patterns: [
    {
      name: 'audit.evidence',
      keys: ['controls', 'owner'],
      limits: ['batch'],
      validate: (flow, def) =>
        Array.isArray(def.controls) && def.controls.length ? '' : `flow "${flow}" names no controls`,
    },
  ],
};

console.log('\nflow language — the header');

check('a file with no header is version 1, using core only', () => {
  assert.deepEqual(readHeader({ relays: {} }), { version: LANGUAGE_VERSION, uses: [], problem: '' });
  const read = relaysIn(checkout(`relays:\n  story:${STORY}\n`));
  assert.equal(read.defined, true);
  assert.equal(read.version, 1);
  assert.deepEqual(read.uses, []);
  assert.deepEqual(read.flows, {});
  assert.deepEqual(Object.keys(read.relays), ['story']);
});

check('core may be listed, bare or at its own major, and is never reported as an extension', () => {
  assert.equal(readHeader({ uses: ['core'] }).problem, '');
  assert.equal(readHeader({ uses: ['core@1'] }).problem, '');
  assert.deepEqual(readHeader({ uses: ['core@1'] }).uses, []);
  assert.match(readHeader({ uses: ['core@2'] }).problem, /core is core@1/);
});

check('a version newer than this beadcause refuses the file, and says to update', () => {
  const read = relaysIn(checkout(`version: 2\nrelays:\n  story:${STORY}\n`));
  assert.equal(read.defined, false);
  assert.match(read.problem, /version: 2, and this beadcause reads up to 1/);
  assert.match(readHeader({ version: 0 }).problem, /whole number/);
  assert.match(readHeader({ version: '1' }).problem, /whole number/);
});

check('uses: must be a list of name@major, and an extension with no major is refused', () => {
  assert.match(readHeader({ uses: 'audit@1' }).problem, /not a list/);
  assert.match(readHeader({ uses: ['Audit@1'] }).problem, /is not <name>@<major>/);
  assert.match(readHeader({ uses: ['audit'] }).problem, /names no major version/);
});

check('an extension that is not installed refuses the whole file, by name', () => {
  const read = relaysIn(checkout(`uses: [audit@1]\nrelays:\n  story:${STORY}\n`));
  assert.equal(read.defined, false);
  assert.match(read.problem, /uses: audit@1, which is not installed here/);
});

console.log('\nflow language — relay is the first pattern');

check('relay is registered, and expands with chainIn', () => {
  assert.ok(patternNames().includes('relay'));
  assert.equal(patternFor('relay').expand, chainIn);
});

check('a relay under flows: joins relays, and selection and chains read it like any other', () => {
  const dir = checkout(`flows:\n  story:\n    pattern: relay${STORY.replace(/\n {4}/g, '\n    ')}\n`);
  const read = relaysIn(dir);
  assert.equal(read.defined, true, read.problem);
  assert.deepEqual(Object.keys(read.relays), ['story']);
  assert.equal('pattern' in read.relays.story, false, 'the pattern key is the language, not the relay');
  assert.deepEqual(read.flows, {});
  const bead = { assignee: 'author', labels: ['dept:story'] };
  const { key, def } = relayDefFor({}, 'studio', dir, bead);
  assert.equal(key, 'story');
  assert.deepEqual(
    chainIn(def, 'studio', bead).steps.map((s) => `${s.role}:${s.step}`),
    ['author:draft', 'editor:check', 'critic:check', 'author:revise', 'steward:file'],
  );
});

check('a relay under flows: is refused for the same reasons as one under relays:', () => {
  const read = relaysIn(checkout(`flows:\n  story:\n    pattern: relay\n    deparments: {}\n`));
  assert.equal(read.defined, false);
  assert.match(read.problem, /unknown key "deparments"/);
  const noDept = relaysIn(checkout(`flows:\n  story:\n    pattern: relay\n    filer: steward\n`));
  assert.match(noDept.problem, /relay "story" declares no departments/);
});

check('one name in both relays: and flows: is refused, never one of them quietly winning', () => {
  const read = relaysIn(checkout(`relays:\n  story:${STORY}\nflows:\n  story:\n    pattern: relay${STORY.replace(/\n {4}/g, '\n    ')}\n`));
  assert.equal(read.defined, false);
  assert.match(read.problem, /flow "story" has the same name as a relay under relays:/);
});

check('default: may name a relay declared under flows:, and never a flow of another pattern', () => {
  const ok = relaysIn(checkout(`default: story\nflows:\n  story:\n    pattern: relay${STORY.replace(/\n {4}/g, '\n    ')}\n`));
  assert.equal(ok.defined, true, ok.problem);
  assert.equal(ok.default, 'story');
  const remove = registerExtension(AUDIT);
  try {
    const bad = relaysIn(checkout(`uses: [audit@1]\ndefault: pack\nflows:\n  pack:\n    pattern: audit.evidence\n    controls: [A]\n`));
    assert.equal(bad.defined, false);
    assert.match(bad.problem, /default: names "pack", which is not a relay/);
  } finally {
    remove();
  }
});

console.log('\nflow language — refusals');

check('a flow with no pattern, or one nothing registers, refuses the file', () => {
  assert.match(flowProblem('x', { lead: 'a' }), /names no pattern:/);
  const read = relaysIn(checkout(`flows:\n  x:\n    pattern: pipline\n`));
  assert.equal(read.defined, false);
  assert.match(read.problem, /names pattern "pipline", which nothing registers/);
});

check('an extension pattern the file did not list under uses: is refused, whether or not it is installed', () => {
  assert.match(flowProblem('x', { pattern: 'audit.evidence' }, []), /from audit, which the file does not list/);
  const remove = registerExtension(AUDIT);
  try {
    assert.match(flowProblem('x', { pattern: 'audit.evidence', controls: ['A.8'] }, []), /does not list audit under uses:/);
  } finally {
    remove();
  }
});

check('packet: refuses a flow of any pattern, with the reason', () => {
  assert.match(flowProblem('x', { pattern: 'relay', packet: ['human'] }), /states packet:, which a repo may not set/);
  const read = relaysIn(checkout(`flows:\n  story:\n    pattern: relay\n    packet: [human]${STORY.replace(/\n {4}/g, '\n    ')}\n`));
  assert.equal(read.defined, false);
  assert.match(read.problem, /packet:/);
});

check('a pattern that accepts a reserved key, or misnames itself, cannot be registered', () => {
  assert.throws(() => registerPattern({ name: 'leaky', keys: ['packet'] }), /config's alone/);
  assert.throws(() => registerPattern({ name: 'Bad Name', keys: [] }), /bare lowercase name/);
  assert.throws(() => registerPattern({ name: 'relay', keys: [] }), /already registered/);
  assert.throws(
    () => registerExtension({ name: 'audit', major: 1, patterns: [{ name: 'other.thing', keys: [] }] }),
    /not "audit.<name>"/,
  );
  assert.throws(() => registerExtension({ name: 'core', major: 1 }), /other than "core"/);
  assert.equal(patternFor('other.thing'), null, 'a refused extension registers nothing');
});

console.log('\nflow language — an installed extension');

check('a listed, installed extension pattern validates, with its own validator and its limits', () => {
  const remove = registerExtension(AUDIT);
  try {
    const body = `uses: [audit@1]\nflows:\n  pack:\n    pattern: audit.evidence\n    controls: [A.8.32]\n    batch: 2\n`;
    const read = relaysIn(checkout(body));
    assert.equal(read.defined, true, read.problem);
    assert.deepEqual(read.uses, [{ name: 'audit', major: 1 }]);
    assert.deepEqual(read.flows, { pack: { pattern: 'audit.evidence', controls: ['A.8.32'], batch: 2 } });
    assert.deepEqual(read.relays, {});
    assert.match(flowProblem('pack', { pattern: 'audit.evidence', controls: [] }, read.uses), /names no controls/);
    assert.match(flowProblem('pack', { pattern: 'audit.evidence', controls: ['A'], batch: -1 }, read.uses), /is a limit/);
    assert.match(flowProblem('pack', { pattern: 'audit.evidence', controls: ['A'], owners: 'x' }, read.uses), /unknown key "owners"/);
  } finally {
    remove();
  }
});

check('the wrong major of an installed extension is refused, naming both', () => {
  const remove = registerExtension(AUDIT);
  try {
    assert.match(readHeader({ uses: ['audit@2'] }).problem, /uses: audit@2, and the installed audit is major 1/);
    assert.throws(() => registerExtension(AUDIT), /already installed/);
  } finally {
    remove();
  }
});

check('a read cached before an extension was installed is not served after it', () => {
  const dir = checkout(`uses: [audit@1]\nflows:\n  pack:\n    pattern: audit.evidence\n    controls: [A.8.32]\n`);
  assert.equal(relaysIn(dir).defined, false, 'not installed yet');
  const remove = registerExtension(AUDIT);
  try {
    assert.equal(relaysIn(dir).defined, true, 'installed now, same file, same mtime');
  } finally {
    remove();
  }
  assert.equal(relaysIn(dir).defined, false, 'and refused again once it is gone');
});

check('a selection over a file with only non-relay flows finds no relay, and is not a problem', () => {
  const remove = registerExtension(AUDIT);
  try {
    const dir = checkout(`uses: [audit@1]\nflows:\n  pack:\n    pattern: audit.evidence\n    controls: [A]\n`);
    assert.deepEqual(relayDefFor({}, 'studio', dir, { assignee: 'author' }), { key: null, def: null, problem: null });
  } finally {
    remove();
  }
});

console.log('\nflow language — the #702 review findings (bc-xl7n.414)');

check('a module that imports flowlang.js alone sees relay (bc-xl7n.414.4)', () => {
  // A child process, because this one already imported relaydefs.js at the top; the
  // question is what a process that never does sees.
  const lib = new URL('../lib/flowlang.js', import.meta.url).href;
  const script = `const m = await import(${JSON.stringify(lib)});
    console.log(JSON.stringify({ names: m.patternNames(), problem: m.flowProblem('s', { pattern: 'relay', departments: {} }) }));`;
  const out = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
  assert.equal(out.status, 0, out.stderr);
  const { names, problem } = JSON.parse(out.stdout);
  assert.ok(names.includes('relay'), `registry seen alone: ${names}`);
  assert.equal(problem, 'relay "s" declares no departments', 'and it is the relay validator answering');
});

check('a padded pattern name finds its namespace as well as its spec (bc-xl7n.414.3)', () => {
  const remove = registerExtension(AUDIT);
  try {
    const uses = readHeader({ uses: ['audit@1'] }).uses;
    assert.equal(flowProblem('pack', { pattern: ' audit.evidence', controls: ['A'] }, uses), '');
    assert.equal(flowProblem('pack', { pattern: 'audit.evidence  ', controls: ['A'] }, uses), '');
    assert.match(flowProblem('pack', { pattern: ' audit.evidence', controls: ['A'] }, []), /does not list audit under uses:/);
    const read = relaysIn(checkout(`uses: [audit@1]\nflows:\n  pack:\n    pattern: " audit.evidence"\n    controls: [A]\n`));
    assert.equal(read.defined, true, read.problem);
    assert.equal(read.flows.pack.pattern, 'audit.evidence');
  } finally {
    remove();
  }
});

check('a flow named __proto__ or constructor is kept as a real key (bc-xl7n.414.2)', () => {
  for (const name of ['__proto__', 'constructor']) {
    const dir = checkout(`flows:\n  ${name}:\n    pattern: relay${STORY.replace(/\n {4}/g, '\n    ')}\n`);
    const read = relaysIn(dir);
    assert.equal(read.defined, true, read.problem);
    assert.deepEqual(Object.keys(read.relays), [name], `${name} kept its key`);
    assert.equal(Object.getPrototypeOf(read.relays), Object.prototype, `${name} did not become the map's prototype`);
    assert.equal(read.relays.filer, undefined, 'nothing of the body is inherited by the map');
    assert.equal(read.relays[name].filer, 'steward');
    const { key, def } = relayDefFor({}, 'studio', dir, { labels: ['dept:story'] });
    assert.equal(key, name);
    assert.equal(def.filer, 'steward');
  }
  const remove = registerExtension(AUDIT);
  try {
    const read = relaysIn(checkout(`uses: [audit@1]\nflows:\n  __proto__:\n    pattern: audit.evidence\n    controls: [A]\n`));
    assert.equal(read.defined, true, read.problem);
    assert.deepEqual(Object.keys(read.flows), ['__proto__']);
    assert.equal(read.flows.controls, undefined, 'nothing inherited by the flows map either');
  } finally {
    remove();
  }
});

check('a file that says nothing about relays leaves the config relay in force (bc-xl7n.414.1)', () => {
  const cfg = {
    relays: {
      studio: {
        filer: 'archivist',
        departments: { 'dept:story': { lead: 'author', members: ['author', 'editor'], check: ['editor'] } },
      },
    },
  };
  const bead = { assignee: 'author', labels: ['dept:story'] };
  const remove = registerExtension(AUDIT);
  try {
    const bodies = [
      `uses: [audit@1]\nflows:\n  pack:\n    pattern: audit.evidence\n    controls: [A]\n`,
      'version: 1\n',
      'uses: [audit@1]\n',
      'flows: {}\n',
    ];
    for (const body of bodies) {
      const dir = checkout(body);
      assert.equal(relaysIn(dir).defined, true, body);
      assert.equal(replacesConfig(relaysIn(dir)), false, body);
      const { key, def, problem } = relayDefFor(cfg, 'studio', dir, bead);
      assert.equal(problem, null, body);
      assert.equal(key, null, body);
      assert.equal(def?.filer, 'archivist', `the config relay still runs under: ${JSON.stringify(body)}`);
    }
  } finally {
    remove();
  }
  // And the off switches stay off switches, with the same non-empty cfg.
  for (const body of ['relays: {}\n', 'relays:\n', '\n# nothing here yet\n', 'version: 1\nrelays: {}\n']) {
    const dir = checkout(body);
    assert.equal(replacesConfig(relaysIn(dir)), true, body);
    assert.deepEqual(relayDefFor(cfg, 'studio', dir, bead), { key: null, def: null, problem: null }, body);
  }
});

await cleanupTmp(tmp);

console.log(`\n${ran - failures}/${ran} checks passed\n`);
process.exit(failures ? 1 : 0);
