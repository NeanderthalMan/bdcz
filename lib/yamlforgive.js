import YAML from 'yaml';

/**
 * YAML written by an agent into a bead: parse it, and when a sentence with a colon in
 * it is what broke it, double-quote that sentence and parse again.
 *
 *     description: One crop-edit round: whole hide coat, teal wools at the neck
 *     response: Render fetches the assets from gdrive4t: at build or container start
 *     question: 'Trinan' names an Askra population and an Oobin population. Which one?
 *
 * All three are well-formed English and none is YAML. The first two read `round:` and
 * `gdrive4t:` as a nested mapping inside a compact one; the third parses `'Trinan'` as
 * the value and then finds a sentence sitting after it. Either way the **whole block**
 * goes. dv-5eu.255 lost a four-option decision to the first: `lib/decision.js` already
 * forgave this, but only on a fixed list of prose keys, and `description` was not on
 * it — and every other block parser (delivery, proposal, amendment, draft, …) forgave
 * nothing at all (bc-8hf00).
 *
 * So the rule is now the same for every key and every parser of bead YAML: a value that
 * carries a `: `, trails a `:`, or is a complete quoted scalar with more sentence after
 * it is wrapped in double quotes, with `\` and `"` escaped.
 *
 * Left alone: a value that is *only* a quoted scalar (with a trailing comment or
 * nothing after it), a block scalar (`|`, `>`) **and every line of its body**, a flow
 * collection, a YAML tag, anchor or alias, and an opening quote with no partner on the
 * line — that last one is the first line of a multi-line quoted scalar, and wrapping it
 * would break a value that was never broken. URLs are untouched too: `https://x` has no
 * colon-space.
 *
 * Only ever runs as a **retry**, after the ordinary parse has already failed, so a
 * block that parses today parses identically tomorrow. When the retry fails as well,
 * the *first* error is the one thrown: the retry quoted lines the author never wrote,
 * so its `at line N, column M` would describe a document that does not exist.
 *
 * A multi-line plain scalar whose colon lands on a continuation line is still a
 * refusal — that line is not a `key: value`, and quoting half a scalar makes the
 * document worse, not better.
 *
 * Not for config files or patches (`team.yaml`, relay defs, `b7e-apply`'s anchor/to):
 * those are hand-maintained or carry code verbatim, where a guessed rewrite would be
 * silently wrong rather than loudly refused.
 */

const KEY_LINE_RE = /^(\s*(?:-\s+)?[A-Za-z_][\w.-]*:[ \t]+)(\S.*?)[ \t]*$/;
const QUOTED_HEAD_RE = /^'(?:[^']|'')*'|^"(?:[^"\\]|\\.)*"/;
const BLOCK_SCALAR_RE = /^[|>][-+0-9]*[ \t]*(?:#.*)?$/;

function needsQuotes(value) {
  const head = QUOTED_HEAD_RE.exec(value);
  if (head) {
    const rest = value.slice(head[0].length).trim();
    return rest !== '' && !rest.startsWith('#');
  }
  if (/^["'|>&*!{[]/.test(value)) return false;
  return /:[ \t]/.test(value) || /:$/.test(value);
}

const indentOf = (line) => /^[ \t]*/.exec(line)[0].length;

/** Double-quote every `key: value` whose value is a sentence YAML cannot read plain. */
export function quoteColonScalars(yamlText) {
  const lines = String(yamlText).split('\n');
  let blockIndent = -1; // >= 0 while inside a block scalar's body
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (blockIndent >= 0) {
      if (line.trim() === '' || indentOf(line) > blockIndent) continue;
      blockIndent = -1;
    }
    const m = KEY_LINE_RE.exec(line);
    if (!m) continue;
    const [, lead, value] = m;
    if (BLOCK_SCALAR_RE.test(value)) {
      blockIndent = indentOf(line);
      continue;
    }
    if (needsQuotes(value)) lines[i] = `${lead}"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  }
  return lines.join('\n');
}

/**
 * `YAML.parse`, with `quoteColonScalars` as a retry. Throws the first parse's error
 * when the retry fails too, so callers keep their existing `catch (err)` unchanged.
 */
export function parseBeadYaml(text) {
  try {
    return YAML.parse(text);
  } catch (err) {
    const fixed = quoteColonScalars(text);
    if (fixed === text) throw err;
    try {
      return YAML.parse(fixed);
    } catch {
      throw err;
    }
  }
}
