/**
 * `node scripts/play-assets.mjs` — the Google Play "common visual assets" for the
 * Beadcause listing, rendered rather than drawn by hand so they cannot drift from
 * public/icon.svg and public/style.css.
 *
 * Three assets, and the spec each one is cut to
 * (developer.android.com/google-play/resources/icon-design-specifications):
 *
 *   android/play/icon-512.png                  512x512, 32-bit PNG, sRGB, under 1 MB
 *   android/play/feature-graphic-1024x500.png  1024x500 PNG, under 15 MB
 *   android/play/phone-<n>-<name>.png          1080x1920 (9:16), under 8 MB each
 *
 * ## The one thing that is NOT public/icon.svg
 *
 * The PWA icon rounds its own corners — `rx="112"` on the backing rect. The Play icon
 * must NOT: Play applies a corner radius of 30% of the icon (154px at 512) and its own
 * drop shadow, and baking either in gets them applied twice. So the rect here is a
 * plain square and everything inside it is the same geometry at the same coordinates,
 * which is the whole reason this renders the mark rather than importing a PNG somebody
 * exported once.
 *
 * The mark is safe against that 30% rounding without being moved: the farthest ink is
 * the ascenders — the stem tops at (164,149) and (348,149), 141 from the centre plus a
 * 15 round cap, so 156 on a 512 viewport. The maskable safe circle is radius 205. 49 to
 * spare, and a corner radius takes nothing at all.
 *
 * ## 24-bit, and why that is not a miss
 *
 * Play's page says "32-bit PNG" and, four lines later, says to avoid transparency.
 * These come out 24-bit RGB, because Chrome flattens the alpha channel away when the
 * composite is fully opaque — which every surface here is, deliberately. Both were
 * tried: overriding the default background to transparent and letting CSS paint the
 * ground changes nothing in the output, so there is no no-op CDP call left here
 * pretending otherwise. A 24-bit PNG is what the spec's second sentence actually asks
 * for and Play takes it; the "32-bit" wording is about the format, not a floor.
 *
 * ## Why headless Chrome and not a converter
 *
 * There is no rsvg-convert or ImageMagick on this Mac, and adding one to render an SVG
 * this repo already ships would be a dependency for one command a year. Chrome is here,
 * scripts/helpers/chrome.mjs already owns launching it on an unguessable port and taking
 * it away again, and it is the same renderer the browser checks measure with — so what
 * these assets show is what the app shows.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { toQuestion } from '../lib/decision.js';
import { launchChrome } from './helpers/chrome.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'android', 'play');

/* The palette, lifted from public/style.css's dark scheme so the store and the app
   are one design rather than two that resemble each other. */
const C = {
  bg: '#0b0f14',
  surface: '#141a22',
  line: '#263140',
  text: '#e6edf5',
  prose: '#c3d1e0',
  muted: '#8ba0b6',
  accent: '#5eead4',
};
const SANS = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, sans-serif';
const MONO = 'ui-monospace, SFMono-Regular, Menlo, monospace';

/**
 * The four strokes of the lockup, at the source's own coordinates.
 *
 * `scale` is about (256,256) and it is the one liberty taken with public/icon.svg,
 * so it is worth saying why it is not drift. The PWA icon is sized for a *maskable*
 * purpose — a circular mask, safe radius 205 — and the launcher vector is sized
 * tighter still, for the 66dp of 108dp a launcher guarantees. Play masks far more
 * gently than either: a 30% corner radius, which on a centred mark takes nothing.
 * Cut to the circle it will never be cropped by, the mark lands at 42% of the canvas
 * and reads as timid beside every other icon in a search result. Play's own guidance
 * asks logo-based artwork to sit on the keyline grid rather than shrink to a safe
 * circle, so the store cut is scaled up to about 60%.
 *
 * The arithmetic, so the next person can move it without re-deriving: the farthest
 * ink is the ascender caps at 156 from the centre (141 out, plus a 15 round cap), and
 * the bounding box is 214 square. At 1.45 that is 226 and 310 — 61% of 512, still 30
 * short of the 256 inscribed circle, and comfortably inside Play's rounded corner
 * (the corner arc is centred (358,358) r=154; the mark's most diagonal ink lands 86
 * from that centre).
 */
const strokes = (ink, scale) => `
  <g transform="translate(256,256) scale(${scale}) translate(-256,-256)"
     fill="none" stroke="${ink}" stroke-width="30" stroke-linecap="round" stroke-linejoin="round">
    <path d="M164 149 V253"/>
    <circle cx="198" cy="219" r="34"/>
    <circle cx="314" cy="219" r="34"/>
    <path d="M348 149 V253"/>
    <path d="M224.5 301.15 A34 34 0 1 0 224.5 356.85"/>
    <path d="M287 295 H341 L287 363 H341"/>
  </g>`;

/** The lockup with no ground, for laying over something that already has one. */
const glyph = (px, { ink = C.accent, scale = 1.45 } = {}) => `
<svg width="${px}" height="${px}" viewBox="0 0 512 512" xmlns="http://www.w3.org/2000/svg">
  ${strokes(ink, scale)}
</svg>`;

/** The same lockup on its own square ground. Unrounded — see the header. */
const mark = (px, { ground = C.bg, ink = C.accent, scale = 1.45 } = {}) => `
<svg width="${px}" height="${px}" viewBox="0 0 512 512" xmlns="http://www.w3.org/2000/svg">
  <rect width="512" height="512" fill="${ground}"/>
  ${strokes(ink, scale)}
</svg>`;

const page = (w, h, body, extraCss = '') => `<!doctype html><meta charset="utf-8">
<style>
  *{margin:0;padding:0;box-sizing:border-box}
  html,body{width:${w}px;height:${h}px;overflow:hidden;background:${C.bg}}
  body{font-family:${SANS};color:${C.text};-webkit-font-smoothing:antialiased}
  ${extraCss}
</style>${body}`;

/* ------------------------------------------------------------------ the icon */

const iconHtml = () => page(512, 512, `<div style="width:512px;height:512px">${mark(512)}</div>`);

/* -------------------------------------------------------- the feature graphic

   1024x500, and Play crops and overlays it in more places than it shows it whole —
   so the mark and the wordmark sit left of centre inside generous margins, and
   nothing load-bearing goes within 64px of an edge. No screenshot inside it, which
   Play's own guidance asks for, and no text smaller than 20px, because the most
   common place this is seen is a few hundred pixels wide. */

const featureHtml = () => page(1024, 500, `
<div class="wrap">
  <div class="glow"></div>
  <div class="row">
    <div class="badge">${glyph(168)}</div>
    <div class="copy">
      <h1>Beadcause</h1>
      <p class="tag">Answer your agents' questions from your phone.</p>
      <p class="sub">The diagram, the images and the links that make a decision
        answerable &mdash; not a line of text and two buttons.</p>
    </div>
  </div>
  <div class="chips">
    <span class="chip"><i></i>bd human &rarr; phone</span>
    <span class="chip"><i></i>over Tailscale</span>
    <span class="chip"><i></i>answer unblocks the agent</span>
  </div>
</div>`, `
  .wrap{position:relative;width:1024px;height:500px;padding:60px 72px;
        background:radial-gradient(1100px 520px at 12% -18%, #16303a 0%, ${C.bg} 62%);
        display:flex;flex-direction:column;justify-content:center;gap:34px;overflow:hidden}
  /* One soft accent bloom behind the mark. It is the only non-flat thing here: a
     feature graphic that is pure flat dark reads as an unfinished placeholder at
     listing size, and a gradient is the cheapest fix that survives cropping. */
  .glow{position:absolute;left:-90px;top:-120px;width:520px;height:520px;border-radius:50%;
        background:radial-gradient(circle, rgba(94,234,212,.16) 0%, rgba(94,234,212,0) 68%)}
  .row{position:relative;display:flex;align-items:center;gap:42px}
  .badge{flex:none;width:168px;height:168px;border-radius:38px;background:${C.surface};
         border:1px solid ${C.line};display:grid;place-items:center}
  .copy{min-width:0}
  h1{font-size:74px;line-height:1;letter-spacing:-.025em;font-weight:700;color:${C.text}}
  .tag{margin-top:16px;font-size:30px;line-height:1.25;font-weight:600;color:${C.accent};
       letter-spacing:-.01em}
  .sub{margin-top:12px;font-size:22px;line-height:1.4;color:${C.muted};max-width:600px}
  .chips{position:relative;display:flex;gap:14px;flex-wrap:wrap}
  .chip{display:inline-flex;align-items:center;gap:9px;padding:10px 18px;border-radius:999px;
        background:rgba(94,234,212,.07);border:1px solid rgba(94,234,212,.22);
        font-family:${MONO};font-size:20px;color:${C.prose};white-space:nowrap}
  .chip i{width:8px;height:8px;border-radius:50%;background:${C.accent};flex:none}
`);

/* --------------------------------------------------------- phone screenshots

   Play wants 2-8 of these at 16:9 or 9:16, each side 320..3840. The app's own phone
   viewport is 393x852, which is 9:19.5 — so a raw screen capture is the wrong shape
   and would be rejected. Rather than squeeze the app into a 9:16 window it was never
   designed for, each capture is composited onto a 1080x1920 canvas with a caption,
   which is what a store listing wants anyway.

   ## These are fixtures, and that is not a shortcut

   The obvious way to get these is to point Chrome at the live daemon on this Mac. It
   is also the one way that must not be used: a Play listing is public, and the live
   tracker holds real bead titles from real work. So this stands up the same kind of
   fixture server scripts/absorb-check.mjs uses — synthetic issues run through the
   real `toQuestion`, served to the real public/ — and the screenshots are of the
   actual app rendering invented content. Reproducible, publishable, and still honest
   about what the app looks like. */

const WS = 'demo';

/* Ages, not dates. The card prints "25d ago" from a fixed timestamp, which makes a
   store screenshot look like a stale demo the moment it is a month old; minutes ago
   is both truer to what the app is for and permanently right. */
const agoISO = (mins) => new Date(Date.now() - mins * 60_000).toISOString();

const DEMO_ISSUES = [
  {
    id: 'dm-4c2a',
    title: 'Gross or net in the fee report?',
    issue_type: 'task',
    status: 'open',
    priority: 1,
    created_at: agoISO(9),
    updated_at: agoISO(4),
    comment_count: 0,
    dependent_count: 2,
    description: [
      'The ledger already nets the processor fee before it writes a row, so showing',
      'gross here means re-deriving it from two tables that can disagree.',
      '',
      '```decision',
      'question: Should the fee report show gross or net?',
      'options:',
      '  - id: net',
      '    label: Net',
      '    hint: matches the ledger, nothing to re-derive',
      '    response: "Net — the ledger already nets the fee before it writes a row."',
      '    recommended: true',
      '  - id: gross',
      '    label: Gross',
      '    hint: matches the invoices, needs a second read',
      '    response: "Gross, so it reconciles against the invoices."',
      '```',
    ].join('\n'),
  },
  {
    id: 'dm-8f31',
    title: 'Two panes, or one pane with a filter?',
    issue_type: 'feature',
    status: 'open',
    priority: 2,
    created_at: agoISO(26),
    updated_at: agoISO(18),
    comment_count: 1,
    dependent_count: 0,
    description: [
      'Both shapes are one afternoon. The difference is what happens on the sixth',
      'source, which is where the current screen already struggles.',
      '',
      '```mermaid',
      'flowchart LR',
      '  A[incoming] --> B{route}',
      '  B -->|owned| C[my queue]',
      '  B -->|shared| D[team queue]',
      '  C --> E[answer]',
      '  D --> E',
      '```',
      '',
      '```decision',
      'question: Two panes, or one pane with a filter?',
      'options:',
      '  - id: filter',
      '    label: One pane, filtered',
      '    hint: scales past six sources; one empty state to design',
      '    response: "One pane with a filter — it is the shape that survives a sixth source."',
      '    recommended: true',
      '  - id: panes',
      '    label: Two panes',
      '    hint: reads faster today, awkward at six',
      '    response: "Two panes."',
      '```',
    ].join('\n'),
  },
  {
    id: 'dm-1b07',
    title: 'Retry the webhook, or fail it loudly?',
    issue_type: 'bug',
    status: 'open',
    priority: 0,
    created_at: agoISO(71),
    updated_at: agoISO(63),
    comment_count: 0,
    dependent_count: 1,
    description: [
      'The provider returns 502 for about a minute after a deploy. A silent retry',
      'hides a real outage; failing loudly pages someone for a deploy.',
      '',
      '```decision',
      'question: Retry the webhook, or fail it loudly?',
      'options:',
      '  - id: backoff',
      '    label: Retry with backoff',
      '    hint: rides out a deploy, hides a short outage',
      '    response: "Retry with backoff, and alert only after the third failure."',
      '    recommended: true',
      '  - id: loud',
      '    label: Fail loudly',
      '    hint: never hides an outage, pages on every deploy',
      '    response: "Fail loudly."',
      '```',
    ].join('\n'),
  },
];

const DEMO_QUESTIONS = DEMO_ISSUES.map((i) => ({ ...toQuestion(WS, i), comments: [] }));

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
};

function serveFixture() {
  const PUBLIC = path.join(ROOT, 'public');
  const server = http.createServer((req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    const json = (body, code = 200) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (p === '/api/questions') {
      return json({
        questions: DEMO_QUESTIONS,
        workspaces: [WS],
        spaces: [],
        scope: 'human',
        summary: { questions: DEMO_QUESTIONS.length, sessions: 0, proposals: 0 },
      });
    }
    if (p === '/api/question') return json(DEMO_QUESTIONS[0]);
    if (p.startsWith('/api/')) return json({});
    const file = path.join(PUBLIC, p === '/' ? 'index.html' : p.replace(/^\/+/, ''));
    if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      return res.writeHead(404).end('no');
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

/* The frame. Caption above, whole phone screen below — nothing bleeds off, because a
   store screenshot that cuts its own content reads as a rendering bug at thumbnail
   size, which is the only size most people ever see it at. */
const SHOT_VP = { width: 393, height: 820, dpr: 2 };
const frameHtml = (dataUri, caption, lede) => page(1080, 1920, `
<div class="wrap">
  <div class="glow"></div>
  <header>
    <div class="brand">${glyph(44)}<span>Beadcause</span></div>
    <h2>${caption}</h2>
    <p>${lede}</p>
  </header>
  <div class="device"><img src="${dataUri}" alt=""></div>
</div>`, `
  .wrap{position:relative;width:1080px;height:1920px;
        background:radial-gradient(900px 700px at 50% -12%, #16303a 0%, ${C.bg} 58%);
        display:flex;flex-direction:column;align-items:center;overflow:hidden}
  .glow{position:absolute;top:-260px;left:50%;transform:translateX(-50%);
        width:900px;height:640px;border-radius:50%;
        background:radial-gradient(circle, rgba(94,234,212,.13) 0%, rgba(94,234,212,0) 70%)}
  header{position:relative;padding:72px 84px 0;text-align:center}
  .brand{display:inline-flex;align-items:center;gap:12px;margin-bottom:26px;
         font-size:26px;font-weight:600;color:${C.muted};letter-spacing:.01em}
  .brand svg{display:block}
  h2{font-size:56px;line-height:1.14;font-weight:700;letter-spacing:-.022em;color:${C.text}}
  header p{margin-top:16px;font-size:27px;line-height:1.4;color:${C.muted}}
  header code{font-family:${MONO};font-size:24px;color:${C.accent};
              background:rgba(94,234,212,.09);border-radius:6px;padding:2px 8px}
  .device{position:relative;margin-top:44px;width:723px;height:1508px;border-radius:42px;
          overflow:hidden;background:${C.bg};
          border:1px solid ${C.line};box-shadow:0 34px 90px rgba(0,0,0,.55)}
  .device img{display:block;width:100%;height:100%;object-fit:cover;object-position:top center}
`);

/* ------------------------------------------------------------------- driving */

async function shoot(session, html, { width, height, dpr = 1, out }) {
  await session.send('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: dpr, mobile: false,
  });
  await session.send('Page.navigate', { url: `data:text/html;charset=utf-8,${encodeURIComponent(html)}` });
  await new Promise((r) => setTimeout(r, 450));
  const { data } = await session.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, Buffer.from(data, 'base64'));
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const evalJs = async (s, expr) => {
  const r = await s.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'eval failed');
  return r.result.value;
};

/** Capture the live app at phone size and return it as a data URI. */
async function capturePhone(s, base, { open = null } = {}) {
  await s.send('Emulation.setDeviceMetricsOverride', {
    width: SHOT_VP.width, height: SHOT_VP.height, deviceScaleFactor: SHOT_VP.dpr, mobile: true,
  });
  // `?t=` is how the app takes a token (public/app.js bootToken) — without one it
  // draws the "Access token" gate instead of the list, which is a true screenshot of
  // the wrong thing.
  await s.send('Page.navigate', { url: `${base}?t=demo` });
  await sleep(1500);
  // Land on Questions. The app opens on whichever pill localStorage last held, which
  // in a fresh profile is My Epics — empty here, and not what the listing is about.
  await evalJs(s, `(() => {
    const pill = [...document.querySelectorAll('button, [role=button], .pill, a')]
      .find((n) => /questions/i.test(n.textContent || ''));
    if (pill) pill.click();
    return !!pill;
  })()`);
  // Long enough for the "1 of 3" scroll pill to fade. It is real UI and it is
  // transient, so catching it is catching the app mid-blink — and it lands squarely
  // over the first option, which is the thing the screenshot is of.
  await sleep(2600);
  if (open) {
    // Tap the card by its title rather than by an nth-child: the list order is the
    // fixture's business and a positional selector would silently shoot the wrong one.
    await evalJs(s, `(() => {
      const want = ${JSON.stringify(open)};
      const el = [...document.querySelectorAll('button, a, [role=button], li, article, .card')]
        .find((n) => (n.textContent || '').includes(want));
      if (el) el.click();
      return !!el;
    })()`);
    await sleep(1600);
  }
  const { data } = await s.send('Page.captureScreenshot', { format: 'png' });
  return `data:image/png;base64,${data}`;
}

const SHOTS = [
  {
    name: 'inbox',
    open: null,
    caption: 'Every question your agents are<br>blocked on, in one list.',
    lede: 'A <code>bd human</code> bead on the Mac is a push on your phone, seconds later.',
  },
  {
    name: 'decide',
    open: 'Gross or net in the fee report?',
    caption: 'Answer with a tap.',
    lede: 'The options are the ones the agent offered &mdash; with what each one costs.',
  },
  {
    name: 'diagram',
    open: 'Two panes, or one pane with a filter?',
    caption: 'The diagram that makes it<br>answerable.',
    lede: 'Not a line of text and two buttons &mdash; the drawing, the code and the links.',
  },
];

const main = async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const server = await serveFixture();
  const base = `http://127.0.0.1:${server.address().port}/`;
  const { s, close } = await launchChrome('beadcause-play-');
  const made = [];
  try {
    await s.send('Page.enable');
    await s.send('Runtime.enable');

    made.push(await shoot(s, iconHtml(), {
      width: 512, height: 512, out: path.join(OUT, 'icon-512.png'),
    }));
    made.push(await shoot(s, featureHtml(), {
      width: 1024, height: 500, out: path.join(OUT, 'feature-graphic-1024x500.png'),
    }));

    let n = 0;
    for (const spec of SHOTS) {
      const uri = await capturePhone(s, base, { open: spec.open });
      made.push(await shoot(s, frameHtml(uri, spec.caption, spec.lede), {
        width: 1080, height: 1920,
        out: path.join(OUT, `phone-${++n}-${spec.name}.png`),
      }));
    }
  } finally {
    close();
    server.close();
  }
  for (const f of made) {
    const kb = (fs.statSync(f).size / 1024).toFixed(1);
    console.log(`  · ${path.relative(ROOT, f)}  ${kb} KB`);
  }
};

await main();
