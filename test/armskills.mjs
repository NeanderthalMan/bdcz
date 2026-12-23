#!/usr/bin/env node
/**
 * An eval arm runs with its own skills (bc-ip8t0.30): `armSkillsConfig` builds a config dir
 * whose `skills/` is the arm's copy and which keeps every other entry of the real one.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { armSkillsConfig } from '../evals/helpers.mjs';
import { meta as probe } from '../evals/foundations/skillprobe.mjs'; // evals/foundations/skillprobe.mjs

assert.equal(probe.tag, 'slow', 'the probe costs a model run, so it is not in the free tier');

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const arm = tmp('evalarm-');
fs.mkdirSync(path.join(arm, 'skills', 'foo'), { recursive: true });
fs.writeFileSync(path.join(arm, 'skills', 'foo', 'SKILL.md'), 'PROBE: candidate');
const real = tmp('evalreal-');
fs.mkdirSync(path.join(real, 'skills'));
fs.writeFileSync(path.join(real, 'skills', 'installed'), 'main checkout');
fs.writeFileSync(path.join(real, '.credentials.json'), 'secret');

const cfg = armSkillsConfig({ root: arm, realConfigDir: real });
assert.deepEqual(fs.readdirSync(cfg.skills), ['foo'], 'only the arm\'s skills, not the installed ones');
assert.equal(fs.readFileSync(path.join(cfg.skills, 'foo', 'SKILL.md'), 'utf8'), 'PROBE: candidate');
assert.equal(fs.readFileSync(path.join(cfg.dir, '.credentials.json'), 'utf8'), 'secret', 'the rest of the config is kept');
assert.ok(!fs.lstatSync(cfg.skills).isSymbolicLink(), 'skills is a real directory');
assert.deepEqual(fs.readdirSync(path.join(real, 'skills')), ['installed'], 'the real config dir is untouched');
// bc-ip8t0.72: on macOS the Keychain entry follows the config dir the shell had before the override.
const seen = (c, env) =>
  execFileSync('/bin/sh', ['-c', `${c.preamble}; printf '%s|%s' "$CLAUDE_CONFIG_DIR" "\${CLAUDE_SECURESTORAGE_CONFIG_DIR-unset}"`], {
    env,
    encoding: 'utf8',
  });
const mac = armSkillsConfig({ root: arm, realConfigDir: real, platform: 'darwin' });
assert.equal(seen(mac, {}), `${mac.dir}|`, 'no config dir set: the default Keychain entry');
assert.equal(seen(mac, { CLAUDE_CONFIG_DIR: '/acct' }), `${mac.dir}|/acct`, 'a set config dir keeps its own entry');
assert.equal(seen(mac, { CLAUDE_CONFIG_DIR: '/acct', CLAUDE_SECURESTORAGE_CONFIG_DIR: '/kept' }), `${mac.dir}|/kept`);
const linux = armSkillsConfig({ root: arm, realConfigDir: real, platform: 'linux' });
assert.equal(seen(linux, {}), `${linux.dir}|unset`, 'elsewhere the login is a linked file');
for (const d of [arm, real, cfg.dir, mac.dir, linux.dir]) fs.rmSync(d, { recursive: true, force: true });
console.log('armskills: ok');
