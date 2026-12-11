#!/usr/bin/env python3
"""
Add the IIIF manifests you typed in data/reports/manifestations_without_assets.csv (column
IIIF_manifest) to the matching YAML files, WITHOUT regenerating them: only the IIIF_manifest entry is
inserted (or replaced) as text, so your manual edits, comments and key order stay untouched.

Where the entry goes
  * flat files (kblight has not run yet): top-level `IIIF_manifest: <url>`, right after
    `local_asset_path` (or, if absent, after `permalink`).
  * restructured files (kblight has run): the path is built from data/mappings/yaml_properties2lod.csv:
    <category>/<yaml_property> of the row whose yaml_property is IIIF_manifest or ends with
    /IIIF_manifest. Examples:
        category=statements, yaml_property=IIIF_manifest              -> statements/IIIF_manifest
        category=statements, yaml_property=has_version/IIIF_manifest  -> statements/has_version/IIIF_manifest
    Missing levels are created. A level that is a list is entered through its LAST item (same rule as
    kblight's append_statement_to_entity). If the IIIF_manifest entry is already a list, the new URL is
    appended to it. The value has the same shape as the IIIF_manifest entries already present in your
    files (plain URL by default). Use --path to override the path.

Accepted values in the CSV: a manifest URL, a viewer URL known to iiif_mapping.json (e.g. a Gallica or
BSB viewer link, converted to its manifest URL) or a bare Gallica ark (bpt6k...).

Usage (project root, next to faam_json2yaml.py):
  python add_iiif_manifests_from_csv.py --dry-run     # show what would change
  python add_iiif_manifests_from_csv.py               # apply
  python add_iiif_manifests_from_csv.py --overwrite   # replace an existing, different IIIF_manifest
  python add_iiif_manifests_from_csv.py --validate    # also download each manifest (needs internet)
"""
import argparse
import copy
import csv
import re
import sys
from pathlib import Path

import yaml

# reuse the exact same parsing rules as the converter
import faam_json2yaml as conv

KEY = "IIIF_manifest"
EMPTY = (None, "", [], {})


# --------------------------------------------------------------------------- #
# Path of the key (from the mapping CSV)
# --------------------------------------------------------------------------- #
def path_from_mapping(csv_path):
    """['statements', ..., 'IIIF_manifest'] from yaml_properties2lod.csv (category + yaml_property)."""
    try:
        with open(csv_path, newline="", encoding="utf-8-sig") as fh:
            for r in csv.DictReader(fh):
                yp = (r.get("yaml_property") or "").strip()
                if yp == KEY or yp.endswith("/" + KEY):
                    cat = (r.get("category") or "statements").strip() or "statements"
                    segs = [s for s in yp.split("/") if s]
                    if segs and segs[0] == cat:
                        segs = segs[1:]
                    return [cat] + segs
    except OSError:
        pass
    return ["statements", KEY]


# --------------------------------------------------------------------------- #
# Data level: what the result must look like (also used to verify the text edit)
# --------------------------------------------------------------------------- #
def is_structured(data):
    return (
        isinstance(data, dict)
        and ("metadata" in data or "statements" in data)
        and "class" not in data
    )


def urls_of(entry):
    if isinstance(entry, str):
        return {entry.strip()}
    if isinstance(entry, dict):
        return urls_of(entry.get("value"))
    if isinstance(entry, list):
        return set().union(*[urls_of(x) for x in entry]) if entry else set()
    return set()


def find_entries(node, path):
    """Every existing value at `path` (looking into all items of intermediate lists)."""
    if not path:
        yield node
    elif isinstance(node, list):
        for x in node:
            yield from find_entries(x, path)
    elif isinstance(node, dict) and path[0] in node:
        yield from find_entries(node[path[0]], path[1:])


def detect_shape(entry):
    if isinstance(entry, dict):
        return "dict"
    if isinstance(entry, list):
        return "list_dict" if entry and isinstance(entry[0], dict) else "list"
    return "scalar"


def shaped(url, shape):
    return {
        "scalar": url,
        "dict": {"value": url},
        "list": [url],
        "list_dict": [{"value": url}],
    }[shape]


def plan(data, path, url, shape, overwrite):
    """(action, expected_data). Actions: unchanged | added | appended | replaced | '!<error message>'."""
    if any(url in urls_of(e) for e in find_entries(data, path)):
        return "unchanged", data
    new = copy.deepcopy(data)
    node = new
    for seg in path[:-1]:
        nxt = node.get(seg)
        if nxt in EMPTY:
            nxt = node[seg] = {}
        if isinstance(nxt, list):
            if not nxt or not isinstance(nxt[-1], dict):
                return f"!'{seg}' is a list without a mapping item to write into", None
            nxt = nxt[-1]
        elif not isinstance(nxt, dict):
            return f"!'{seg}' holds a value, not a mapping", None
        node = nxt
    key = path[-1]
    if key not in node:
        node[key] = shaped(url, shape)
        return "added", new
    existing = node[key]
    if existing in EMPTY:
        node[key] = shaped(url, shape)
        return "replaced", new
    if overwrite:
        node[key] = shaped(url, shape)
        return "replaced", new
    if isinstance(existing, list):
        existing.append({"value": url} if isinstance(existing[0], dict) else url)
        return "appended", new
    return (
        f"!already has a different {KEY} ({', '.join(sorted(urls_of(existing))) or existing}); "
        f"use --overwrite"
    ), None


# --------------------------------------------------------------------------- #
# Text level: minimal, comment-preserving edits of block-style YAML
# --------------------------------------------------------------------------- #
def indent_of(line):
    return len(line) - len(line.lstrip(" "))


class Scope:
    """A block mapping inside the file: lines [lo, hi), keys at `indent`. `dash` = indent of the '- ' of
    the list item when the mapping is a list item (its first key sits on the dash line).
    """

    def __init__(self, lo, hi, indent, dash=None):
        self.lo, self.hi, self.indent, self.dash = lo, hi, indent, dash


def entry_block(lines, start, key_indent):
    """Index just after the entry whose key line is lines[start] (nested lines and list items included)."""
    j = start + 1
    while j < len(lines):
        ln = lines[j]
        if not ln.strip():
            j += 1
            continue
        ind = indent_of(ln)
        if ind > key_indent or (ind == key_indent and ln.lstrip().startswith("- ")):
            j += 1
        else:
            break
    while j > start + 1 and not lines[j - 1].strip():
        j -= 1
    return j


def first_content(lines, j, hi):
    while j < hi and (not lines[j].strip() or lines[j].lstrip().startswith("#")):
        j += 1
    return j


def find_key(lines, sc, key):
    for i in range(sc.lo, sc.hi):
        if sc.dash is not None and i == sc.lo:
            pat = rf"^ {{{sc.dash}}}- {re.escape(key)}\s*:(\s|$)"
        else:
            pat = rf"^ {{{sc.indent}}}{re.escape(key)}\s*:(\s|$)"
        if re.match(pat, lines[i]):
            return i
    return None


def classify(lines, i, end, indent):
    """Kind of the value of the entry at lines[i]: map | list | empty | empty_list | scalar | flow."""
    m = re.match(r"^\s*(?:- )?[^:\s][^:]*:\s*(.*)$", lines[i])
    rest = re.sub(r"\s+#.*$", "", m.group(1)).strip()
    if rest == "":
        j = first_content(lines, i + 1, end)
        if j >= end:
            return "empty", None
        return ("list" if lines[j].lstrip().startswith("- ") else "map"), j
    if rest in ("{}", "null", "~"):
        return "empty", None
    if rest == "[]":
        return "empty_list", None
    if rest[0] in "[{":
        return "flow", None
    return "scalar", None


def descend(lines, sc, key):
    """Enter the mapping stored under `key`. Returns (scope, None) | (None, 'missing') | (None, error)."""
    i = find_key(lines, sc, key)
    if i is None:
        return None, "missing"
    end = entry_block(lines, i, sc.indent)
    kind, j = classify(lines, i, end, sc.indent)
    if kind == "map":
        return Scope(i + 1, end, indent_of(lines[j])), None
    if kind == "list":
        item_indent = indent_of(lines[j])
        starts = [
            k
            for k in range(j, end)
            if indent_of(lines[k]) == item_indent and lines[k].lstrip().startswith("- ")
        ]
        s = starts[-1]
        if not re.match(rf"^ {{{item_indent}}}- [^\s#\-][^:]*:(\s|$)", lines[s]):
            return None, f"the last item of '{key}' is not a mapping"
        return Scope(s, end, item_indent + 2, dash=item_indent), None
    if kind == "empty":
        lines[i] = re.sub(r":\s*(\{\}|null|~)?\s*(#.*)?$", ":", lines[i], count=1)
        return Scope(i + 1, i + 1, sc.indent + 2), None
    return None, f"'{key}' is written inline or holds a plain value; edit by hand"


def dump_lines(value, indent):
    text = yaml.safe_dump(
        value, allow_unicode=True, width=10_000, default_flow_style=False
    )
    return [(" " * indent + ln) if ln else ln for ln in text.rstrip("\n").splitlines()]


def insert_flat(lines, entry_lines):
    """Flat files: right after local_asset_path (or permalink); else at the end."""
    for name in ("local_asset_path", "permalink"):
        for i, ln in enumerate(lines):
            if re.match(rf"{name}\s*:", ln):
                at = entry_block(lines, i, 0)
                lines[at:at] = entry_lines
                return
    lines.extend(entry_lines)


def edit(text, url, path, shape, overwrite):
    """(new_text, action) or (None, message)."""
    data = yaml.safe_load(text)
    if not isinstance(data, dict):
        return None, "not a YAML mapping"
    structured = is_structured(data)
    if not structured:  # flat files: always a plain URL (what the converter writes)
        path, shape = [KEY], "scalar"
    action, expected = plan(data, path, url, shape, overwrite)
    if action == "unchanged":
        return text, "unchanged"
    if action.startswith("!"):
        return None, action[1:]

    eol = "\r\n" if "\r\n" in text else "\n"
    lines = text.splitlines()
    trailing_nl = text.endswith(("\n", "\r\n"))
    last = max((i for i, ln in enumerate(lines) if ln.strip()), default=-1)
    sc = Scope(0, last + 1, 0)

    remaining = list(path)
    while len(remaining) > 1:
        nsc, err = descend(lines, sc, remaining[0])
        if err == "missing":
            break
        if nsc is None:
            return None, err
        sc, remaining = nsc, remaining[1:]

    key = remaining[-1]
    if len(remaining) == 1 and find_key(lines, sc, key) is not None:  # entry exists
        i = find_key(lines, sc, key)
        end = entry_block(lines, i, sc.indent)
        if action == "replaced":
            new = dump_lines({key: shaped(url, shape)}, sc.indent)
            if sc.dash is not None and i == sc.lo:
                new[0] = " " * sc.dash + "- " + new[0][sc.indent :]
            lines[i:end] = new
        elif action == "appended":
            kind, j = classify(lines, i, end, sc.indent)
            if kind != "list":
                return None, f"{KEY} is not a block list; edit by hand"
            ii = indent_of(lines[j])
            item = dump_lines(
                [{"value": url}] if lines[j].lstrip().startswith("- value:") else [url],
                ii,
            )
            lines[end:end] = item
        else:
            return None, "unexpected state; edit by hand"
    else:  # entry (or levels above) missing
        nested = shaped(url, shape)
        for seg in reversed(remaining):
            nested = {seg: nested}
        new = dump_lines(nested, sc.indent)
        if not structured and sc.indent == 0 and len(remaining) == 1:
            insert_flat(lines, new)
        else:
            lines[sc.hi : sc.hi] = new

    new_text = eol.join(lines) + (eol if trailing_nl else "")
    try:  # never write anything but the intended change
        if yaml.safe_load(new_text) != expected:
            raise ValueError("result differs from the intended change")
    except Exception as exc:
        return None, f"could not edit safely ({exc}); file left untouched"
    return new_text, action


# --------------------------------------------------------------------------- #
def main():
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("--yaml-dir", type=Path, default=Path("data/yaml"))
    ap.add_argument("--report", type=Path, default=conv.TODO_REPORT)
    ap.add_argument("--mapping", type=Path, default=conv.MAP_DIR / "iiif_mapping.json")
    ap.add_argument(
        "--properties", type=Path, default=conv.MAP_DIR / "yaml_properties2lod.csv"
    )
    ap.add_argument(
        "--path",
        help="override the path in restructured files, e.g. statements/has_version/IIIF_manifest",
    )
    ap.add_argument(
        "--overwrite",
        action="store_true",
        help="replace an existing, different IIIF_manifest (a list is replaced by the new URL alone)",
    )
    ap.add_argument(
        "--validate",
        action="store_true",
        help="download each manifest and count its canvases",
    )
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    if not args.report.exists():
        sys.exit(f"{args.report} not found")
    path = (
        [s for s in args.path.split("/") if s]
        if args.path
        else path_from_mapping(args.properties)
    )
    if path[-1] != KEY:
        sys.exit(f"the path must end with {KEY}")
    resolver = conv.IIIFResolver(args.mapping)
    rows = conv.read_csv_flexible(args.report)

    # value shape used by kblight: copy it from the first file that already has an IIIF_manifest there
    shape, shape_src = "scalar", None
    for p in sorted(args.yaml_dir.glob("*.y*ml")):
        try:
            data = yaml.safe_load(p.read_text(encoding="utf-8"))
        except (yaml.YAMLError, UnicodeDecodeError):
            continue
        if is_structured(data):
            entry = next((e for e in find_entries(data, path) if e not in EMPTY), None)
            if entry is not None:
                shape, shape_src = detect_shape(entry), p.name
                break
    print(
        f"Layout: restructured files -> {'/'.join(path)} (value shape: {shape}"
        f"{', copied from ' + shape_src if shape_src else ''}); flat files -> top-level {KEY}"
    )

    stats = {"added": 0, "appended": 0, "replaced": 0, "unchanged": 0}
    problems = []
    for r in rows:
        raw, eid = r.get("IIIF_manifest", ""), r.get("entity_id", "")
        if not raw:
            continue
        url = conv.normalise_manual_iiif(raw, resolver)
        yfile = args.yaml_dir / f"{eid}.yaml"
        if not url:
            problems.append((eid, f"not a usable URL: {raw!r}"))
            continue
        if not yfile.exists():
            problems.append((eid, f"no file {yfile}"))
            continue

        if args.validate:
            try:
                info = conv.manifest_summary(conv.fetch_manifest(url))
                print(f"  ok  {eid}: {info['canvases']} canvases")
            except Exception as exc:  # network, JSON, HTTP errors
                problems.append((eid, f"manifest does not load ({exc}): {url}"))
                continue

        new_text, action = edit(
            yfile.read_bytes().decode("utf-8"), url, path, shape, args.overwrite
        )
        if new_text is None:
            problems.append((eid, action))
            continue
        if action != "unchanged" and not args.dry_run:
            yfile.write_bytes(new_text.encode("utf-8"))
        stats[action] += 1

    print(
        ("DRY RUN - " if args.dry_run else "")
        + ", ".join(f"{n} {k}" for k, n in stats.items())
    )
    for eid, msg in problems:
        print(f"  ! {eid}: {msg}")


if __name__ == "__main__":
    main()
