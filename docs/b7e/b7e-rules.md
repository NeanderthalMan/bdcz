### What the gates will demand of this file, before a word of it is written — `b7e-rules`

Five delmar sessions (`dv-gr6.15`, `dv-gr6.14`, `dv-k4n.70`, `dv-k4n.73`, `dv-k4n.105`)
each opened a gate's source to reconstruct its rule table by hand — a `grep -n` for
`BANNED|RULES|def `, then two or three `sed -n 'a,bp'` slices — each slicing it
differently, and all of them before writing the file the gate governs. They were not
stuck on *which* gate applies (that is `b7e-covers`); they knew the gate and wanted its
contents: the compiled patterns with their messages, and the positive assertions keyed to
one chapter. Three to five round trips each, for a list the gate could print about itself.

```
b7e-rules -w <workspace> <path>...            what the gates covering each path demand
b7e-rules -w <workspace> --gate <name> <path> only that gate (shown, marked, even if it does not read the path)
b7e-rules -w <workspace> --key 25 <path>      the number the path is keyed by, when its name does not say
b7e-rules --dir <root> <path>...              a checkout directly, no workspace needed
b7e-rules -w <workspace> --json <path>...     one object per path
```

**Which gates apply is `b7e-covers`' answer, reused unchanged** (`lib/covers.js`, same
coverage cache). `lib/rulesaudit.py` then runs each of those gates once, into a namespace it
owns, and reads out what the gate defined — so a gate that calls `sys.exit` at the bottom, or
raises on line 300, still hands over the tables it built before that.

**What comes back, kept apart.** `prohibitions` are table entries with no integer key
(`BANNED`, `CITY_REFERENT`, `ATHIRA_MALE` …): pattern, flags and message, or the literal
string; the gate sweeps every file it covers with them. `keyed` entries carry an integer
(`NIGHT_SIGHT = {8: …}`, `ORDINAL_REVERSIONS = [(25, …)]`) and are returned only when that
integer is one of the path's own numbers — `CHAPTER_25.text.draft1.md` is 25, and `draft1`
is a version, not a key. `loops` are module-level `for n in (5, 7):` over literal integers,
which is how an imperative gate says which chapters a positive assertion governs; each comes
with the comment block above it (where the Entry number lives) and the messages it can emit.
The gate's own exit code comes back too, with only the output lines that name this file.

**A gate whose rules are not in tables is a fallback, never an omission.**
`check_atlas_overlay_wiring.py` keeps its four registration requirements in its docstring
and in `fail("…")` calls. It comes back as `fallback`: why, the docstring, every failure
message with its line, and any other module-level table verbatim.

**Limits.** "Applies to this path" is a heuristic where it filters (numbers in the file
name); prohibitions are never filtered, so the failure direction is too much, not too
little. Run-time data a gate builds from the tree (`chapter_prose`, `ovcfg`) is
deliberately not reported — only names written as literals in the source, in upper case.

Exit codes: `0` a report, whether or not the gate would pass. `1` a path no gate reads, or an
unknown `--gate`. `2` refused — bad usage, or no manifest recognises the repo.

Not on `DEFAULT_TOOL_LIST` — same reason as `b7e-covers`: it runs the repo's gate scripts, and
a cold coverage cache costs what a full `b7e-checks` run costs.
