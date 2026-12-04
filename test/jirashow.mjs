#!/usr/bin/env node
// b7e-jira (cl-g69e.1): the live JIRA ticket behind a bead, read-only.
//
//   npm test
//   node test/jirashow.mjs
//
// No network: JIRA is a fake `fetchImpl`. Proves the four things the four hand-rolled
// fetches got different answers on — lists and tables survive, the last description edit
// is found, a Done ticket is shown as Done, and nothing here can write.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { cleanupTmp } from './helpers/tmp.mjs';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-jirashow-'));
process.env.BEADCAUSE_CONFIG_DIR = path.join(tmp, 'config');
fs.mkdirSync(process.env.BEADCAUSE_CONFIG_DIR, { recursive: true });
delete process.env.JIRA_API_TOKEN;

const jira = await import('../lib/jira.js');
const { keyOfBead, isJiraKey, adfMarkdown, historyOf, lastDescriptionEdit, fetchTicket, render } = await import('../lib/jirashow.js');

let failures = 0;
const check = (name, fn) => {
  try {
    fn();
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  FAIL ${name}\n       ${String(err.message).split('\n').slice(0, 6).join('\n       ')}`);
  }
};

const t = (text, marks) => ({ type: 'text', text, ...(marks ? { marks } : {}) });
const p = (...c) => ({ type: 'paragraph', content: c });
const cell = (type, s) => ({ type, content: [p(t(s))] });

console.log('\nwhich ticket a bead mirrors');
check('external_ref jira-KEY', () => assert.equal(keyOfBead({ external_ref: 'jira-HEALTH-20' }), 'HEALTH-20'));
check('external_ref browse URL', () => assert.equal(keyOfBead({ external_ref: 'https://x.atlassian.net/browse/HEALTH-351' }), 'HEALTH-351'));
check('metadata.source_system', () => assert.equal(keyOfBead({ metadata: { source_system: 'jira:HEALTH:HEALTH-2' } }), 'HEALTH-2'));
check('a leading key in the title', () => assert.equal(keyOfBead({ title: 'JIRA-7031 — V3 audit' }), 'JIRA-7031'));
check('a bead that mirrors nothing is null', () => assert.equal(keyOfBead({ title: 'fix the thing' }), null));
check('isJiraKey is strict', () => assert.ok(isJiraKey('HEALTH-2') && !isJiraKey('cl-z05y')));

console.log('\nADF to markdown keeps what the import stripped');
const doc = {
  type: 'doc',
  content: [
    { type: 'heading', attrs: { level: 2 }, content: [t('What to do')] },
    { type: 'bulletList', content: [{ type: 'listItem', content: [p(t('Check '), t('contracts', [{ type: 'strong' }]))] }, { type: 'listItem', content: [p(t('Write promises'))] }] },
    { type: 'orderedList', content: [{ type: 'listItem', content: [p(t('first'))] }] },
    { type: 'table', content: [{ type: 'tableRow', content: [cell('tableHeader', 'Metric'), cell('tableHeader', 'Target')] }, { type: 'tableRow', content: [cell('tableCell', 'Uptime'), cell('tableCell', '99.5%')] }] },
    { type: 'weirdMacro', content: [p(t('still readable'))] },
  ],
};
const md = adfMarkdown(doc);
check('headings, bullets, bold', () => assert.match(md, /## What to do\n\n- Check \*\*contracts\*\*\n- Write promises/));
check('ordered lists', () => assert.match(md, /1\. first/));
check('tables become a markdown table', () => assert.match(md, /\| Metric \| Target \|\n\| --- \| --- \|\n\| Uptime \| 99\.5% \|/));
check('an unknown node costs its wrapper, not its words', () => assert.match(md, /still readable/));
check('never throws on junk', () => assert.equal(typeof adfMarkdown({ type: 'doc', content: [null, 3] }), 'string'));

console.log('\nthe report');
const issue = {
  key: 'HEALTH-351',
  fields: {
    summary: 'SOC 2 promises',
    issuetype: { name: 'Sub-task' },
    status: { name: '5: Done', statusCategory: { key: 'done', name: 'Done' } },
    resolution: null,
    assignee: { displayName: 'Adam Morgan' },
    reporter: { displayName: 'Adam Morgan' },
    created: '2026-09-15T10:00:00.000+0000',
    updated: '2026-11-19T10:00:00.000+0000',
    description: doc,
    comment: {
      comments: [
        { created: '2026-11-01T10:00:00.000+0000', author: { displayName: 'Old Author' }, body: doc },
        { created: '2026-11-18T10:00:00.000+0000', author: { displayName: 'Ian McLeod' }, body: { type: 'doc', content: [p(t('disposal clauses promised'))] } },
      ],
    },
  },
  changelog: {
    total: 3,
    histories: [
      { created: '2026-10-19T10:00:00.000+0000', author: { displayName: 'Ian McLeod' }, items: [{ field: 'description', fromString: 'a', toString: 'b' }] },
      { created: '2026-09-20T10:00:00.000+0000', author: { displayName: 'Adam Morgan' }, items: [{ field: 'status', fromString: '0: New', toString: '2B: In progress' }] },
      { created: '2026-11-19T10:00:00.000+0000', author: { displayName: 'Adam Morgan' }, items: [{ field: 'status', fromString: '3G: Prod QA', toString: '5: Done' }] },
    ],
  },
};
check('history is oldest-first and the last description edit is found', () => {
  const h = historyOf(issue.changelog);
  assert.equal(h[0].field, 'status');
  assert.equal(lastDescriptionEdit(h).who, 'Ian McLeod');
});
const out = render({ key: 'HEALTH-351', body: issue, children: [{ key: 'HEALTH-352', fields: { summary: 'kid', status: { name: '5: Done', statusCategory: { name: 'Done' } } } }] });
check('says when the description was last edited and by whom', () => assert.match(out, /description last edited 2026-10-19 by ian mcleod/));
check('shows the status as JIRA names it', () => assert.match(out, /status: 5: Done \(Done\)/));
check('tables survive into the report', () => assert.match(out, /\| Uptime \| 99\.5% \|/));
check('comments are newest first', () => assert.ok(out.indexOf('Ian McLeod\n') < out.indexOf('Old Author')));
check('children are counted', () => assert.match(out, /Children \(1\/1 done\)/));
check('--since drops older comments and moves', () => {
  const s = render({ key: 'HEALTH-351', body: issue, since: '2026-11-10' });
  assert.ok(!/Old Author/.test(s) && /Ian McLeod/.test(s) && !/0: New → 2B/.test(s));
});
check('a never-edited description says so', () => {
  const s = render({ key: 'X-1', body: { fields: { ...issue.fields, created: '2026-01-02T00:00:00.000Z' }, changelog: { histories: [] } } });
  assert.match(s, /never edited since creation \(2026-01-02\)/);
});

console.log('\nthe wire');
{
  const urls = [];
  const fetchImpl = async (url, init) => {
    urls.push({ url: String(url), method: init.method, body: init.body });
    const u = new URL(url);
    const body = u.pathname.endsWith('/search/jql') ? { issues: [{ key: 'HEALTH-352', fields: {} }] } : issue;
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  };
  const settings = { workspace: 'w', enabled: true, url: 'https://x.atlassian.net', email: 'a@b.c', token: 't', problem: null };
  const got = await fetchTicket(settings, 'HEALTH-351', { fetchImpl });
  check('one issue read with the changelog, one child search', () => {
    assert.equal(urls.length, 2);
    assert.match(urls[0].url, /\/rest\/api\/3\/issue\/HEALTH-351\?.*expand=changelog/);
    assert.match(decodeURIComponent(urls[1].url).replace(/\+/g, " "), /parent = HEALTH-351/);
    assert.equal(got.children.length, 1);
  });
  check('every request is a GET with no body', () => assert.ok(urls.every((r) => r.method === 'GET' && r.body === undefined)));
}

console.log('\nno token');
{
  const bd = { run: async (_w, args) => (args[2] === 'jira.url' ? 'https://x.atlassian.net' : 'a@b.c') };
  const s = await jira.settingsFor(bd, { name: 'w' }, {});
  check('says plainly that the credential is missing', () => assert.match(s.problem || '', /no JIRA credential/));
}

console.log('\nread-only by construction');
{
  const src = ['lib/jirashow.js', 'bin/b7e-jira'].map((f) => fs.readFileSync(path.join(ROOT, f), 'utf8')).join('\n').replace(/^\s*(\*|\/\/).*$/gm, '');
  check('no method literal other than GET, no body, no write verbs', () => {
    assert.ok(![...src.matchAll(/method:\s*'([A-Z]+)'/g)].some((m) => m[1] !== 'GET'));
    assert.ok(!/\bbody:\s/.test(src));
    assert.ok(!/fetch\(|\.post\(|\.put\(|transition|addComment/i.test(src));
  });
}

console.log('\nthe command');
{
  const { spawnSync } = await import('node:child_process');
  const BIN = path.join(ROOT, 'bin', 'b7e-jira');
  const run = (...a) => spawnSync(process.execPath, [BIN, ...a], { encoding: 'utf8', env: { ...process.env, BEADCAUSE_CONFIG_DIR: process.env.BEADCAUSE_CONFIG_DIR } });
  check('--help prints usage and exits 0', () => {
    const r = run('--help');
    assert.equal(r.status, 0);
    assert.match(r.stdout, /usage: b7e-jira/);
  });
  check('no argument is a usage error', () => assert.equal(run().status, 2));
  check('a bad --since is refused before any request', () => assert.equal(run('HEALTH-1', '--since', 'nope').status, 2));
  check('an unknown workspace is refused', () => assert.equal(run('HEALTH-1', '-w', 'no-such-ws').status, 2));
}

await cleanupTmp(tmp);
console.log(failures ? `\n${failures} failed\n` : '\nall passed\n');
process.exit(failures ? 1 : 0);
