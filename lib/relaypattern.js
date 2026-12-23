/**
 * The `relay` pattern: what one named relay in `.beadcause/relays.yaml` may say, and the
 * sentence that refuses one that says something else.
 *
 * It lives apart from lib/relaydefs.js, which reads the file, so that lib/flowlang.js can
 * register it where the registry lives (bc-xl7n.414.4). Registered as a side effect of
 * relaydefs.js, `relay` was in the registry only for a process that happened to import
 * relaydefs.js first, and a module that imported lib/flowlang.js alone was told that
 * `pattern: relay` names something "which nothing registers". This module imports nothing
 * of the flow language's, so flowlang.js can import it without a cycle.
 *
 * Under `relays:` a relay is a relay by position and lib/relaydefs.js calls `relayProblem`
 * itself; under `flows:` it says `pattern: relay` and reaches the same function through the
 * registry. Same keys, same sentences, either way.
 */
import { DEPT_PREFIX, chainIn } from './relay.js';

/** Keys one named relay may state. `packet` is refused loudly rather than ignored. */
export const RELAY_KEYS = new Set(['profile', 'profiles', 'docs', 'filer', 'executive', 'departments']);

/**
 * Keys one department may state. `capacity` is read by `deptCapacityFor` in
 * lib/relaydefs.js, and it is deliberately a **department's** key and nothing above it: a
 * relay-level capacity would be a second spelling of `advocates.perWorkspace.<ws>.maxWorkers`,
 * which is Adam's switch, and an unknown key here refuses the whole file rather than being
 * quietly ignored.
 */
export const DEPT_KEYS = new Set(['name', 'lead', 'members', 'check', 'capacity']);

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * Validate one named relay. Returns a problem sentence, or '' when it is sound.
 *
 * Every message names the relay and the offending key, because the person reading it is
 * looking at a file they wrote and needs to know which line — a sentence that says only
 * "invalid" sends them back to guess.
 */
export function relayProblem(name, def) {
  if (!isObj(def)) return `relay "${name}" is not a block`;
  for (const key of Object.keys(def)) {
    if (key === 'packet') {
      return `relay "${name}" states packet:, which a repo may not set — the packet labels are what make a review packet answerable from a lock screen, so they are the config's and not a branch's`;
    }
    if (!RELAY_KEYS.has(key)) return `relay "${name}" states unknown key "${key}"`;
  }
  if ('profile' in def && typeof def.profile !== 'string') return `relay "${name}" profile: is not a string`;
  if ('filer' in def && typeof def.filer !== 'string') return `relay "${name}" filer: is not a string`;
  if ('docs' in def && !(Array.isArray(def.docs) && def.docs.every((d) => typeof d === 'string'))) {
    return `relay "${name}" docs: is not a list of paths`;
  }
  if ('executive' in def && !(Array.isArray(def.executive) && def.executive.every((r) => typeof r === 'string'))) {
    return `relay "${name}" executive: is not a list of roles`;
  }
  if ('profiles' in def) {
    if (!isObj(def.profiles)) return `relay "${name}" profiles: is not a block`;
    for (const [role, at] of Object.entries(def.profiles)) {
      if (typeof at !== 'string') return `relay "${name}" profiles.${role} is not a path`;
    }
  }
  if (!isObj(def.departments) || !Object.keys(def.departments).length) {
    return `relay "${name}" declares no departments`;
  }
  for (const [key, dept] of Object.entries(def.departments)) {
    if (!key.startsWith(DEPT_PREFIX)) {
      return `relay "${name}" department "${key}" does not start with "${DEPT_PREFIX}" — a department key is matched against every label a bead carries, so an unprefixed one would capture beads that have nothing to do with it`;
    }
    if (!isObj(dept)) return `relay "${name}" department "${key}" is not a block`;
    for (const k of Object.keys(dept)) {
      if (!DEPT_KEYS.has(k)) return `relay "${name}" department "${key}" states unknown key "${k}"`;
    }
    if ('name' in dept && typeof dept.name !== 'string') return `relay "${name}" department "${key}" name: is not a string`;
    if ('lead' in dept && typeof dept.lead !== 'string') return `relay "${name}" department "${key}" lead: is not a string`;
    for (const k of ['members', 'check']) {
      if (k in dept && !(Array.isArray(dept[k]) && dept[k].every((r) => typeof r === 'string'))) {
        return `relay "${name}" department "${key}" ${k}: is not a list of roles`;
      }
    }
    if ('capacity' in dept && !(Number.isInteger(dept.capacity) && dept.capacity >= 0)) {
      return `relay "${name}" department "${key}" capacity: is not a whole number`;
    }
  }
  return '';
}

/**
 * The spec lib/flowlang.js registers as its first core pattern: the validation above, and
 * `chainIn` as what a sound relay expands into.
 */
export const RELAY_PATTERN = Object.freeze({ name: 'relay', keys: RELAY_KEYS, validate: relayProblem, expand: chainIn });
