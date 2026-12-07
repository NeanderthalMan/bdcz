### Which API routes a page fetches, and a payload that makes it draw — `b7e-payload`

`bc-ip8t0.80`, from the session audit. `b7e-eyeball --payload` serves any top-level
`"/api/…"` key, but nothing said which keys a page needs or what shape they answer. Four UI
sessions in a row worked it out by hand, each a different way, and each had at least one
failed run:

- `bc-ip8t0.26` grepped `public/app.js`, `config.js` and `spacebar.js` for fetch calls. Its
  shot of `/config` failed with ".space-card matched nothing". The card turned out to be on
  `/settings?p=space`, and it needs *both* `/api/space` (from `spaceDetail()`) and
  `/api/spaces` with a `filter` naming that space. Without both it draws "Pick a group in
  the bar above".
- `bc-ip8t0.56` hand-wrote an `/api/skills` body. The outcomes section did not draw, so it
  went back to `public/skills.js` and `lib/skills.js` to get the shape right.
- `bc-ip8t0.9` decided that driving the shell needed a dozen live routes, and wrote an HTML
  fixture from the render functions instead.
- `bc-ip8t0.8` used `--mount` with a wrong import path (http 404, every selector matched
  nothing) and never eyeballed the integrated page.

```
b7e-payload <page> [--dir <worktree>] [--space <name>] [--live <workspace>] [--out <file.json>] [--json]

b7e-payload /settings?p=space --dir <wt> --out p.json
b7e-eyeball /settings?p=space --dir <wt> --payload p.json
```

**What a page runs** is read from source, without a browser (`lib/payload.js`). The path
goes through the app's own alias table and view hops (`lib/pagealias.js`), so `/skills` is
`skills.html` and `/settings` is the shell on its `config` view. The scan takes every local
`<script src>` and inline script in that document. For a view of the shell it adds the
scripts `public/panelazy.js` injects for that view: `config.js` is not in `index.html` at
all, and missing that is how `/config` matched nothing. It then follows every `import`,
static or dynamic, through the files those reach.

**What they fetch** is every `/api/` literal in those sources, with comments stripped first
(every header here names routes in backticks). The scan over-reaches on purpose: an extra
route costs one `{}`, and a missed one is the "matched nothing" this command exists to end.
Each route gets one status:

| status | meaning |
|---|---|
| `built` | made by a builder in `lib/payload.js`, which calls the **`--dir` tree's** own lib functions — `spaceDetail`, `summarise` + `reconcileFilter`, `skillsView` — against the daemon's config, as the handler does. A worktree that changed `lib/spaces.js` sees its own shape. |
| `live` | copied from the running daemon (`--live <workspace>` picks it, token included). A route the daemon cannot answer falls back to the builder. |
| `empty-{}` | a GET route the server has and nothing builds; `{}`, which is what eyeball answers anyway. Write-only routes are listed here too, and left out of the payload. |
| `unknown` | a family of paths (`/api/bead/${id}`), which no single key can answer, or a path `lib/server.js` has no route at. |

The space a payload describes is `--space` if given. Otherwise it is the picker's saved
space, then the space holding the `--dir` repo, then the first configured space.
`/api/spaces`' `filter` names the same space `/api/space` describes, which is what makes the
settings card draw.

**Adding a builder** belongs in `BUILDERS` in `lib/payload.js`. Add one when a page
draws nothing useful from `{}`; a route whose `{}` draws an honest empty state does not need
one. `test/payload.mjs` checks the acceptance: a route added to a page's fetch calls shows
up in the list.

Exit codes: `0` listed (and written), `2` bad usage, `4` the page serves no file under
`public/`.
