// withModelFlag (evals/judges/samejob.mjs): the sweep's --model reaches the judge's command. Free.
import assert from 'node:assert/strict';
import { withModelFlag } from '../evals/judges/samejob.mjs';

const base = "P=\"$(cat x)\"; exec claude -p --output-format stream-json --strict-mcp-config --tools 'Read' -- \"$P\"";
assert.equal(withModelFlag(base, null), base, 'no model leaves production alone');
assert.match(withModelFlag(base, 'haiku'), /exec claude -p --model 'haiku' --output-format/);
const had = base.replace('--strict-mcp-config', "--model 'opus' --strict-mcp-config");
const out = withModelFlag(had, 'haiku');
assert.equal(out.match(/--model/g).length, 1, 'an existing model is replaced, not doubled');
assert.match(out, /--model 'haiku'/);
assert.throws(() => withModelFlag('echo hi', 'haiku'));
console.log('judgemodel: ok');
