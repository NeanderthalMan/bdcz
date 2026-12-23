# Google Play — common visual assets

What the Play Console store listing asks for, generated rather than drawn:

```
node scripts/play-assets.mjs         # write them
node scripts/play-assets-verify.mjs  # check each one against the spec
```

| File | Play's rule | What is here |
|---|---|---|
| `icon-512.png` | 512×512, PNG/JPEG, ≤ 1 MB | 512×512 PNG, 11 KB |
| `feature-graphic-1024x500.png` | 1024×500, PNG/JPEG, ≤ 15 MB | 1024×500 PNG, 130 KB |
| `phone-1-inbox.png` | 2–8 shots, 16:9 or 9:16, sides 320–3840, ≤ 8 MB | 1080×1920 PNG, 355 KB |
| `phone-2-decide.png` | ″ | 1080×1920 PNG, 324 KB |
| `phone-3-diagram.png` | ″ | 1080×1920 PNG, 329 KB |

Spec: <https://developer.android.com/google-play/resources/icon-design-specifications>

## Three things worth knowing before editing these

**The icon is not `public/icon.svg`, and the difference is deliberate.** The PWA icon
rounds its own corners (`rx="112"`); the Play icon must not, because Play applies a
corner radius of 30% and a drop shadow itself, and baking either in gets it twice. The
mark is also scaled up 1.45× from the source: the PWA cut is sized for a *circular*
maskable safe zone, and at that size it reads as timid inside Play's much gentler
rounding. Same geometry, same coordinates, one transform — see the header of
`scripts/play-assets.mjs` for the arithmetic that keeps it inside the corner.

**The screenshots are fixtures, on purpose.** They are the real app — real
`public/app.js`, real stylesheet, real mermaid — rendering three invented questions
served by a fixture daemon inside the script, the same pattern `scripts/*-check.mjs`
uses. Pointing Chrome at the live daemon would be easier and must never be done: a
Play listing is public and the live tracker holds real bead titles from real work.

**They are 24-bit RGB, not 32-bit.** Play's page says "32-bit PNG" and then says to
avoid transparency; Chrome flattens the alpha away because these are fully opaque,
which is what the second sentence actually wants. Not a miss — see the header.

## Still to write, when the listing is filled in

Play also wants text that no script can generate: app name (30 chars), short
description (80), full description (4000), plus a privacy policy URL and the data
safety form. The tagline the feature graphic uses — *"Answer your agents' questions
from your phone"* — is 46 characters and works as the short description's opening.

Note that `AndroidManifest.xml` currently documents this app as sideloaded over
Tailscale with no Play track, and asks for `FOREGROUND_SERVICE_SPECIAL_USE`, which
needs a written Play justification. That is a listing decision, not an asset one.
