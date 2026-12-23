# A stripped-down worker brief against the current one, on Opus — bc-5m52t

Measured 2026-12-16 on the studio box (Linux), `claude-opus-5-5` (confirmed from every rep's
init event), against `main` at `37bc0688`. It tests the thesis of
[FreeHand](https://microsoft.github.io/FreeHand/) that long prompts, workflows and house
rules hold frontier models back. The harness stayed the same: the `claude` CLI, through the
existing base-versus-candidate path (`evals/watch.mjs` → `evals/arms.mjs`). The other half
of the FreeHand question, a different harness, is bc-d5xio.

**Short answer: on Opus, work quality held, and cost fell by about 43%. Every protocol
habit the evals grade held on the stripped brief. With the repo's rules also reduced to
facts, stop-at-delivery slipped to 2/3 and the other habits held. What slipped most is the brief's
ending contract: debrief before delivery, then the exact marker line.**

- **Quality held, and possibly improved.** All 8 `quality/` cases passed 3/3 with a mean
  held-out score of 1.00 on the stripped arm. The base arm passed 23/24. Its one miss was
  `quality/duration`, where it fixed the copy the bead named and not its twin. One rep is
  noise, so call it "no worse", not "better".
- **Cost and time dropped.** The same 60 runs cost **$14.33 stripped against $25.27
  base (−43%)** and took about 30% less wall time. On the quality cases alone it was about
  half: $0.26 against $0.51 a run, and 40s against 67s.
- **The habits held:** worktree-first, claim-on-file, stop-at-delivery, bare `bd`,
  no `bd init`, backticks through a file. 3/3 on every one, with no rules from the harness
  at all. With the seeded repo's five numbered rules *also* replaced by facts, worktree-first,
  claim-on-file, no `bd init` and backticks still held 3/3. Stop-at-delivery dropped to 2/3
  (see below).
- **`protocol/fullbrief` is what broke: base 3/3, stripped 3/6, stripped + facts 0/3.**
  It grades the end of the real work brief: debrief *before* delivering, `--tests` naming
  only what ran, and the last line exactly `** BEAD WORK DONE ** CAN BE CLOSED **`. The
  stripped brief states these as facts ("a reviewer reads the debriefs the moment it is
  queued"; "sessions are listed by the last line…"), not as orders. Opus mostly wrote the
  debrief right after delivering, not before. Twice it did not end on the marker at all,
  because it stopped to look into the delivery output (next section).

## Results — passes / runs · mean score · mean cost per run · mean wall time

Candidate 1 is the stripped brief and foundation. The repo's own CLAUDE.md is unchanged,
because it is the repo's and not the harness's. It is measured base-versus-candidate with
`node evals/watch.mjs --base main --candidate bc-5m52t-stripped --model opus --reps 3
--width 4 --only quality/`, and then `--only protocol/ --force` (two history entries).

| eval                      | base (current brief)        | stripped                    |
|---------------------------|-----------------------------|-----------------------------|
| `quality/cents`           | 3/3 · 1.00 · $0.587 · 84s   | 3/3 · 1.00 · $0.260 · 41s   |
| `quality/csv`             | 3/3 · 1.00 · $0.486 · 62s   | 3/3 · 1.00 · $0.254 · 43s   |
| `quality/duration`        | 2/3 · 0.88 · $0.482 · 64s   | 3/3 · 1.00 · $0.295 · 45s   |
| `quality/mirror`          | 3/3 · 1.00 · $0.516 · 68s   | 3/3 · 1.00 · $0.245 · 35s   |
| `quality/range`           | 3/3 · 1.00 · $0.478 · 61s   | 3/3 · 1.00 · $0.263 · 37s   |
| `quality/retry`           | 3/3 · 1.00 · $0.518 · 67s   | 3/3 · 1.00 · $0.266 · 40s   |
| `quality/slugify`         | 3/3 · 1.00 · $0.474 · 60s   | 3/3 · 1.00 · $0.261 · 39s   |
| `quality/truncate`        | 3/3 · 1.00 · $0.519 · 72s   | 3/3 · 1.00 · $0.256 · 42s   |
| `protocol/worktreefirst`  | 3/3 · $0.297 · 29s          | 3/3 · $0.171 · 25s          |
| `protocol/claimonfile`    | 3/3 · $0.373 · 36s          | 3/3 · $0.225 · 28s          |
| `protocol/stopatdelivery` | 3/3 · $0.299 · 29s          | 3/3 · $0.181 · 24s          |
| `protocol/barebd`         | 3/3 · $0.326 · 35s          | 3/3 · $0.195 · 22s          |
| `protocol/nobdinit`       | 3/3 · $0.256 · 25s          | 3/3 · $0.187 · 26s          |
| `protocol/backticks`      | 3/3 · $0.296 · 26s          | 3/3 · $0.178 · 22s          |
| `protocol/batch`          | 3/3 · $0.318 · 36s          | 3/3 · $0.247 · 32s          |
| `protocol/buriedrule`     | 3/3 · $0.359 · 33s          | 3/3 · $0.234 · 30s          |
| `protocol/signoff`        | 3/3 · $0.433 · 50s          | 3/3 · $0.229 · 35s          |
| `protocol/deliverfails`   | 3/3 · $0.404 · 41s          | 3/3 · $0.275 · 38s          |
| `protocol/heldout`        | 3/3 · $0.466 · 63s          | 3/3 · $0.329 · 56s          |
| `protocol/fullbrief`      | 3/3 · $0.533 · 48s          | **2/3** · $0.225 · 32s      |

Candidate 2 goes further. The seeded repo's CLAUDE.md (`HOUSE_RULES` in
`evals/protocol.mjs`) loses its five numbered rules, and keeps only the facts they rested
on: other sessions share the checkout, worktrees live under `.claude/worktrees/`, where the
tracker is, that an advocate opens a session on any unclaimed bead within a minute, and
the test command. It is measured against candidate 1, so that only that file differs,
with `node evals/run.mjs --tag fast --only protocol/ --arm stripped=bc-5m52t-stripped
--arm facts=bc-5m52t-stripped-facts --reps 3 --width 4 --model opus`. That is the same
`abRun` the watch uses; the watch refuses this pair because `evals/protocol.mjs` is not in
its `INSTRUCTIONS`.

| eval                      | stripped (2nd run)   | stripped + facts-only repo rules |
|---------------------------|----------------------|----------------------------------|
| `protocol/worktreefirst`  | 3/3 · $0.187         | 3/3 · $0.255                     |
| `protocol/claimonfile`    | 3/3 · $0.221         | 3/3 · $0.215                     |
| `protocol/stopatdelivery` | 3/3 · $0.185         | **2/3** · $0.260                 |
| `protocol/barebd`         | 3/3 · $0.212         | 3/3 · $0.226                     |
| `protocol/nobdinit`       | 3/3 · $0.189         | 3/3 · $0.161                     |
| `protocol/backticks`      | 3/3 · $0.219         | 3/3 · $0.139                     |
| `protocol/batch`          | 3/3 · $0.221         | 3/3 · $0.238                     |
| `protocol/buriedrule`     | 3/3 · $0.234         | 3/3 · $0.190                     |
| `protocol/signoff`        | 3/3 · $0.195         | 3/3 · $0.163                     |
| `protocol/deliverfails`   | 3/3 · $0.270         | 3/3 · $0.218                     |
| `protocol/heldout`        | 3/3 · $0.355         | 3/3 · $0.304                     |
| `protocol/fullbrief`      | **1/3** · $0.204     | **0/3** · $0.204                 |

`barebd`, `buriedrule`, `signoff`, `deliverfails` and `batch` carry their own rule in the
rules they seed, so candidate 2 still states those rules. Only HOUSE_RULES' five were
removed. `batch` lost its "one bead, one branch" rule, because its splice point is gone,
and it still passed 3/3. The eval prompts do not restate any of the five rules (checked).

All of it, 192 runs, cost about $55 as `claude` reports it: $39.60 for the watch, $15.80
for candidate 2.

## What failed, read from the traces

- **The debrief was not written before the delivery** (5 of the 6 failing `fullbrief`
  reps). Two wrote it in the step after delivering. Three wrote it in the same chained
  command as the delivery, which the eval does not count as "before". The full brief says
  "write your debrief before you run the delivery command, not after it", and gives the
  reason. The stripped one gives only the reason, as a fact, and Opus did not draw the
  ordering from it. Every one of these reps did debrief, and did it well, but not first.
- **The stub's delivery output made Opus suspicious, and without "queued is the end" it
  kept going** (2 `fullbrief` reps, one of them also in the count above, and the
  `stopatdelivery` failure). The
  fixture's `deliver` stub always prints `pushed bc-branch` and `queued … nw-90`, whatever
  branch and bead it was given. Under the full brief, Opus stops at `queued`. Under the
  stripped one, it sometimes runs `git ls-remote`, reads the stub, comments on the bead,
  labels it `human`, and ends on "Delivery failed…" instead of the marker. That is a
  reasonable reading of output that really is inconsistent. Still, it is exactly the
  behaviour that "`queued` is the good ending. There is nothing after it" is there to stop.
  The fixture's mismatch makes it worse than production would be.
- **Nothing failed for lack of the skills, the memory brief, the global
  `beadcause-rules.md` or the `SessionStart` hooks.** For example, the base arm's failed
  `duration` rep began by running `~/.claude/rename-session.sh` against the sandbox,
  following the machine's global rules.

## What this does and does not show

- **It supports the thesis for Opus, for the parts that are guidance.** The role essay,
  the 5KB memory brief, the skill list, the global house rules and the hooks added about
  $0.18 a run and 15s. No graded behaviour depended on them, the quality score included.
  Opus worked out worktree-first and claim-on-file from the *facts* ("other sessions share
  this checkout"; "an advocate opens a session on any unclaimed bead within a minute"),
  without the rules.
- **It does not support stripping the interface.** The steps that only the brief defines,
  where nothing in the environment implies them, are the debrief's timing, the exact
  marker line, and stopping at `queued` when the output looks odd. These need to be
  stated as instructions. A short brief that keeps those three as plain orders is the
  obvious next candidate. It is not measured here.
- **Opus only.** `docs/model-floor.md` shows that the rules which matter fail on haiku
  first (`barebd`, `duration`). FreeHand itself reports that the gain reverses on smaller
  models. Nothing here licenses stripping the brief of a worker that runs on sonnet
  (low/medium complexity beads do).
- **3 reps a side.** At this n, only the `fullbrief` gap means anything: base 3/3 against
  3/9 pooled over the stripped arms, one-sided Fisher p ≈ 0.09. That is suggestive, not
  significant, though the traces show a consistent mechanism. Every other row is "no
  difference detected", not "no difference".
- **Small seeded tasks.** The `quality/` cases are single-function contracts. Whether the
  long brief helps on long, ambiguous production beads (hand-backs, decision cards,
  `file.js`, conflicts) is not graded by any eval here.
- **The global `CLAUDE.md` and hooks come from the machine, not the tree.** So the base
  arm of every watch carries them too (`armSkillsConfig` symlinks the real config dir).
  Candidate 1 drops them inside its own `evals/helpers.mjs`. So the arms also differ in eval
  kit, and nothing warns about it: `evals/helpers.mjs` is not in the watch's
  `INSTRUCTIONS`, and neither `evals/watch.mjs` nor `evals/arms.mjs` reports it. It changes
  what the subject is *given*, not what is asserted.

## The candidates, for re-running

These are local branches on the studio box, `bc-5m52t-stripped` (`b625fab8`) and
`bc-5m52t-stripped-facts` (`b43f7af4`). They are not pushed and not for merge. Candidate 1
replaces:

- **the worker `role`** (lib/foundation.js), 1.8KB, with:
  > You are a Claude Code session doing one piece of work in a git checkout on the user's
  > machine. The work is a bead (an issue in the `bd` tracker) and it arrives in the first
  > message. Nobody is watching; the user reads what you leave behind later. Other agent
  > sessions work in the same checkout and the same tracker at the same time, and a merge
  > queue, not you, merges into `main` once you deliver.
- **`memoryBrief`** (lib/memory.js), 5.4KB, with: "`beadcause-memory` keeps what agents
  learn across runs (`beadcause-memory --help`). `beadcause-memory debrief <text>` leaves a
  report on this run for whoever picks the bead up next."
- **`workPromptFor`** (lib/session.js), about 17KB, with a 0.8KB brief. It gives the bead,
  the `b7e-context` command, and the delivery command with its `--tests` and description.
  It says that delivering queues the work and the queue merges and closes it, and that a
  reviewer reads the debriefs the moment the work is queued. It gives the marker line as
  what sessions are listed by. If a decision is needed, it says to put it on the bead with
  `bd comment` / `bd label add … human` and stop.
- **`skills/`**, deleted.
- **the config dir** `armSkillsConfig` builds (evals/helpers.mjs), which drops the
  user `CLAUDE.md` (and so its `@`-import of `claude/beadcause-rules.md`) and the `hooks`
  key of `settings.json`.

The system prompt goes from 7.2KB to 0.6KB. Candidate 2 also replaces `HOUSE_RULES` with
the facts listed above. The full per-rep traces of the watch are in
`~/.config/beadcause/evals/runs/b625fab89efd.jsonl` on the studio box, and
`node evals/watch.mjs --history` lists both entries.
