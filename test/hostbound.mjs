import assert from 'node:assert/strict';
import { isHostBoundElsewhere, isHostBoundHere, hostsOf, applyHostTags } from '../lib/hostbound.js';
import { machineHandle } from '../lib/lease.js';
const row = (...labels) => ({ labels });
const mac = { platform: 'darwin', env: {}, host: 'adams-mbp' };
const studio = { platform: 'linux', env: {}, host: 'studio' };
assert.deepEqual(hostsOf(row('x', 'host:Mac')), ['mac']);
assert.equal(isHostBoundElsewhere(row('x'), studio), false, 'unlabelled runs anywhere');
assert.equal(isHostBoundElsewhere(row('host:mac'), studio), true);
assert.equal(isHostBoundElsewhere(row('host:mac'), mac), false);
assert.equal(isHostBoundElsewhere(row('host:studio'), studio), false);
assert.equal(isHostBoundElsewhere(row('host:mac', 'host:linux'), studio), false, 'any listed host');
assert.equal(isHostBoundElsewhere(row('host:gpu'), { ...studio, env: { BEADCAUSE_HOST_TAGS: 'gpu' } }), false);
// bc-ue0c3: the other half, which a host-only advocate queues — unlabelled is never here.
assert.equal(isHostBoundHere(row('x'), mac), false, 'ordinary work is the primary daemon\'s');
assert.equal(isHostBoundHere(row('host:mac'), mac), true);
assert.equal(isHostBoundHere(row('host:mac'), studio), false);
assert.equal(isHostBoundHere(row('host:gpu'), mac), false, 'a Mac without the tag');
assert.equal(isHostBoundHere(row('host:gpu'), { ...mac, env: { BEADCAUSE_HOST_TAGS: 'gpu' } }), true);
// `hostTags` in config.json, merged into the environment rather than replacing it.
const env = { BEADCAUSE_HOST_TAGS: 'big' };
assert.deepEqual(applyHostTags({ hostTags: ['GPU', 'big'] }, env), ['big', 'gpu']);
assert.equal(env.BEADCAUSE_HOST_TAGS, 'big,gpu');
const bare = {};
assert.deepEqual(applyHostTags({}, bare), []);
assert.equal('BEADCAUSE_HOST_TAGS' in bare, false, 'nothing configured writes nothing');
assert.deepEqual(applyHostTags({ hostTags: 'gpu, x' }, bare), ['gpu', 'x'], 'a comma string too');
// The lease handle that tells two Macs of one person apart.
assert.equal(machineHandle('Adam@Example.com', 'M4'), 'adam@example.com/m4');
assert.equal(machineHandle(null, 'neo'), 'neo', 'no me still leases, under the host');
assert.equal(machineHandle('adam@example.com', ''), 'adam@example.com');
console.log('hostbound ok');
