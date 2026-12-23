### Everything a session opening on a bead needs, in one call — `b7e-context`

`bc-dgx7.3`, the skill the whole `bc-dgx7` epic was aimed at: build a session's opening
context once, in code, so every agent gets the same picture and improving it improves
every session at once. Its evidence is `sp-xae`, sorrel's audit of the same thing, folded
into the bead. Twelve sessions opened with some subset of `bd show`, `bd comments`,
`beadcause-memory debriefs`, `beadcause-memory notes` and `bd show` on a parent or a
dependency. Each used two to four calls, in a different order. Three of them took 60–150
lines of the notes index to find one key, one ran `recall` bare into a 43.5KB file, and
`sp-6bt.1` pasted a CSV comment into its own transcript that `bd comments` had
hard-wrapped into 8292 lines and 664KB.

```
b7e-context -w beadcause -b bc-dgx7.3            the printed report
b7e-context bc-dgx7.3 -w beadcause               the bead may be the bare argument
b7e-context -w beadcause -b bc-dgx7.3 --json     the same facts, machine-readable
b7e-context -w beadcause -b bc-dgx7.3 --out DIR  where long text is written
```

**It is `b7e-orient`'s report, plus everything a session still fetched by hand after
orienting.** In order:

- the CLAUDE.md line
- the bead, now with its description and notes
- its thread
- **what it depends on, and what those say**: status, edge type, close reason, and the
  first few hundred characters of each description
- **what depends on it**
- its parent and *open* siblings (the closed ones are counted, not listed)
- the plan group naming it
- **the files it expects to touch**, and any other live worktree already changing them
- **earlier branches, commits and pull requests naming it, and where `origin/main` is**
  against the caller's checkout
- the debriefs earlier runs left
- **this repo's notes chosen for this bead**

The reading and the printing that `b7e-orient` did inline moved to `lib/orient.js`
unchanged, so both commands draw the shared sections from one place. `b7e-orient`'s
output is byte-for-byte what it was.

**The added sections cost almost nothing to read, because each one reuses an existing
reader.**

- Dependencies need no extra `bd` call: `bd show --json` already expands each one into
  the depended-on bead's whole row.
- What depends on the bead comes from the `bd export` the family read already did.
- The files come from `lib/beadfiles.js`'s `surfaceOf`, the same surface the advocate
  checks claims against. Who else is changing them comes from `lib/siblings.js`.
- Earlier work comes from `lib/prior.js`.
- Notes come from `lib/memory.js`'s `notesFor`. It reads the store's index and opens only
  the chosen notes, which is the opposite of `beadcause-memory notes` with no argument.

**Long text goes to a file, not the transcript.** A comment, description or notes field
over 150 lines or 12,000 bytes is written to `<tmp>/b7e-context/<bead>/` (or `--out`).
The bytes are copied as they came from `bd --json`, so nothing is re-wrapped. The report
prints the path and a summary instead: line and byte counts, the rows, columns and header
if it reads as a delimited table, and the span of ISO dates in it. That is the
`sp-6bt.1` case: a 1246-row CSV becomes three lines and a file that is clean CSV.

**Every added section is best-effort.** If `gh` is not logged in, or a checkout cannot be
resolved, that one section says so and why, and the rest of the report still arrives.
The one refusal is a bead that does not exist (exit 4), the same as `b7e-orient`.

`Bash(b7e-context:*)` reaches `DEFAULT_TOOL_LIST` through the `@grant read` in its own
header. It writes nothing except the spilled copies under `os.tmpdir()`, the same
allowance `b7e-show` has. See `bin/b7e-context`, `lib/context.js` and
`test/b7econtext.mjs`.

**It is the first command of every work and effort-worker brief** (`bc-dgx7.4`).
`workPromptFor` and `planPromptFor` in `lib/session.js` used to render this repo's notes
and the family's debriefs into the brief at launch, and to tell the session to run
`bd show` and `bd comments`. They now open `Start:` with `b7e-context -w <ws> -b <bead>`
(see `contextStart`) and carry instructions, not data. On bc-dgx7.4 itself that took the
work brief from 34,552 to 31,724 bytes and the planner brief from 15,432 to 12,548. The
3,663 bytes of inlined notes and debriefs are gone, and about 830 bytes of instruction
were added. A bead with no notes and no debriefs gets a brief about 830 bytes longer than
before. `test/land.mjs` and `test/planbrief.mjs` assert the call and that nothing handed
in is inlined.
