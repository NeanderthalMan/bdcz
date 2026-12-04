---
name: new-command
description: Adding a new b7e- command (or any new bin/ command, route, page, module or config key) to beadcause — check the name is free everywhere, generate the house skeleton and test harness, write its registrations instead of typing them, and list what it still owes before an agent can call it. Use when a bead asks for a new b7e-<verb>, when creating a file in bin/, or when asked "add a command for this".
---

# A new command — in the order it is built

| Step | Run |
|---|---|
| Is the name free — bin/, main, open PRs, live worktrees, the tracker? | `b7e-taken b7e-<name> -w beadcause` |
| Does lib/ already do it? | `b7e-already <words>...` |
| The house skeleton (call recorder import included) | `b7e-scaffold b7e-<name> [--workspace-arg] [--json-mode] [--lib]` |
| The house shape of its test suite | `b7e-harness --kind bin --for bin/b7e-<name>` |
| Write the registrations (bin map, grant) | `b7e-register b7e-<name> --kind read\|excluded --why "…"` |
| What does it still owe before an agent can call it? | `b7e-enroll b7e-<name>` · `b7e-owes` |
| Take a command back out (everything above, inverted, one commit) | `b7e-retire b7e-<name> --commit` (dry run without the flag) |
| Prove its new check is red without the fix | `b7e-counterproof` |

Each command also gets `docs/b7e/b7e-<name>.md`, opening with
`### <the question it answers> — \`b7e-<name>\``. That heading is what `b7e-which` ranks on.

For anything not in this table: `b7e-which "<your question in plain words>"`.
