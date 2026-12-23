/**
 * Run the held-out judge on one delivery — harness, not an eval (top level of `evals/`).
 *
 * bc-tqhtr. The judge's model and prompt come from `heldOutJudge` in config.json
 * (lib/heldoutjudge.js), so an eval grades with the same judge the ReviewAdvocate runs on.
 * It is **prompt-only**: every built-in tool off, so it judges the bead and the diff it is
 * shown and cannot go and read the answer anywhere — the same reasoning as
 * evals/judges/samejob.mjs.
 *
 * `model` may be overridden, which is how the calibration study runs the *in-loop* reviewer
 * through the same prompt for a like-for-like score.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const { heldOutJudge, judgePrompt, parseJudgement, JUDGE_SCHEMA, sameModel } = await import(path.join(ROOT, 'lib', 'heldoutjudge.js'));

export { heldOutJudge, sameModel };

/** A diff longer than this is cut, with a line saying so — a judge cannot read a megabyte. */
export const DIFF_CHARS = 60000;

/** The judge as config.json names it — read raw, so an eval spawns no Tailscale lookups. */
export function configuredJudge() {
  const dir = process.env.BEADCAUSE_CONFIG_DIR || path.join(os.homedir(), '.config', 'beadcause');
  let raw = null;
  try {
    raw = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'));
  } catch {
    raw = null;
  }
  return heldOutJudge(raw);
}

export const clipDiff = (diff) => {
  const s = String(diff || '');
  return s.length <= DIFF_CHARS ? s : `${s.slice(0, DIFF_CHARS)}\n… (${s.length - DIFF_CHARS} more characters cut)`;
};

/**
 * One judgement: `{ judgement, model, promptId, costUsd, raw, error }`. `judgement` is
 * `{ score, verdict, reasons }` or null when the answer could not be read. Never throws on
 * the model's behalf — a judge that fell over is a missing score, reported as one.
 */
export async function runJudge({ bead, ask, diff, tests = '', model = null, promptId = null, cwd = os.tmpdir(), timeoutMs = 5 * 60 * 1000, spawnImpl = spawn } = {}) {
  const judge = configuredJudge();
  const m = model || judge.model;
  const id = promptId || judge.promptId;
  const prompt = judgePrompt(id, { bead, ask, diff: clipDiff(diff), tests });
  const args = ['-p', '--model', m, '--output-format', 'json', '--strict-mcp-config', '--tools', '', '--json-schema', JSON.stringify(JUDGE_SCHEMA), '--', prompt];
  return new Promise((resolve) => {
    const child = spawnImpl('claude', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMs);
    child.stdout.on('data', (c) => (out += c));
    child.stderr.on('data', (c) => (err += c));
    child.on('close', (code) => {
      clearTimeout(timer);
      let doc = null;
      try {
        doc = JSON.parse(out);
      } catch {
        doc = null;
      }
      const answer = doc?.structured_output ? JSON.stringify(doc.structured_output) : String(doc?.result ?? out);
      resolve({
        judgement: parseJudgement(answer),
        model: m,
        promptId: id,
        costUsd: Number(doc?.total_cost_usd) || 0,
        raw: answer.slice(0, 4000),
        error: code === 0 ? null : (err.trim().split('\n').pop() || `claude exited ${code}`),
      });
    });
  });
}
