#!/usr/bin/env node
/**
 * An open merge-bead is not ready work for a worker (bc-xl7n.308).
 *
 *     node test/readymergequeue.mjs
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const { Bd } = await import(path.join(ROOT, 'lib', 'bd.js'));

const row = (id, extra = {}) => ({ id, status: 'open', labels: [], ...extra });
const bd = new Bd({ bin: 'bd', actor: 'test' });
let asked = null;
bd.json = async (_ws, args) => {
  asked = args;
  return [
    row('bc-real'),
    row('bc-ship', { labels: ['ship'] }),
    row('mp-label', { labels: ['merge-queue'] }),
    row('mp-assignee', { assignee: 'merge-advocate' }),
  ];
};
const rows = await bd.ready('ws');
assert.deepEqual(rows.map((r) => r.id), ['bc-real'], 'merge-beads leaked into ready()');
assert.ok(asked.includes('merge-queue'), '--exclude-label merge-queue never reached bd');
console.log('ok readymergequeue');
