### How does each model do on this eval, over N reps — `b7e-modelsweep`

`bc-dgx7.209` is the session audit: four beads (`bc-lca3m.4`, `.31`, `.35`, `.32`) each
needed per-model pass rates over repeated live eval runs, and `evals/run.mjs --reps` only
repeats across `--arm` trees. Each wrote its own loop — `./sweep.sh haiku 5 & ./sweep.sh
sonnet 5 &` into `*.jsonl` and `jq -s group_by(.id)`; background subshells with a log per
rep and a `grep PASS/FAIL`; `( node evals/run.mjs ... ; echo "haiku $r exit $?" )` tallied
with awk and a Fisher p by hand — and they disagreed on what decided pass/fail (exit code,
a grep, the jsonl) and on whether `--model haiku` really ran haiku. `bc-lca3m.31` stopped
to check; `bc-lca3m.35`'s debrief says the models were "not re-checked against the init
event".

```
b7e-modelsweep --only <id|prefix> [--only ...] --models haiku,sonnet[,opus]
               [--reps N] [--width N] [--out <file>] [--json]
```

**What it prints.** One row per eval: each model's `pass/total`, mean cost and time, and the
model id the reps' `system/init` events reported. Then, per failing rep, its failure key
(`failureKey` from `evals/arms.mjs`), its last words and the denials it hit; then a
one-sided Fisher exact p for each pair of models, higher-scoring first. `--json` prints one
object per rep instead. `--out` keeps every rep as a JSON line (default: under the temp
dir). Reps are interleaved across models, `--width` (default 2) at a time.

**A rep that ran the wrong model is flagged, not counted.** `evals/helpers.mjs` records the
init-event model of every agent a rep spawns; if it does not match what was asked for, or
no agent reported one (so nothing shows which model ran), the rep is listed under
"flagged, not counted" and the exit code is `1`. A pass rate for "haiku" that includes an
opus run is a number about nothing.

Exit codes: `0` every rep reached a verdict on the right model. `1` a rep errored or was
flagged. `2` refused — no `--only`, fewer than two models, or `--only` matched no live
(fast or slow) eval; a free eval spawns no model and is skipped.

It spends real money, so `--only` is mandatory, and it is `@grant excluded`: on no agent's
allowlist, because a session may spend only what its brief says. The machinery is
`evals/modelsweep.mjs` over `runRep`, `pool`, `tabulate` and `failureKey` in
`evals/arms.mjs`, with `runRepImpl` injectable — `test/b7emodelsweep.mjs` drives it on
canned reps for free.
