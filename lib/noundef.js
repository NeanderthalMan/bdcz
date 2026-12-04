/**
 * The scope check nothing in this repo had: a name that resolves to no binding,
 * anywhere in `lib/`, `bin/` or `scripts/` — and, since bc-lca3m.8, in the browser's
 * `public/*.js` too (`checkPublic`, at the bottom, which says how a page differs).
 *
 * bc-gdub was `bus is not defined`, thrown out of `settleDeploys` in the live daemon,
 * days after the line that caused it merged. `bus` is a plain local of `createApp` —
 * correct three thousand lines up — and inside `startPoller`, further down the same
 * file, the same object is only reachable as `app.bus`. Nothing here catches that at
 * parse time (`node --check` only parses) and nothing catches it at boot: it fires the
 * first time the sweep that holds the bad line actually runs, which can be days later,
 * on a build nobody is looking at. Every guard this repo had before this file was
 * either a regex over the source — which cannot tell `bus` from `app.bus`, and did
 * not — or a suite that happens to execute the exact line. See test/pollerbus.mjs,
 * which pins this one function by name; this is the general version bc-gdub.1 asked
 * for, and pollerbus.mjs is kept because it also proves the sweep *runs*, which this
 * file deliberately does not attempt.
 *
 * The approach: parse each file with acorn and hand the AST to `eslint-scope` — the
 * same scope-resolution engine ESLint's own `no-undef` rule uses, not a hand-rolled
 * approximation — and read `globalScope.through`: every identifier reference that
 * resolved to no binding in the whole file. `catch` bindings, destructured
 * parameters, `for-of`/`for-in`, hoisted `var`/function declarations, block-scoped
 * `let`/`const`, classes, generators, `arguments` inside ordinary functions — all of
 * it is real scope analysis, not a guess about which of those forms this repo happens
 * to use.
 *
 * The one hand-written part is deciding what counts as a legitimate global, and it is
 * hand-written as little as possible: `runtimeGlobals()` reads
 * `Object.getOwnPropertyNames(globalThis)` from the *same* Node process this check
 * itself runs in — this repo is "type": "module" throughout, so that is exactly the
 * ambient environment every file in lib/, bin/ and scripts/ actually executes under.
 * No `require`, `module`, `__dirname` or bare module names (`fs`, `path`, …) appear in
 * it, because none of those exist as globals in real ESM — which is the point: a file
 * that referenced one of those bare would be just as broken as the `bus` line was, and
 * this catches it the same way.
 */
import fs from 'node:fs';
import path from 'node:path';
import * as acorn from 'acorn';
import * as eslintScope from 'eslint-scope';

/** Where this check looks. Same three directories the bead named. */
export const SCAN_DIRS = ['lib', 'bin', 'scripts'];

// Latest is not a valid ecmaVersion for eslint-scope's `analyze` (acorn accepts
// 'latest'; eslint-scope wants a number, or leaves optional-syntax scopes unresolved
// if it does not recognise the number). Everything this repo's source actually uses —
// top-level await, class fields, optional chaining, `??`, dynamic `import()` — parses
// fine under 2022, and a suite that ran clean at 2022 stays clean at 2022 whatever
// Node version happens to run it.
const ECMA_VERSION = 2022;

/** Every `.js`/`.mjs` file under `dirs` (repo-relative), sorted. */
export function scanFiles(root, dirs = SCAN_DIRS) {
  const out = [];
  for (const dir of dirs) walk(path.join(root, dir), root, out);
  return out.sort();
}

function walk(dir, root, out) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return; // a named dir that does not exist is not this check's problem
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, root, out);
    } else if (/\.m?js$/.test(entry.name)) {
      out.push(path.relative(root, full));
    }
  }
}

/**
 * The real, running environment's own global names — not a hand-typed guess that
 * goes stale the next time a Node release adds one. Cached: it does not change
 * within one process, and every file in a scan asks for it.
 */
let cachedGlobals = null;
export function runtimeGlobals() {
  if (!cachedGlobals) cachedGlobals = new Set(Object.getOwnPropertyNames(globalThis));
  return cachedGlobals;
}

/**
 * Every identifier reference in `source` that resolves to no binding: not declared
 * in the file, not a parameter, not imported, not a known global. Returns
 * `{name, line, column}` (1-based), sorted by position. A file that fails to parse
 * is reported as clean — a syntax error is `node --check`'s surface, not this one's,
 * and this check must never be the reason a broken file reads as "fine".
 */
export function undefinedRefs(source, { globals = runtimeGlobals(), sourceType = 'module' } = {}) {
  // Acorn parses a shebang fine on its own recognisance in recent versions, but
  // `#!` at offset 0 is not otherwise legal ECMAScript — blank it defensively, in a
  // way that cannot shift any line or column a finding is reported against.
  const code = source.startsWith('#!') ? '//' + source.slice(2) : source;

  const scope = globalScopeOf(code, sourceType);
  if (!scope) return [];
  return unresolved(scope.through, globals);
}

/**
 * The file's global scope after real scope analysis, or `null` when it does not parse.
 * `sourceType: 'script'` is what a classic `<script src>` page file is: its top-level
 * declarations land in the one global scope every other script on the page shares, and
 * `globalScope.variables` is exactly that list.
 */
function globalScopeOf(code, sourceType) {
  let ast;
  try {
    ast = acorn.parse(code, { ecmaVersion: ECMA_VERSION, sourceType, locations: true, ranges: true });
  } catch {
    return null;
  }
  try {
    return eslintScope.analyze(ast, {
      ecmaVersion: ECMA_VERSION,
      sourceType,
      ignoreEval: true,
      optimistic: false,
    }).globalScope;
  } catch {
    return null;
  }
}

function unresolved(through, globals) {
  const seen = new Set();
  const out = [];
  for (const ref of through) {
    const { name } = ref.identifier;
    if (globals.has(name)) continue;
    const loc = ref.identifier.loc.start;
    const key = `${name}:${loc.line}:${loc.column}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ name, line: loc.line, column: loc.column + 1 });
  }
  out.sort((a, b) => a.line - b.line || a.column - b.column);
  return out;
}

/**
 * Every finding across `dirs`, as `{file, name, line, column}` — `file` is
 * repo-relative, so a finding is a location you can go straight to.
 */
export function checkTree(root, { dirs = SCAN_DIRS, globals = runtimeGlobals() } = {}) {
  const findings = [];
  for (const file of scanFiles(root, dirs)) {
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    for (const ref of undefinedRefs(source, { globals })) {
      findings.push({ file, ...ref });
    }
  }
  return findings;
}

/**
 * The browser half (bc-lca3m.8): `public/*.js`, which the scan above never reached.
 *
 * bc-rfnr.9.7 left `Boolean(p0s)` in `render` after a clean downmerge across a rename —
 * main had renamed the local to `roots`, the use sat in a region main did not touch, and
 * the whole board threw `ReferenceError` on the empty-list path while every suite passed,
 * because the vm-lift suites that load these files never evaluate that branch. Scope
 * analysis sees it without running anything.
 *
 * Two things differ from the Node scan, and both are about what a page's global scope is:
 *
 * - **Every page file is a classic script, and they share one global scope.** A name
 *   declared at the top level of `report.js` is a bare global inside `app.js` on any page
 *   that loads both. Modelling each HTML page's exact `<script>` list would be tighter but
 *   would also have to know which files the vm-lift suites stitch together; the union of
 *   every page file's top-level names is the light version, and it still catches the
 *   failure this exists for — a local renamed under a use that was not.
 * - **The ambient globals are a browser's**, which this Node process does not have. They
 *   are `runtimeGlobals()` (the language built-ins and the web APIs Node shares, like
 *   `fetch` and `URL`) plus `BROWSER_GLOBALS` below. That list is written by hand and on
 *   purpose kept to what these files actually use: a generous list (`name`, `status`,
 *   `event`, `top`, `origin`, …) would quietly make a typo of any of those resolve.
 *
 * `sw.js` is a service worker — a separate global scope that sees none of the page's
 * names and has its own (`caches`, `clients`, `self`) — so it is checked on its own.
 *
 * Only files directly in `public/`; `public/vendor/` is third-party bundles, gitignored.
 */
export const PUBLIC_DIR = 'public';

/** Workers, each its own global scope: not part of the page union and not given its names. */
export const WORKER_FILES = ['sw.js'];

/**
 * Browser globals the page files use that Node does not define. Add a name here only when
 * it is a real browser global; a name declared in another page file needs nothing here.
 * `d3` is the one vendored bundle referenced bare (graph.js); the others are read off
 * `window`, which needs nothing.
 */
export const BROWSER_GLOBALS = [
  'window', 'document', 'location', 'history', 'localStorage', 'sessionStorage',
  'addEventListener', 'removeEventListener', 'dispatchEvent',
  'requestAnimationFrame', 'cancelAnimationFrame', 'getComputedStyle', 'matchMedia',
  'confirm', 'alert', 'prompt', 'parent', 'self',
  'CSS', 'Audio', 'Image', 'IntersectionObserver', 'MutationObserver', 'ResizeObserver',
  'HTMLElement', 'Element', 'Node', 'CustomEvent', 'KeyboardEvent', 'MouseEvent',
  'DOMParser', 'FileReader', 'FormData', 'Notification', 'EventSource', 'XMLHttpRequest',
  'd3',
];

/** What a service worker sees on top of the language and Node-shared web APIs. */
export const WORKER_GLOBALS = ['self', 'caches', 'clients', 'registration', 'skipWaiting', 'addEventListener', 'importScripts'];

/** Every `.js` file directly in `public/`, sorted — not `public/vendor/`. */
export function publicFiles(root) {
  let entries;
  try {
    entries = fs.readdirSync(path.join(root, PUBLIC_DIR), { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((e) => e.isFile() && e.name.endsWith('.js'))
    .map((e) => e.name)
    .sort();
}

/**
 * Every unresolved reference across `public/*.js`, as `{file, name, line, column}`.
 * `sources` (name → text) overrides what is read from disk, so a check can hand in a
 * broken copy of one file and see it caught against the real rest of the tree.
 */
export function checkPublic(root, { sources = {}, globals = runtimeGlobals() } = {}) {
  const files = publicFiles(root);
  for (const name of Object.keys(sources)) if (!files.includes(name)) files.push(name);
  const scopes = [];
  for (const name of files) {
    const text = sources[name] ?? fs.readFileSync(path.join(root, PUBLIC_DIR, name), 'utf8');
    const scope = globalScopeOf(text, 'script');
    if (scope) scopes.push({ name, scope, worker: WORKER_FILES.includes(name) });
  }

  const pageNames = new Set([...globals, ...BROWSER_GLOBALS]);
  for (const { scope, worker } of scopes) {
    if (!worker) for (const v of scope.variables) pageNames.add(v.name);
  }

  const findings = [];
  for (const { name, scope, worker } of scopes) {
    let known = pageNames;
    if (worker) {
      known = new Set([...globals, ...WORKER_GLOBALS]);
      for (const v of scope.variables) known.add(v.name);
    }
    for (const ref of unresolved(scope.through, known)) {
      findings.push({ file: `${PUBLIC_DIR}/${name}`, ...ref });
    }
  }
  return findings;
}
