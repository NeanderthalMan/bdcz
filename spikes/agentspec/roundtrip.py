"""bc-7um40 spike: beadcause's flows and agent baselines -> Open Agent Spec -> back.

    node spikes/agentspec/export.mjs > /tmp/bc.json
    python3 -m venv /tmp/as && /tmp/as/bin/pip install -r spikes/agentspec/requirements.txt
    /tmp/as/bin/python -I spikes/agentspec/roundtrip.py /tmp/bc.json [outdir]

For each flow: build it with pyagentspec (which validates), serialize to YAML, deserialize,
convert back to beadcause's shape and compare with the original, in the original node and
edge order. For each agent kind: the same, standalone, and again for every copy of it
embedded in a flow's AgentNode. back() reads the native fields (component type, Agent,
tools, system_prompt, llm_config) and takes from `metadata.beadcause` only what has no native
home. It also counts how much of each object had a native Agent Spec field and how much had
to ride in `metadata.beadcause`, which is the number the write-up is about. With an outdir it
writes each flow's YAML there.
"""
import collections
import json
import os
import sys

from pyagentspec.agent import Agent
from pyagentspec.flows.edges import ControlFlowEdge
from pyagentspec.flows.flow import Flow
from pyagentspec.flows.nodes import AgentNode, BranchingNode, EndNode, InputMessageNode, StartNode, ToolNode
from pyagentspec.llms import OpenAiCompatibleConfig
from pyagentspec.serialization import AgentSpecDeserializer, AgentSpecSerializer
from pyagentspec.tools import ClientTool, ServerTool

BC = 'beadcause'
d = json.load(open(sys.argv[1]))
outdir = sys.argv[2] if len(sys.argv) > 2 else None

# Fields with a native Agent Spec home. Everything else goes to metadata.beadcause.
AGENT_NATIVE = {'id', 'title', 'purpose', 'role', 'model', 'tools'}
NODE_NATIVE = {'id', 'label', 'detail', 'kind', 'agent'}
EDGE_NATIVE = {'from', 'to'}
FLOW_NATIVE = {'id', 'title', 'summary', 'nodes', 'edges'}
# Kinds Agent Spec's component type alone tells apart. code/store/external are all a
# ToolNode(ServerTool), so for those three the kind has to ride in metadata.
NATIVE_KINDS = {'agent', 'human', 'device'}
moved = collections.Counter()  # (object, field) -> times it went to metadata
synthetic = collections.Counter()  # counted only for flows Flow(...) accepted


def meta(obj, native, what, keep=()):
    rest = {k: v for k, v in obj.items() if k not in native or k in keep}
    for k in rest:
        moved[(what, k)] += 1
    return {BC: rest}


# There is no LlmConfig for Anthropic, let alone for "a Claude Code process": the
# OpenAI-compatible config is the nearest shape, and its url is not a real endpoint.
CLAUDE_CODE = dict(name='claude-code', url='claude-code://local')
agents = {}


def agent_of(fid):
    if fid not in agents:
        f = d['agents'].get(fid)
        if f is None:  # '*': whichever agent has just finished — not one kind
            agents[fid] = Agent(id='agent-any', name='any agent', system_prompt='',
                                llm_config=OpenAiCompatibleConfig(model_id='default', **CLAUDE_CODE),
                                metadata={BC: {'wildcard': fid}})
        else:
            m = meta(f, AGENT_NATIVE, 'agent')
            # role, model and tools are null when an agent has none of its own (dispatch's and
            # advocate's role is composed per run). Agent Spec needs a value in each, so a
            # placeholder goes in the native field and the fact that it is one rides in metadata.
            nulls = [k for k in ('role', 'model', 'tools') if f[k] is None]
            if nulls:
                m[BC]['unset'] = nulls
            agents[fid] = Agent(
                id=f'agent-{fid}', name=f['title'], description=f['purpose'],
                system_prompt=f['role'] or '',
                llm_config=OpenAiCompatibleConfig(model_id=f['model'] or 'default', **CLAUDE_CODE),
                # Tool names survive; `allowedTools` patterns like `Bash(bd show:*)` do not.
                tools=[ServerTool(name=t, inputs=[], outputs=[]) for t in (f['tools'] or [])],
                human_in_the_loop=fid in ('console', 'worker'),
                metadata=m,
            )
    return agents[fid]


def node_of(n):
    k = n['kind']
    m = meta(n, NODE_NATIVE, 'node', keep=() if k in NATIVE_KINDS else ('kind',))
    common = dict(id=n['id'], name=n['label'], description=n['detail'], metadata=m)
    if k == 'agent':
        return AgentNode(agent=agent_of(n['agent']), **common)
    if k == 'human':
        return InputMessageNode(message=n['label'], **common)
    # code / store / external / device: Agent Spec has tools, not "where this runs".
    tool = (ClientTool if k == 'device' else ServerTool)(name=n['id'], inputs=[], outputs=[])
    return ToolNode(tool=tool, **common)


def to_spec(f):
    nodes = {n['id']: node_of(n) for n in f['nodes']}
    out = collections.defaultdict(list)
    for e in f['edges']:
        out[e['from']].append(e)
    targets = {e['to'] for e in f['edges']}
    roots = [i for i in nodes if i not in targets] or [f['nodes'][0]['id']]
    start = StartNode(id='__start', name=f['trigger'], metadata={BC: {'synthetic': True}})
    extra, edges, added = [start], [], collections.Counter()

    def fan(src_node, src_id, keys):
        # A plain node has one outgoing branch. beadcause fans out freely, so any node
        # with more than one successor gets a BranchingNode after it.
        b = BranchingNode(id=f'__fan_{src_id}', name=f'after {src_id}', mapping={k: k for k in keys},
                          metadata={BC: {'synthetic': True}})
        added['BranchingNode'] += 1
        extra.append(b)
        edges.append(ControlFlowEdge(name=f'{src_id}->fan', from_node=src_node, to_node=b))
        return b

    if len(roots) > 1:
        b = fan(start, 'start', roots)
        for r in roots:
            edges.append(ControlFlowEdge(name=f'start->{r}', from_node=b, from_branch=r, to_node=nodes[r]))
    else:
        edges.append(ControlFlowEdge(name='start', from_node=start, to_node=nodes[roots[0]]))
    fans = {src: fan(nodes[src], src, [e['to'] for e in es]) for src, es in out.items() if len(es) > 1}
    # The real edges go in the order beadcause drew them, so back() can be compared unsorted.
    for e in f['edges']:
        src = e['from']
        kw = dict(from_node=fans[src], from_branch=e['to']) if src in fans else dict(from_node=nodes[src])
        edges.append(ControlFlowEdge(name=f"{src}->{e['to']}", to_node=nodes[e['to']],
                                     metadata=meta(e, EDGE_NATIVE, 'edge'), **kw))
    for s in [i for i in nodes if i not in out]:
        en = EndNode(id=f'__end_{s}', name='end', metadata={BC: {'synthetic': True}})
        added['EndNode'] += 1
        extra.append(en)
        edges.append(ControlFlowEdge(name=f'{s}->end', from_node=nodes[s], to_node=en))
    # A flow with no sink (the amendment loop as lib/flowchart.js draws it) gets nothing here,
    # and Agent Spec refuses it: every Flow needs an EndNode, and an EndNode an incoming edge.
    flow = Flow(id=f"flow-{f['id']}", name=f['title'], description=f['summary'], start_node=start,
                nodes=extra + list(nodes.values()), control_flow_connections=edges,
                metadata=meta(f, FLOW_NATIVE, 'flow'))
    synthetic.update(added)  # only now: a refused flow adds nothing to the count
    return flow


def back_agent(a):
    """An Agent -> a beadcause baseline, from its native fields first."""
    m = dict((a.metadata or {}).get(BC) or {})
    unset = set(m.pop('unset', []))
    return {**m, 'id': a.id.removeprefix('agent-'), 'title': a.name, 'purpose': a.description,
            'role': None if 'role' in unset else a.system_prompt,
            'model': None if 'model' in unset else a.llm_config.model_id,
            'tools': None if 'tools' in unset else [t.name for t in a.tools]}


def kind_of(n):
    if isinstance(n, AgentNode):
        return 'agent'
    if isinstance(n, InputMessageNode):
        return 'human'
    if isinstance(n, ToolNode) and isinstance(n.tool, ClientTool):
        return 'device'
    return None  # a ServerTool: code, store or external, which Agent Spec cannot tell apart


def back(flow, seen):
    """Agent Spec -> beadcause, from only what survived serialization. Each Agent met on an
    AgentNode is rebuilt into `seen`, keyed by beadcause id, for the agent comparison."""
    real, fan_src = [], {}
    for n in flow.nodes:
        m = dict((n.metadata or {}).get(BC) or {})
        if m.get('synthetic'):
            continue
        node = {'id': n.id, 'label': n.name, 'detail': n.description, **m}
        if kind_of(n):
            node['kind'] = kind_of(n)  # from the component type, not from metadata
        if isinstance(n, AgentNode):
            am = (n.agent.metadata or {}).get(BC) or {}
            if 'wildcard' in am:
                node['agent'] = am['wildcard']
            else:
                node['agent'] = n.agent.id.removeprefix('agent-')
                seen[node['agent']].append(back_agent(n.agent))
        real.append(node)
    ids = {n['id'] for n in real}
    for e in flow.control_flow_connections:
        if e.to_node.id.startswith('__fan_'):
            fan_src[e.to_node.id] = e.from_node.id
    edges = []
    for e in flow.control_flow_connections:
        f, t = fan_src.get(e.from_node.id, e.from_node.id), e.to_node.id
        if f in ids and t in ids:
            edges.append({'from': f, 'to': t, **((e.metadata or {}).get(BC) or {})})
    return {**flow.metadata[BC], 'id': flow.id.removeprefix('flow-'), 'title': flow.name,
            'summary': flow.description, 'nodes': real, 'edges': edges}


def same(a, b):
    """Identical as canonical JSON: object keys normalised, list order (nodes, edges) kept."""
    return json.dumps(a, sort_keys=True) == json.dumps(b, sort_keys=True)


def sorted_flow(f):
    return {**f, 'nodes': sorted(f['nodes'], key=lambda n: n['id']),
            'edges': sorted(f['edges'], key=lambda e: (e['from'], e['to'], e.get('label', '')))}


ser, des = AgentSpecSerializer(), AgentSpecDeserializer()
identical = 0
seen = collections.defaultdict(list)  # agent id -> every copy rebuilt from a flow
for f in d['flows']:
    try:
        y = ser.to_yaml(to_spec(f))
        got = back(des.from_yaml(y), seen)
        ok = same(got, f)
        verdict = ('identical' if ok else 'identical only after sorting'
                   if same(sorted_flow(got), sorted_flow(f)) else 'DIFFERS')
        identical += ok
        print(f"{f['id'] + ':':15} {len(f['nodes']):3} nodes  {len(y.splitlines()):5} yaml lines  {verdict}")
        if outdir:
            os.makedirs(outdir, exist_ok=True)
            open(os.path.join(outdir, f"{f['id']}.agentspec.yaml"), 'w').write(y)
    except Exception as ex:  # noqa: BLE001 — the refusal is the result
        print(f"{f['id'] + ':':15} REFUSED  {' '.join(str(ex).split())[:160]}")
print(f"\n{identical}/{len(d['flows'])} flows round-trip identical, node and edge order included")
print('synthetic nodes in the flows Agent Spec accepted:', dict(synthetic))

print()
agents_ok = 0
for fid, f in d['agents'].items():
    got = back_agent(des.from_yaml(ser.to_yaml(agent_of(fid))))
    alone, copies = same(got, f), seen.get(fid, [])
    embedded = all(same(c, f) for c in copies)
    agents_ok += alone and embedded
    diff = sorted(k for k in set(got) | set(f) if got.get(k) != f.get(k))
    print(f"agent {fid + ':':17} standalone {'identical' if alone else 'DIFFERS ' + ','.join(diff)}"
          f"   copies in flows: {len(copies):2} {'identical' if embedded else 'DIFFER'}")
print(f"\n{agents_ok}/{len(d['agents'])} agent kinds round-trip identical (tools, system_prompt, llm_config)")

print('\nfields with no Agent Spec home (carried in metadata.beadcause):')
for what in ('flow', 'node', 'edge', 'agent'):
    print(f"  {what:5}", ', '.join(sorted({k for (w, k) in moved if w == what})))
