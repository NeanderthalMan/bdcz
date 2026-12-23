// bc-7um40 spike: dump every flow and every agent baseline beadcause draws, as one JSON
// document, for roundtrip.py to carry through Agent Spec and back. Reads only.
//   node spikes/agentspec/export.mjs > /tmp/bc.json
import { flowchart } from '../../lib/flowchart.js';
import { AGENTS, baseline } from '../../lib/foundation.js';

const { flows } = flowchart({ example: true });
const agents = Object.fromEntries(AGENTS.map((a) => [a, baseline(a)]));
process.stdout.write(JSON.stringify({ flows, agents }));
