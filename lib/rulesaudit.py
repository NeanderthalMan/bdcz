#!/usr/bin/env python3
"""
`b7e-rules`'s own extraction harness. `lib/rules.js`'s `extractRules` spawns this — it is
never run by hand, and never named on any allowlist.

Reads one gate script's rule tables WITHOUT trusting it to import cleanly. Gates in a
workspace repo are flat scripts (module-level code, `sys.exit` at the bottom, no `main()`),
so `runpy.run_path` throws the namespace away on exit. This harness instead `exec`s the
compiled source into a dict it owns, swallows `SystemExit` and any other exception, and
reads whatever the script had defined by then — a gate that dies on line 300 still hands
over the tables it built on lines 1-299.

Two sources are combined, because neither is enough alone:

  * the live namespace, for compiled patterns (flags and all) and computed values;
  * the AST, for what no namespace holds — the module docstring, the comment block
    above each table or loop, the line numbers, the literal text of each failure
    message (`fail("...")`, `failures.append(f"...")`), and `for n in (5, 7):` loops
    whose chapter keys are the only record of which file a positive assertion governs.

Always writes a result to `out_path` and never raises.

Usage (cwd must already be the root being checked, exactly as `lib/coversaudit.py`):
    python3 rulesaudit.py <out_path> <gate script> [<gate argv>...]
"""
import ast
import contextlib
import io
import json
import os
import re
import sys

PATTERN = type(re.compile(""))
MAX_TEXT = 400
SINK_NAMES = {"fail", "failures", "fails", "errors", "problems", "violations", "bad", "report"}


def clip(s, n=MAX_TEXT):
    s = s if isinstance(s, str) else repr(s)
    return s if len(s) <= n else s[: n - 1] + "…"


def pat(p):
    return {"pattern": p.pattern if isinstance(p.pattern, str) else repr(p.pattern), "flags": p.flags & ~re.UNICODE}


def entry(table, line, key=None, value=None, message=None, p=None, text=None):
    e = {"table": table, "line": line}
    if key is not None:
        e["key"] = key
    if p is not None:
        e.update(pat(p))
    if text is not None:
        e["text"] = clip(text)
    if message is not None:
        e["message"] = clip(message)
    if value is not None:
        e["value"] = clip(value)
    return e


def is_int(x):
    return isinstance(x, int) and not isinstance(x, bool)


def describe(v):
    """A short human string for a value that is not itself a pattern or a plain string."""
    if isinstance(v, PATTERN):
        return "/%s/" % v.pattern
    if isinstance(v, (list, tuple, set, frozenset)):
        return "[" + ", ".join(describe(x) for x in list(v)[:8]) + (", …" if len(v) > 8 else "") + "]"
    if isinstance(v, dict):
        return "{" + ", ".join("%s: %s" % (describe(k), describe(x)) for k, x in list(v.items())[:6]) + "}"
    return clip(repr(v), 120)


def from_tuple(table, line, t, key=None):
    """One element of a list/tuple table: (pattern, message), (key, text, message), (p, p, message)…"""
    pats = [x for x in t if isinstance(x, PATTERN)]
    strs = [x for x in t if isinstance(x, str)]
    k = key
    if k is None and t and is_int(t[0]):
        k = t[0]
    if pats:
        p = pats[0]
        extra = ["/%s/" % q.pattern for q in pats[1:]]
        msg = strs[-1] if strs else None
        if extra:
            msg = ((msg + "  ") if msg else "") + "[also requires " + ", ".join(extra) + "]"
        return entry(table, line, key=k, p=p, message=msg)
    if strs:
        return entry(table, line, key=k, text=strs[0], message=strs[1] if len(strs) > 1 else None)
    return entry(table, line, key=k, value=describe(t))


def from_value(table, line, v):
    out = []
    if isinstance(v, PATTERN):
        out.append(entry(table, line, p=v))
    elif isinstance(v, dict):
        for k, x in v.items():
            kk = k if is_int(k) else None
            label = None if kk is not None else describe(k)
            if isinstance(x, PATTERN):
                e = entry(table, line, key=kk, p=x)
            elif isinstance(x, (list, tuple, set, frozenset)) and x and all(isinstance(i, (str, PATTERN)) for i in x):
                strs = [i for i in x if isinstance(i, str)]
                pats = [i for i in x if isinstance(i, PATTERN)]
                e = entry(table, line, key=kk, p=pats[0] if pats else None, text=" | ".join(strs) if strs else None,
                          message=("[also " + ", ".join("/%s/" % q.pattern for q in pats[1:]) + "]") if len(pats) > 1 else None)
            elif isinstance(x, tuple):
                e = from_tuple(table, line, x, key=kk)
            else:
                e = entry(table, line, key=kk, value=describe(x))
            if label:
                e["subject"] = clip(label, 120)
            out.append(e)
    elif isinstance(v, (list, tuple, set, frozenset)):
        for x in v:
            if isinstance(x, PATTERN):
                out.append(entry(table, line, p=x))
            elif isinstance(x, tuple):
                out.append(from_tuple(table, line, x))
            elif isinstance(x, str):
                out.append(entry(table, line, text=x))
            elif is_int(x):
                out.append(entry(table, line, key=x))
    return out


def qualifies(v):
    if isinstance(v, PATTERN):
        return True
    if isinstance(v, (list, tuple, set, frozenset)) and v:
        return any(isinstance(x, (PATTERN, tuple)) or isinstance(x, str) for x in v)
    if isinstance(v, dict) and v:
        return True
    return False


def literalish(node):
    """A table is WRITTEN in the source — a literal, a `re.compile(...)` or a `range(...)` — not
    computed from the tree the gate walked (`chapter_prose`, `ovcfg` and friends are run-time data)."""
    if isinstance(node, (ast.List, ast.Tuple, ast.Dict, ast.Set, ast.Constant)):
        return True
    if isinstance(node, ast.Call):
        f = node.func
        nm = f.attr if isinstance(f, ast.Attribute) else getattr(f, "id", "")
        return nm in ("compile", "frozenset", "set", "tuple", "dict", "range", "list")
    return False


def comment_above(lines, lineno):
    """The contiguous `#` block directly above 1-based `lineno`, verbatim."""
    out, i = [], lineno - 2
    while i >= 0 and lines[i].lstrip().startswith("#"):
        out.append(lines[i].strip())
        i -= 1
    return "\n".join(reversed(out))


def key_ints(node, ns):
    """Ints a `for n in <iter>:` ranges over, when the iterable is literal or a named table."""
    try:
        if isinstance(node, ast.Name) and node.id in ns:
            v = ns[node.id]
        else:
            v = ast.literal_eval(node)
        if isinstance(v, dict):
            v = list(v.keys())
        if isinstance(v, range):
            v = list(v)
        v = list(v)
        return v if v and all(is_int(x) for x in v) else None
    except Exception:
        return None


def msg_text(node):
    """Literal text of a message expression: str, f-string (holes shown as {…}), `"..." % x`."""
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    if isinstance(node, ast.JoinedStr):
        return "".join(p.value if isinstance(p, ast.Constant) else "{…}" for p in node.values)
    if isinstance(node, ast.BinOp) and isinstance(node.op, (ast.Mod, ast.Add)):
        return msg_text(node.left)
    return None


def sink_name(func):
    if isinstance(func, ast.Name):
        return func.id if func.id in SINK_NAMES else None
    if isinstance(func, ast.Attribute) and func.attr in ("append", "add"):
        b = func.value
        if isinstance(b, ast.Name) and b.id in SINK_NAMES:
            return b.id + "." + func.attr
    return None


def main():
    out_path, target, target_argv = sys.argv[1], sys.argv[2], sys.argv[3:]
    result = {"mode": "fallback", "reason": None, "docstring": None, "entries": [], "loops": [], "messages": [],
              "tables": [], "verbatim": [], "exitCode": None, "output": ""}
    try:
        with open(target, encoding="utf-8") as f:
            source = f.read()
        lines = source.splitlines()
        tree = ast.parse(source, target)
        result["docstring"] = ast.get_docstring(tree)

        # --- run it, keep the namespace ---------------------------------------------------
        ns = {"__name__": "__main__", "__file__": os.path.abspath(target), "__builtins__": __builtins__}
        buf = io.StringIO()
        old_argv = sys.argv
        sys.argv = [target] + target_argv
        try:
            with contextlib.redirect_stdout(buf), contextlib.redirect_stderr(buf):
                exec(compile(source, target, "exec"), ns)
            result["exitCode"] = 0
        except SystemExit as e:
            c = e.code
            result["exitCode"] = c if isinstance(c, int) else (0 if c is None else 1)
        except BaseException as e:  # noqa: BLE001 — the gate may die anywhere; keep what it built
            result["exitCode"] = 1
            result["reason"] = "gate raised %s: %s" % (type(e).__name__, clip(str(e), 160))
        finally:
            sys.argv = old_argv
        result["output"] = buf.getvalue()[-200000:]

        # --- module-level assignments: which names, which line ----------------------------
        for node in tree.body:
            names = []
            if isinstance(node, ast.Assign):
                names = [t.id for t in node.targets if isinstance(t, ast.Name)]
            elif isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name):
                names = [node.target.id]
            for name in names:
                if not (name.isupper() and len(name) > 2) or name not in ns or not literalish(node.value):
                    continue
                v = ns[name]
                if not qualifies(v):
                    continue
                es = from_value(name, node.lineno, v)
                if es:
                    result["tables"].append({"name": name, "line": node.lineno, "end": getattr(node, "end_lineno", node.lineno),
                                             "comment": comment_above(lines, node.lineno), "count": len(es)})
                    result["entries"].extend(es)
            # `for n in (5, 7):` / `for n, x in NIGHT_SIGHT.items()` — a positive assertion keyed by chapter
            if isinstance(node, ast.For):
                it = node.iter
                if isinstance(it, ast.Call) and isinstance(it.func, ast.Attribute) and it.func.attr in ("items", "keys"):
                    it = it.func.value
                ks = key_ints(it, ns) if (literalish(it) or (isinstance(it, ast.Name) and it.id.isupper())) else None
                if ks:
                    msgs = []
                    for n in ast.walk(node):
                        if isinstance(n, ast.Call) and sink_name(n.func) and n.args:
                            m = msg_text(n.args[0])
                            if m:
                                msgs.append(clip(m, 300))
                    result["loops"].append({"line": node.lineno, "end": getattr(node, "end_lineno", node.lineno), "keys": ks,
                                            "header": lines[node.lineno - 1].strip(),
                                            "comment": comment_above(lines, node.lineno), "messages": msgs})

        # --- every failure message in the file, with its line -----------------------------
        for n in ast.walk(tree):
            if isinstance(n, ast.Call) and sink_name(n.func) and n.args:
                m = msg_text(n.args[0])
                if m:
                    result["messages"].append({"line": n.lineno, "text": clip(m, 600)})

        # --- verbatim fallback for tables the namespace could not give us ------------------
        have = {t["name"] for t in result["tables"]}
        for node in tree.body:
            if isinstance(node, ast.Assign) and isinstance(node.targets[0], ast.Name):
                nm = node.targets[0].id
                if nm.isupper() and len(nm) > 2 and nm not in have and isinstance(node.value, (ast.List, ast.Tuple, ast.Dict, ast.Set, ast.Call)):
                    seg = "\n".join(lines[node.lineno - 1: getattr(node, "end_lineno", node.lineno)])
                    result["verbatim"].append({"name": nm, "line": node.lineno, "text": clip(seg, 1200)})

        if result["entries"] or result["loops"]:
            result["mode"] = "introspected"
        elif result["reason"] is None:
            result["reason"] = "no module-level rule table (pattern list, keyed dict) in the gate's namespace"
    except BaseException as e:  # noqa: BLE001
        result["reason"] = "could not read the gate: %s: %s" % (type(e).__name__, clip(str(e), 160))
    finally:
        with open(out_path, "w") as f:
            json.dump(result, f)


if __name__ == "__main__":
    main()
