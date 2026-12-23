/**
 * The flow language: the registry of **patterns** a repo's `.beadcause/` file may declare,
 * and the two header keys, `version:` and `uses:`, that say which language it is written in.
 *
 * bc-7um40 asked whether beadcause should adopt Open Agent Spec for its workflows. The
 * spike (docs/agentspec-spike.md) found it could carry the graphs and understood almost
 * nothing in them, and Adam ruled on bc-xl7n.401 for a native language instead, grown out
 * of `.beadcause/relays.yaml`. This file is its first step (bc-7um40.2).
 *
 * **What a pattern is.** A relay never stated a graph. It states who is in a department and
 * who checks, and `chainIn` (lib/relay.js) derives the order: draft, check, revise, file.
 * That is why a chain cannot disagree with the table it came from, and it is the property
 * the language keeps. A pattern is a named kind of declaration: the keys it may state, a
 * validator that turns a bad one into a sentence, and an `expand` that turns a good one into
 * the thing beadcause runs. `relay` is the first, registered at the bottom of this file out
 * of lib/relaypattern.js, so that every reader of the registry sees it whatever else the
 * process imported (bc-xl7n.414.4). Compiling a pattern into the flowchart model is bc-7um40.3; a
 * second core pattern with a runtime of its own is bc-7um40.4.
 *
 * **Core and extensions.** A core pattern has a bare name (`relay`). An extension (a plugin,
 * such as compliance, bc-pcbu2) registers patterns under its own name (`compliance.evidence`),
 * and a file may use one only when it says so: `uses: [compliance@1]`. Using a pattern whose
 * extension the file did not list, or listing an extension that is not installed, or one
 * whose major version differs from the installed one, refuses the whole file. That is the
 * rule lib/relaydefs.js has always applied to an unknown key, for the reason it gives: a
 * typo quietly skipped is a repo that believes it has a workflow and has none.
 *
 * **What a file may never say.** A `.beadcause/` file is a branch's, so anything that lands
 * on the branch (an agent included) can write it. So the language can only take authority
 * away from the config on this Mac, never add to it. Two rules carry that here:
 *
 * - `RESERVED_KEYS` are the config's alone. No pattern may accept one, and registering a
 *   pattern that lists one throws: the mistake is a programmer's, made once, and a test
 *   should fail loudly rather than a file somewhere being quietly allowed to set it.
 *   `packet` is the first, for the reason lib/relaydefs.js gives: the packet labels are what
 *   make a review packet answerable from a lock screen.
 * - `limits` are a pattern's numeric keys that may only **subtract**: a whole number ≥ 0
 *   that its consumer applies as a ceiling inside the config's own limit, never above it
 *   (`capacity` is the model; see `deptCapacityFor`). The registry checks the shape. That a
 *   consumer applies one only as a ceiling is the consumer's to prove, and bc-7um40.5 is
 *   where extension keys get that proof.
 *
 * Nothing here reads a file. lib/relaydefs.js still owns the read, its cost discipline and
 * its cache; this module only answers *is this declaration sound*. The registry is
 * process-wide, and `registryGeneration` changes on every registration so that a cached
 * read made under a different registry is never served.
 */
import { RELAY_PATTERN } from './relaypattern.js';

/** The highest `version:` this beadcause reads. A file with no `version:` is version 1. */
export const LANGUAGE_VERSION = 1;

/** The namespace of the patterns beadcause ships. Always in use; listing it is optional. */
export const CORE = 'core';

/** Keys no pattern may accept, because they are the config's on this Mac and never a branch's. */
export const RESERVED_KEYS = Object.freeze(['packet']);

/** The key a `flows:` entry names its pattern with. Never one of a pattern's own keys. */
export const PATTERN_KEY = 'pattern';

const NAME = /^[a-z][a-z0-9-]*$/;

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/** name → pattern spec. Core patterns by bare name, extension patterns as `<ext>.<name>`. */
const patterns = new Map();
/** extension name → major version. */
const extensions = new Map();
let generation = 0;

/** Changes on every registration, so a read cached under another registry is re-made. */
export const registryGeneration = () => generation;

function addPattern(spec, namespace) {
  const name = String(spec?.name || '');
  const [head, local, ...rest] = name.split('.');
  const ok = namespace === CORE ? NAME.test(name) : head === namespace && NAME.test(local || '') && !rest.length;
  if (!ok) {
    throw new Error(
      namespace === CORE
        ? `core pattern "${name}" must be a bare lowercase name`
        : `extension ${namespace} registers "${name}", which is not "${namespace}.<name>"`,
    );
  }
  if (patterns.has(name)) throw new Error(`pattern "${name}" is already registered`);
  const keys = new Set(spec.keys || []);
  const limits = new Set(spec.limits || []);
  for (const key of [...keys, ...limits]) {
    if (RESERVED_KEYS.includes(key)) {
      throw new Error(`pattern "${name}" accepts "${key}", which is the config's alone and never a file's`);
    }
    if (key === PATTERN_KEY) throw new Error(`pattern "${name}" may not use "${PATTERN_KEY}" as one of its keys`);
  }
  for (const key of limits) keys.add(key);
  patterns.set(name, {
    name,
    namespace,
    keys,
    limits,
    validate: typeof spec.validate === 'function' ? spec.validate : () => '',
    expand: typeof spec.expand === 'function' ? spec.expand : null,
  });
  generation += 1;
}

/**
 * Register a core pattern: `{ name, keys, limits?, validate?, expand? }`.
 *
 * `keys` is every key the pattern may state (besides `pattern:` itself); `limits` the
 * subset that may only subtract; `validate(flowName, def)` returns '' or a sentence naming
 * the flow and the key; `expand` is what the pattern turns a sound declaration into. Throws
 * on a malformed spec, a duplicate, or a reserved key.
 */
export function registerPattern(spec) {
  addPattern(spec, CORE);
}

/**
 * Register an extension: `{ name, major, patterns: [spec] }`. Returns a function that takes
 * it back out, for suites. Its patterns must be named `<name>.<pattern>`. Throws on a
 * malformed name or major, a name already installed, or any pattern `registerPattern` would
 * refuse; nothing is registered if any of them is refused.
 */
export function registerExtension({ name, major, patterns: specs = [] } = {}) {
  const ext = String(name || '');
  if (!NAME.test(ext) || ext === CORE) throw new Error(`extension name "${ext}" must be a lowercase name other than "${CORE}"`);
  if (!Number.isInteger(major) || major < 1) throw new Error(`extension ${ext} major must be a whole number ≥ 1`);
  if (extensions.has(ext)) throw new Error(`extension ${ext} is already installed`);
  const added = [];
  try {
    for (const spec of specs) {
      addPattern(spec, ext);
      added.push(spec.name);
    }
  } catch (err) {
    for (const n of added) patterns.delete(n);
    throw err;
  }
  extensions.set(ext, major);
  generation += 1;
  return () => {
    for (const n of added) patterns.delete(n);
    extensions.delete(ext);
    generation += 1;
  };
}

/** The registered spec for a pattern name, or null. */
export const patternFor = (name) => patterns.get(String(name || '')) || null;

/** Every registered pattern name, sorted. For a listing, and for the docs to point at. */
export const patternNames = () => [...patterns.keys()].sort();

/**
 * Read a document's header: `{ version, uses, problem }`.
 *
 * `version` defaults to 1. `uses` comes back as the extensions the file opted into, as
 * `{ name, major }`, core excluded since it is always in use. `problem` is '' or a sentence.
 * Never throws.
 */
export function readHeader(doc) {
  const out = (problem, version = LANGUAGE_VERSION, uses = []) => ({ version, uses, problem });
  const raw = isObj(doc) ? doc : {};
  let version = LANGUAGE_VERSION;
  if (raw.version !== undefined && raw.version !== null) {
    if (!Number.isInteger(raw.version) || raw.version < 1) return out('version: is not a whole number ≥ 1');
    if (raw.version > LANGUAGE_VERSION) {
      return out(`states version: ${raw.version}, and this beadcause reads up to ${LANGUAGE_VERSION} — update beadcause before relying on this file`);
    }
    version = raw.version;
  }
  if (raw.uses === undefined || raw.uses === null) return out('', version);
  if (!Array.isArray(raw.uses)) return out('uses: is not a list of extensions');
  const uses = new Map();
  for (const entry of raw.uses) {
    if (typeof entry !== 'string') return out('uses: is not a list of extensions');
    const m = /^([a-z][a-z0-9-]*)(?:@(\d+))?$/.exec(entry.trim());
    if (!m) return out(`uses: "${entry}" is not <name>@<major>`);
    const [, ext, majorText] = m;
    const major = majorText === undefined ? null : Number(majorText);
    if (ext === CORE) {
      if (major !== null && major !== LANGUAGE_VERSION) return out(`uses: ${entry}, and core is ${CORE}@${LANGUAGE_VERSION}`);
      continue;
    }
    if (major === null) return out(`uses: "${ext}" names no major version — write ${ext}@<major>, so a newer one cannot change meaning under it`);
    if (uses.has(ext) && uses.get(ext) !== major) return out(`uses: names ${ext} twice, at two majors`);
    const installed = extensions.get(ext);
    if (installed === undefined) return out(`uses: ${ext}@${major}, which is not installed here`);
    if (installed !== major) return out(`uses: ${ext}@${major}, and the installed ${ext} is major ${installed}`);
    uses.set(ext, major);
  }
  return out('', version, [...uses].map(([name, major]) => ({ name, major })));
}

/**
 * Validate one `flows:` entry against the registry. Returns '' or a sentence naming the
 * flow and what is wrong with it. `uses` is `readHeader(doc).uses`. Never throws.
 *
 * The checks run in the order a person fixing the file would want them: the pattern exists
 * and is in use, then nothing reserved, then nothing unknown, then the limits' shape, then
 * the pattern's own validator.
 */
export function flowProblem(flowName, def, uses = []) {
  const at = `flow "${flowName}"`;
  if (!isObj(def)) return `${at} is not a block`;
  const stated = def[PATTERN_KEY];
  // Trimmed once, and everything below reads the trimmed name: relaydefs.js treats padding
  // as legal, so ' audit.evidence' must find both its spec and its namespace (bc-xl7n.414.3).
  const name = typeof stated === 'string' ? stated.trim() : '';
  if (!name) return `${at} names no ${PATTERN_KEY}:`;
  const spec = patternFor(name);
  const ns = name.includes('.') ? name.split('.')[0] : CORE;
  if (ns !== CORE && !uses.some((u) => u.name === ns)) {
    return spec
      ? `${at} uses pattern "${name}", and the file does not list ${ns} under uses:`
      : `${at} uses pattern "${name}", from ${ns}, which the file does not list under uses:`;
  }
  if (!spec) return `${at} names pattern "${name}", which nothing registers`;
  const body = { ...def };
  delete body[PATTERN_KEY];
  for (const key of Object.keys(body)) {
    if (RESERVED_KEYS.includes(key)) return `${at} states ${key}:, which a repo may not set — it is the config's on this Mac`;
    if (!spec.keys.has(key)) return `${at} (pattern ${spec.name}) states unknown key "${key}"`;
  }
  for (const key of spec.limits) {
    if (key in body && !(Number.isInteger(body[key]) && body[key] >= 0)) {
      return `${at} ${key}: is not a whole number — it is a limit, and a limit can only lower what the config allows`;
    }
  }
  try {
    return String(spec.validate(flowName, body) || '');
  } catch (err) {
    return `${at} could not be checked — ${String(err?.message || err).split('\n')[0]}`;
  }
}

/**
 * The core patterns, registered here, beside the registry, rather than as a side effect of
 * whichever module happens to own their validation: a module that imports this file alone
 * must see `relay` (bc-xl7n.414.4). Last in the file, because registration needs the maps
 * above to exist.
 */
registerPattern(RELAY_PATTERN);
