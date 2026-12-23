### Does main already carry a passing check for this bead, and which merge brought it — `b7e-fixedby`

`bc-xl7n.425`. Four reviewer-finding beads (`bc-xl7n.408.3`, `.408.4`, `.414.3`, `.414.4`)
turned out to be fixed by a sibling's merge (`bc-xl7n.408.2` / #697, `bc-xl7n.414.2` /
#704). Each session proved it a different way — `grep` the id in `test/`, `sed` the check,
`git log -S`, run the suite, once in a hand-made scratch worktree — before calling
`verified-done`. `b7e-landed` misses these because it matches commit subjects by the bead's
own id and the fix landed under a sibling's; `b7e-premise` reads code spans in the bead's
text, not tests tagged with the id.

```
b7e-fixedby bc-xl7n.408.3                    against origin/main
b7e-fixedby bc-xl7n.408.3 --ref <ref>        against any other ref
b7e-fixedby bc-xl7n.408.3 --json             the same facts, machine-readable
```

It lists every line under `test/` at the ref that quotes the id exactly (`.3` is not a quote
of `.30`), and for each: `file:line` and the check as written, the commit that first put the
id into that file, the merge and pull request that brought it onto the ref, and the file's
own run at the ref — counts where the suite prints them, and its exit code, which is the
verdict. Only suites are run — top-level `test/*.mjs`, what `scripts/test.mjs` runs; a quote
in a fixture or helper is listed as not a suite. Each runs under the environment the gate
gives a suite (no observing switches, `BEADCAUSE_NO_LAUNCH=1`, a `TMPDIR` of its own), in a
detached scratch worktree of the ref, removed before the command exits whether the suite
passed or not. It is not on the read baseline (`@grant excluded`), like `b7e-checks`.

| Exit | Verdict |
|---|---|
| `0` | `COVERED` — every suite quoting the id passes at the ref |
| `1` | `FAILING` — one of them does not |
| `3` | `UNCOVERED` — no suite at the ref quotes the id; nothing is run |
| `2` | refused — no id, or a ref that does not resolve, or the check could not be made |

`COVERED` says a check tagged with the id passes; it does not say the check tests what the
bead asked. Read the printed line before calling `verified-done`.
