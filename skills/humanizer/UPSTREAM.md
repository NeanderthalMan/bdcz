# humanizer (vendored)

`SKILL.md` and `LICENSE` are copied verbatim from
[blader/humanizer](https://github.com/blader/humanizer) at commit
`772ddef05eaca885ea74a24eb3ff56c96a200a3b` (SKILL.md `version: "5.0.2"`), MIT licensed.

It's pinned so that the prose rules every session follows change only when we choose to
take a new version. Don't edit `SKILL.md` here. To update it, read the upstream diff
first, then copy the new files over and change the commit above. Both files are fetched
and decoded into a fresh temporary directory first, and they move into `skills/humanizer/`
only once both succeeded, so a bad commit or expired auth leaves the old pair in place:

    S=<commit>
    ok=; d=$(mktemp -d) && ok=1
    for f in SKILL.md LICENSE; do
      gh api "repos/blader/humanizer/contents/$f?ref=$S" --jq .content > "$d/$f.b64" &&
        base64 -d "$d/$f.b64" > "$d/$f" &&
        test -s "$d/$f" ||
        { echo "fetching $f at $S failed" >&2; ok=; }
    done
    if [ -n "$ok" ]; then mv "$d/SKILL.md" "$d/LICENSE" skills/humanizer/
    else echo "skills/humanizer/ left as it was" >&2; fi

Put prose rules of our own somewhere else, not in this file, so that an update
never has to merge with them.

How we use it is a rule every session loads: see "Prose" in `claude/beadcause-rules.md`.
