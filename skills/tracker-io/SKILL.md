---
name: tracker-io
description: Reading or writing beads — post a comment, note, debrief or memory from a file instead of a shell argument, make a bd write that survives lock contention, read one raw field back to prove a write landed, confirm a batch of filed beads actually exists, read a bead or a whole tracker from any directory, and check whether the memory store already holds an insight. Use before any bd comment/update/close/remember, when filing several beads, or when a bd call fails on a lock or the wrong workspace.
---

# The tracker — reads and writes that do not misfire

**Never pass prose as a shell argument.** Backticks, `$` and quotes inside double quotes are
expanded by the shell and silently eaten. Write the text to a file (or a quoted heredoc) and
hand over the file.

| When | Run |
|---|---|
| Debrief, note, check-in, tests/risk/left, or a memory on a bead | `b7e-say -w <ws> -b <id> --debrief\|--note <key>\|--remember <key>\|--checkin --file <path>` |
| Any bd write (comment, claim, close…) that must survive contention without double-posting | `b7e-write -w <ws> comment <id> --file <path>` |
| One field, raw — and the readback that proves a write landed | `b7e-field -w <ws> -b <id> <field>` |
| Did that filing batch actually land? | `b7e-filed -w <ws> --from <parent> -f <spec>` |
| A bead from any tracker, by id, from any directory | `b7e-xbead <id>` (`--comments` for the thread) |
| Another workspace's tracker, as bd would show it | `b7e-ws -w <ws> show\|list\|ready\|search …` |
| Which bd call does this? | `b7e-bd` |
| Does the memory store already hold this insight? | `b7e-known -w <ws> --file <path>` |
| Has Adam already ruled on this? | `b7e-ruled -w <ws> "<topic>"` |

`cd` inside one Bash call does not change which workspace bd writes to; `b7e-ws` and
`b7e-xbead` take the workspace by name for that reason.

For anything not in this table: `b7e-which "<your question in plain words>"`.
