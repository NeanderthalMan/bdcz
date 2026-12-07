---
name: before-editing
description: About to change code in beadcause or another bead-tracked repo — find where a symbol is defined, who calls it, whether lib/ already has a function for it, what a module exports, what the gates will demand of a file, and whether a sibling worktree is already changing the same files. Use before writing a new function, renaming or changing a signature, adding an import, or editing a file other sessions may be touching.
---

# Before editing — look first, with one call each

These answer the questions a session otherwise answers with several greps and a guess.

| Question | Run |
|---|---|
| Where is this defined (with its doc comment)? | `b7e-def <name>` |
| Who calls this, who imports this module, is anything wired to it? | `b7e-callers <name>` · `b7e-callers <file> --imports` |
| Does lib/ already have a function for this? | `b7e-already <words>...` |
| What does this module export, and what is each export for? | `b7e-surface <path>` |
| Before adding an import: is it exported, already imported, a cycle? | `b7e-import <symbol> --into <file>` |
| What will the gates demand of this file before I write it? | `b7e-rules -w <ws> <path>` |
| Is another live worktree already changing these files? | `b7e-siblings <path>...` |
| Which sibling bead owns this file? | `b7e-lanes <bead-id> <path>` |
| Which spec paragraphs describe the code I'm changing? | `b7e-describes` |

A hit from `b7e-siblings` means read that worktree's change (`b7e-peek <worktree> <path>`)
before writing your own.

For anything not in this table: `b7e-which "<your question in plain words>"`.
