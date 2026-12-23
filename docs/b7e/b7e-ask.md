### Put a card to Adam under the right effort, labelled, first try — `b7e-ask`

`bin/ask.js` (`beadcause-ask`) under the name agents type. `dv-gr6.297`: four sessions —
`dv-wz2g7`, `dv-gim2l`, `dv-b5d.118`, `dv-d8gz4` — each finished a proposal or a research
run by asking Adam a question, and each had to find the card's home itself. `ask.js` could
only work one out from `--blocks`, and a proposal parks nothing, so the first call exited 1
with "Every question … must sit under an effort". `dv-wz2g7` gave up and ran a raw
`bd create`; `dv-gim2l` and `dv-b5d.118` guessed `--parent` by hand; `dv-d8gz4` went round
by `b7e-file --from` and then added `human` and `author-decision` with `bd label add`.
`dv-b5d.118` was refused three times in a row: a missing `closes: false`, no effort, then
the right `--parent`.

```
b7e-ask -w delmar --about dv-b5d.118 -t "<question>" -f brief.md
b7e-ask -w delmar --about dv-b5d.118 -t "<question>" --label needs-approval --label author-decision < brief.md
```

- **`--about <bead>`** homes the card under the effort above that bead — the same rule
  `b7e-file --from` uses (`lib/homing.js`, `questionHome`). It parks nothing. `--parent`
  still wins, and `--blocks` still homes and parks as before.
- **`--label <l>`**, repeatable, goes on the card beside `human`.
- **Prints** `dv-afr.77 under dv-afr, from dv-d8gz4` with `--about`; the bare id otherwise.
- **Refuses before creating anything**: a body with no `decision` block, no recommended
  option, or an option whose response says the bead stays open without `closes: false`
  (or `defers: true`); and an `--about` bead that is not in the workspace.

Without any of `--about`, `--blocks` and `--parent` it still refuses and says how to find
an effort.
