### The live JIRA ticket behind a bead, in one call — `b7e-jira`

`cl-g69e.1`: four sessions on JIRA-mirror beads (`cl-g69e`, `cl-ncep`, `cl-z05y`, `cl-k2ur`)
each fetched the source ticket by hand, four different ways — `acli` text, `acli --json`
piped to python, raw `curl` against REST — asking for different fields each time. Only
`cl-z05y` found out that the description had last been edited on 2026-10-19, which was the
fact that mattered: it meant disposal clauses promised in an 11-18 comment had never
landed. The bead's own description was no help, because the import flattens ADF and drops
lists and tables.

```
b7e-jira cl-z05y                         a bead: its JIRA key comes from external_ref
b7e-jira HEALTH-351 -w architecture      a JIRA key directly
b7e-jira cl-g69e --since 2026-11-01      only comments and status moves from that date on
b7e-jira cl-z05y --json                  the raw issue, changelog and children
```

It prints key, type, status (as JIRA names it, `5: Done`), resolution, assignee, reporter,
created/updated, **`description last edited <date> by <who>`**, the whole description
rendered from ADF to markdown with lists and tables intact, comments newest-first, the
status moves, and the children with a done count. For a bead it appends the bead's own
status and children, and flags `⚑ JIRA says 5: Done but the bead is still open`.

**The key** comes from `external_ref` (`jira-HEALTH-20` or a `/browse/` URL), then
`metadata.source_system`, then a leading key in the title. A bead that mirrors no ticket
exits 4. Without `-w` it uses the first workspace that has the bead.

**Read-only, and the test checks it.** Every request goes through `lib/jira.js`'s `get`,
a GET with no body; `test/jirashow.mjs` reads the source of the command and its library
and fails on any other verb. The credential is `$JIRA_API_TOKEN` (or the workspace's
token file); without one it says `no JIRA credential for <workspace>` and exits 3.

**One thing it cannot see:** the changelog comes from `expand=changelog`, which JIRA caps
at 100 entries. If the ticket has more, the report says the history is truncated, because
the last-edit date it prints may then be older than the real one.
