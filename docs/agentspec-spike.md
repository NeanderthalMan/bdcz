# Should beadcause speak Open Agent Spec? A mapping spike

**bc-7um40, 2026-12-17.** Every flow and every agent kind beadcause draws was carried
through [Open Agent Specification](https://arxiv.org/abs/2510.04173) ("Agent Spec", Oracle's
`pyagentspec` 26.3.1) and back, to find out what the format can hold and what it drops. The
code is in [`spikes/agentspec/`](../spikes/agentspec/). It reads the tree and writes nothing.

**Short answer: Agent Spec can carry beadcause's graphs, but it understands almost nothing in
them.** 12 of 13 flows come back identical, node and edge order included, and all seven
agent kinds come back identical (tools, system prompt, model). They do so only because every
beadcause-specific fact (what kind a step is, which module does it, whether it is a gate,
what an agent may run, whether it may write) travels in an opaque `metadata.beadcause` block
that Agent Spec validates as "a dict". The thirteenth, `amendment`, is refused as
`lib/flowchart.js` draws it, because the map draws no exit from the loop; that is a limit of
the map, not of the format (see [Every flow must end](#results)). The spike's
recommendation is **export only, and only when someone has a consumer for it**. The format
should not become the source for anything here. The decision is on a `human` bead; see
[The decision](#the-decision).

## What beadcause actually has

The bead asks for "beadcause's current internal workflow/agent-node schema". There are three
of them, and only one is executed from its declaration:

| what | where | executed from it? |
|---|---|---|
| **Flows**: 11 hand-written, 2 built per render; 163 nodes of six kinds | `lib/flowchart.js` | **No.** It is a map with a machine-checked index ([the map](agents.md#the-map--which-steps-are-code-and-which-are-an-agent)). The code that runs is `lib/advocate.js`, `lib/mergequeue.js` and the rest, and the ordering lives in them. |
| **Agent kinds**: seven foundations, plus amendments approved on the phone | `lib/foundation.js` | **Yes.** `claudeArgs` and `systemPrompt` build each `claude` invocation from it. |
| **Relays**: a workspace's own departments and check chains | `.beadcause/relays.yaml`, else `cfg.relays` | **Partly.** `chainIn` derives the chain (draft → check → revise → file) and it shapes one window's brief. It is not a graph that a runtime walks. |

So "adopt Agent Spec as the workflow format" can't mean swapping one schema for another,
because no workflow schema drives execution here today. Going native would mean building a
flow interpreter and moving the advocate's sequencing into it. That is the same question the
[Temporal spike](temporal-merge-queue-spike.md) asked about the merge queue, with a less
mature runtime behind it.

## What was built

| file | what it is |
|---|---|
| `export.mjs` | dumps `flowchart({ example: true }).flows` and every `baseline(agent)` as one JSON document |
| `roundtrip.py` | builds each flow and each agent with `pyagentspec` (which validates on construction), serializes to YAML, deserializes, converts back to beadcause's shape from the native fields first (component type, `Agent`, `tools`, `system_prompt`, `llm_config`) and compares as canonical JSON with list order kept; counts which fields had no native home |
| `requirements.txt` | `pyagentspec==26.3.1`, for a throwaway venv; nothing here is a daemon dependency |

```
node spikes/agentspec/export.mjs > /tmp/bc.json
python3 -m venv /tmp/as && /tmp/as/bin/pip install -r spikes/agentspec/requirements.txt
/tmp/as/bin/python -I spikes/agentspec/roundtrip.py /tmp/bc.json /tmp/agentspec-out
```

## Results

```
boot:            10 nodes    572 yaml lines  identical
question:        15 nodes    833 yaml lines  identical
reply:           10 nodes    647 yaml lines  identical
chat:             9 nodes    552 yaml lines  identical
advocate:        16 nodes    950 yaml lines  identical
epic:            10 nodes    806 yaml lines  identical
land:            18 nodes   1219 yaml lines  identical
amendment:      REFUSED  1 validation error for Flow Value error, A Flow should be composed of at least one EndNode …
sweeps:          11 nodes    549 yaml lines  identical
errors:           8 nodes    466 yaml lines  identical
surfaces:        14 nodes    815 yaml lines  identical
lifecycle:       17 nodes    980 yaml lines  identical
relay-atelier:   16 nodes    744 yaml lines  identical

12/13 flows round-trip identical, node and edge order included
synthetic nodes in the flows Agent Spec accepted: {'BranchingNode': 32, 'EndNode': 26}

agent console:          standalone identical   copies in flows:  1 identical
agent dispatch:         standalone identical   copies in flows:  1 identical
agent advocate:         standalone identical   copies in flows:  1 identical
agent effort-advocate:  standalone identical   copies in flows:  1 identical
agent worker:           standalone identical   copies in flows: 14 identical
agent merge-advocate:   standalone identical   copies in flows:  1 identical
agent review-advocate:  standalone identical   copies in flows:  1 identical

7/7 agent kinds round-trip identical (tools, system_prompt, llm_config)
```

"Identical" means the rebuilt object equals the original as canonical JSON: object keys are
normalised, the order of nodes and edges is not. Each agent is checked twice, exported on its
own and as every `AgentNode` that embeds it. Two things make the agent half come back whole
that a reader of the format would not get for free: `role`, `model` and `tools` are `null` for
agents that have none of their own, Agent Spec needs a value in each, so the export writes a
placeholder (`''`, `default`, `[]`) and lists the placeholders in `metadata.beadcause.unset`;
and `allowedTools`, the field that actually bounds an agent, rides in metadata (see
[Agent](#agent-libfoundationjs)).

The first, naive attempt mapped edges directly and **all 13 were refused**. Three structural
differences had to be bridged with synthetic nodes:

1. **One start.** An Agent Spec `Flow` has exactly one `start_node`. `land`, `errors`,
   `surfaces` and `lifecycle` have two entry points (a worker delivers, or `autoShip` fires;
   the browser errors, or the daemon does). The spike adds a `StartNode` named after the
   flow's `trigger`, plus a `BranchingNode` when there is more than one root.
2. **No free fan-out.** An ordinary Agent Spec node has one outgoing branch. beadcause's
   nodes fan out whenever the real system does: a health check that answered or never
   answered, a bead that is endorsed or held. That took **32** `BranchingNode`s in the 12
flows Agent Spec accepted (33 if the refused `amendment` is counted), whose
   `mapping` is invented, because the map records *that* control can go two ways, not the
   value that picks between them.
3. **Every flow must end.** A `Flow` needs at least one `EndNode`, and every `EndNode` needs
   an incoming edge. **26** were added after sink nodes. `amendment` is refused because the
   flow **as `lib/flowchart.js` draws it** has no sink: every edge leads back round the loop.
   That is a limit of the map, not of Agent Spec. A declined amendment is a real, recorded
   outcome (`decline()` in `lib/foundation.js`), and the map's `decide` node says so ("approve,
   or decline") but draws only the `approved` edge. With one `decide → declined` node and edge
   added to the exported JSON, `amendment` validates and round-trips identical (13/13, 34
   `BranchingNode`s, 27 `EndNode`s). `sweeps` survives only because one of its nodes happens
   to be a sink.

## The field mapping

**→ native** means Agent Spec has a field with that meaning. **→ metadata** means it rode
along in `metadata.beadcause`, which Agent Spec carries but does not read. No runtime or
validator would act on it.

### Flow

| beadcause | Agent Spec | |
|---|---|---|
| `id`, `title`, `summary` | `id`, `name`, `description` | native |
| `trigger` | the synthetic `StartNode`'s `name` | native in spirit, but a name, not a condition |
| `short`, `icon` | — | metadata (presentation) |
| `built`, `workspace`, `switches` | — | metadata. `switches` records which of `autoEndorse`/`autoMerge`/`reviewRequired`/`autoShip` were on when the lifecycle was drawn; Agent Spec has no notion of a flow that is a function of configuration |
| — | `inputs`, `outputs`, `data_flow_connections` | **unused.** beadcause's flows carry no typed data between steps; the bead *is* the state |

### Node

| beadcause | Agent Spec | |
|---|---|---|
| `id`, `label`, `detail` | `id`, `name`, `description` | native |
| `kind: agent` + `agent: <id>` | `AgentNode.agent` → an `Agent` | native |
| `kind: human` | `InputMessageNode` | close. A human step here is a *tap on a card*, often hours later, often from a phone; Agent Spec's is a chat turn |
| `kind: code` / `store` / `external` | `ToolNode(ServerTool)` | **lossy.** Three kinds collapse into one. Code-versus-agent is the whole axis the map exists to draw, and Agent Spec cannot tell a tracker write from a GitHub call from a pure function |
| `kind: device` | `ToolNode(ClientTool)` | close ("runs on the client") |
| `kind` itself | the component type, for `agent`, `human` and `device` | native for those three; metadata for `code`/`store`/`external`, which are all a `ToolNode(ServerTool)` |
| `gate: true` | — | metadata. No concept of "only a person may close this" |
| `source: [modules]` | — | metadata. This is what `node test/flowchart.mjs` checks against the tree |
| `agent: '*'` (whichever agent just finished) | an `Agent` named "any agent" | **invented.** Agent Spec has no wildcard agent |

### Edge

| beadcause | Agent Spec | |
|---|---|---|
| `from`, `to` | `ControlFlowEdge.from_node` / `to_node` | native |
| `label` | — | metadata. Becomes a `from_branch` only where a synthetic `BranchingNode` was inserted |

### Agent (`lib/foundation.js`)

| beadcause | Agent Spec | |
|---|---|---|
| `id`, `title`, `purpose` | `id`, `name`, `description` | native |
| `role` | `system_prompt` | native, but `dispatch`'s and `advocate`'s role is `null`: theirs is composed per run from the brief, so the exported prompt is empty |
| `model` | `llm_config` | **does not fit.** There is no Anthropic `LlmConfig`, and nothing for "a Claude Code process" (the configs are OpenAI, OpenAI-compatible, vLLM, Ollama, OCI, Gemini). The spike uses `OpenAiCompatibleConfig` with `url: claude-code://local`, which validates and means nothing |
| `tools` (Claude Code tool names) | `tools: [ServerTool]` | names only; Agent Spec wants each tool's typed `inputs`/`outputs` |
| `allowedTools` (`Bash(bd show:*)` …) | — | metadata. **This is the security boundary.** `writes: false` is enforced by this allowlist, not by an instruction, and Agent Spec has nothing that would carry it into a runtime |
| `writes`, `ownsRepo`, `permissionMode`, `timeoutMs`, `env` | — | metadata (`human_in_the_loop: bool` is the only control Agent Spec has) |
| `intendedUse`, `foreseeableMisuse`, `affects`, `oversight`, `limitations` | — | metadata. These are the model-card fields `cardGap` enforces on every amendment |
| `protocolOwner`, `briefOwner` | — | metadata |
| amendments (`refs/beadcause/foundations`) | — | **nothing.** The effective agent is the baseline plus amendments you approved on this Mac. A file exported from one Mac is a snapshot, the same reason `docs/flowchart.html` is gitignored |

### Relay (`.beadcause/relays.yaml`)

The atelier example (`EXAMPLE_CONFIG` in `lib/flowchart.js`) is about a dozen lines of declaration: a profile template, a filer, two
departments with their `members` and `check` lists. Drawn as a flow and exported, it is **764
lines** of Agent Spec. More to the point, the declaration states *members and checkers*, and
the order is derived, "so no chain can disagree with the table it came from"
([A department relay](advocates.md#a-department-relay--when-the-assignee-is-a-role-rather-than-a-person)).
An Agent Spec flow states the order directly. Authoring relays in it would give up the property
the format was designed for, and it would hand a pull request a graph that can route around a
checker.

Concepts with no Agent Spec equivalent at all: `capacity` (it can only subtract, never add),
the packet labels a repo file is *forbidden* to state, `dept:` routing by bead label, `relay:`
selection, and "a role adopts its profile in turn inside one window". The nearest built-ins,
`ManagerWorkers` and `Swarm`, model a manager delegating to workers, or agents handing off to
one another, *within one run*. A relay is
one window running roles in sequence, handing off through the tracker.

### The concepts the bead named

| beadcause | Agent Spec |
|---|---|
| claims (`worked-by:<pid>@<host>`), leases | none. There is no notion of two runtimes contending for one unit of work |
| advocates (a queue that ticks until it reaches zero) | none. A flow runs once, from start to end |
| endorsement (`unendorsed` held until a person lifts it) | none; at best an `InputMessageNode` |
| merge queue (attempts, red-on-main judgement, downmerge) | none |
| the tracker as the state | none. Agent Spec state is flow inputs/outputs |

**Lossy in the other direction (Agent Spec → beadcause)**: typed `inputs`/`outputs` and
`DataFlowEdge`s; `MapNode`/`ParallelMapNode`/`ParallelFlowNode`; `CatchExceptionNode`;
`LlmNode` (a single model call, no agent); `ApiNode`/`RemoteTool` (HTTP calls with URLs);
`MCPTool`/toolboxes; `A2AAgent`/`RemoteAgent`; `Swarm`/`ManagerWorkers`; every non-Anthropic
`LlmConfig`. Importing an arbitrary Agent Spec file would therefore accept only a narrow
subset (agent steps in sequence, with human gates) and refuse the rest.

## The standard itself

- **Governance.** `pyagentspec` and the specification are published by Oracle, and the
  runtime adapters it ships with are for LangGraph, AutoGen, OpenAI Agents, Microsoft Agent
  Framework and Oracle's own WayFlow. The bead found no neutral body. The Linux Foundation's
  Agentic AI Foundation (MCP, AGENTS.md) has no workflow schema.
- **Churn.** `pyagentspec` knows eight spec versions, 25.3.0 to 26.3.1. Those are year.month
  numbers, so that is about a year. Components carry `min_agentspec_version`/`max_agentspec_version`.
- **Extension mechanism.** Components are `extra="forbid"`, so beadcause fields cannot sit
  beside native ones. The two ways in are `metadata` (what the spike used: carried, never
  validated) or a custom component type, which needs a `ComponentSerializationPlugin` *and* a
  matching deserialization plugin in every reader. A file using beadcause's custom components
  would be Agent Spec in name only: nobody else's tooling could load it.
- **Runtime.** Python only. beadcause is Node. Validating in the gate means either a Python
  venv in `npm test` or reimplementing the schema checks.

## Options

**(a) Native adoption.** Agent Spec becomes the source, with beadcause extensions as custom
components. *Rejected by the evidence.* There is no executed workflow schema to replace (the
flows are a map). The agent half would lose its allowlist and model-card fields to
`metadata`, or move them into plugin components nothing else can read. Relays would get
longer and lose the derived order. And the daemon would gain a Python runtime.

**(b) Export only.** `node scripts/flowchart.mjs --agentspec <dir>` writes the flows and
agents as Agent Spec, with beadcause facts in `metadata.beadcause`, generated and gitignored
like `docs/flowchart.html`. It is cheap: `roundtrip.py`'s `to_spec` is about 80 lines and
would port to JS. The gate would validate the export against the published JSON Schema, or
run `pyagentspec` where a venv exists. What it buys is that a tool which reads Agent Spec can
draw beadcause's graph. Nobody has named such a tool yet.

**(c) Hybrid: export, plus import of a subset for per-beadspace workflows.** A workspace
could keep `.beadcause/flows/*.agentspec.yaml` beside `.beadcause/relays.yaml`, and beadcause
would accept the subset that maps onto a relay (agent steps in sequence, human gates) and
refuse the rest with the component named, the way `relaydefs.js` refuses an unknown key. This
is the only option that meets the bead's third acceptance line ("a beadspace running its own
workflow from an Agent Spec file"). It would also be a second spelling of `relays.yaml`, which
this repo argues against everywhere.

## The decision

Filed as a `human` bead. The spike's recommendation is **(b), deferred until there is a
consumer**. Record the mapping (this document). Keep `relays.yaml` as the per-beadspace
format, because it is shorter, it derives its order, and the repo already validates it. Build
the exporter only when there is a named tool or person who will read the output.

The case for building the exporter anyway: it is a day's work and it makes the "use a
standard" answer true at the edge. The case against: an unread export is a second
description of every agent that nothing checks for drift. `lib/foundation.js` exists to
prevent exactly that, which is why the map reads foundations rather than copying them.

What would change the answer, and so is worth watching rather than building for:

- a neutral body (the Agentic AI Foundation or similar) adopting a workflow/graph schema,
  whether Agent Spec or another;
- an Anthropic / Claude Code `LlmConfig` or agent component in Agent Spec, which would close
  the biggest hole in the agent half;
- a workspace that wants to *bring* a flow authored in another runtime (LangGraph, CrewAI)
  into beadcause. That is the case where (c)'s importer earns its keep.

Publishing A2A-style agent cards per node (scope item 5) is a separate question with the same
shape. `cardOf(foundation)` already produces the card fields, and an A2A `AgentCard` would be
another export of them. It needs a consumer just as much.
