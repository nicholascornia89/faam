#!/usr/bin/env python3
"""
Quality-control utilities for the FAAM YAML files produced by faam_json2yaml.py.
Run them AFTER faam_json2yaml.py and BEFORE the kblight import (they expect the flat YAML layout:
`class`, `label`, `identifier`... at top level; references as {value: <base_url>/<id>, label} or the
legacy {id, label}).

  python faam_yaml_tools.py duplicates   # find entities with the same label -> data/reports/duplicate_labels.csv
  python faam_yaml_tools.py merge        # merge the rows marked action=merge, rewrite all references
  python faam_yaml_tools.py images       # check Wikimedia/remote images and local thumbnails

Typical workflow for duplicates:
  1. `duplicates`  -> open duplicate_labels.csv, review (the 'action' column is pre-filled with
                      'merge' only for groups judged safe; set it to merge/skip for the others,
                      and change canonical_id if you prefer another survivor)
  2. `merge --dry-run`, then `merge`
Note: faam_json2yaml.py rewrites the YAML folder from the JSON: re-run the tools after each conversion
(your decisions in duplicate_labels.csv are preserved between runs; merge_log.csv keeps the history).
"""
import argparse
import csv
import json
import re
import shutil
import socket
import sys
import time
import unicodedata
import urllib.error
import urllib.request
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

import yaml

# --------------------------------------------------------------------------- #
# Configuration
# --------------------------------------------------------------------------- #
YAML_DIR = Path("data/yaml")
REPORT_DIR = Path("data/reports")
DUP_REPORT = REPORT_DIR / "duplicate_labels.csv"
MERGE_LOG = REPORT_DIR / "merge_log.csv"
IMG_REPORT = REPORT_DIR / "broken_images.csv"
IMG_CACHE = REPORT_DIR / ".image_check_cache.json"
BACKUP_DIR = Path("data/yaml_merged_backup")
BASE_URL = (
    "https://nicholascornia89.github.io/faam/entity/"  # same as faam_json2yaml.py
)
USER_AGENT = "faam-yaml-tools/1.0 (https://nicholascornia89.github.io/faam/)"

# --- duplicate policy ------------------------------------------------------- #
NEVER_MERGE = {
    "NotatedMusic"
}  # distinct physical manifestations, even with equal titles
VOCABULARY_CLASSES = {
    "Concept",
    "Annotation",
}  # controlled-vocabulary terms: same label = same term
SELF_REFERENCE_ALLOWED = {"country"}  # an entity may point to itself only through these
CONTEXT_KEYS = (
    "FAAM_ID",
    "creator",
    "country",
    "date_of_birth",
    "date_of_death",
    "place_of_birth",
    "instance_of",
    "form_of_creative_work",
)
ID_FAMILIES = {  # identifier family -> host fragment
    "wikidata": "wikidata.org",
    "viaf": "viaf.org",
    "geonames": "geonames.org",
    "rism": "rism.online",
    "imslp": "imslp.org",
    "cpdl": "cpdl.org",
}


# --------------------------------------------------------------------------- #
# Generic YAML helpers
# --------------------------------------------------------------------------- #
def dump_yaml(data, path):
    Path(path).write_text(
        yaml.safe_dump(data, allow_unicode=True, sort_keys=False, width=100),
        encoding="utf-8",
    )


def load_entities(yaml_dir):
    """{id: {'path', 'data'}} for every YAML in the folder (flat layout expected)."""
    ents, restructured = {}, 0
    for path in sorted(Path(yaml_dir).glob("*.y*ml")):
        data = yaml.safe_load(path.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            continue
        if isinstance(data.get("metadata"), dict) and "label" not in data:
            restructured += 1
            continue
        ents[str(data.get("id") or path.stem)] = {"path": path, "data": data}
    if restructured:
        sys.exit(
            f"{restructured} YAML files look already restructured by kblight (metadata/statements). "
            "Run these tools on the output of faam_json2yaml.py, before the kblight import."
        )
    if not ents:
        sys.exit(f"No YAML entities found in {yaml_dir}")
    return ents


def iter_key(node, key):
    """Yield the value of every occurrence of `key` anywhere in the structure."""
    if isinstance(node, dict):
        for k, v in node.items():
            if k == key:
                yield v
            yield from iter_key(v, key)
    elif isinstance(node, list):
        for v in node:
            yield from iter_key(v, key)


def flatten(value):
    if isinstance(value, list):
        for v in value:
            yield from flatten(v)
    elif (
        isinstance(value, dict)
        and "value" in value
        and not isinstance(value["value"], str)
    ):
        yield from flatten(value["value"])
    else:
        yield value


def norm_label(text):
    return " ".join(unicodedata.normalize("NFC", str(text)).split()).casefold()


def ref_id(item, base_url):
    """Entity id referenced by a {value: URI} or legacy {id, label} dict, else None."""
    if not isinstance(item, dict):
        return None
    v = item.get("value")
    if isinstance(v, str) and v.startswith(base_url):
        return v[len(base_url) :].strip("/")
    if (
        "id" in item
        and "label" in item
        and "uri" not in item
        and isinstance(item["id"], str)
    ):
        return item["id"]
    if isinstance(v, dict):
        return ref_id(v, base_url)
    return None


def walk_refs(node, base_url):
    """All entity ids referenced inside a structure."""
    if isinstance(node, dict):
        rid = ref_id(node, base_url)
        if rid:
            yield rid
        for v in node.values():
            yield from walk_refs(v, base_url)
    elif isinstance(node, list):
        for v in node:
            yield from walk_refs(v, base_url)


def children(data):
    return {k: v for k, v in data.items() if k not in ("id", "label")}


# --------------------------------------------------------------------------- #
# Duplicates: detection
# --------------------------------------------------------------------------- #
class Context:
    def __init__(self, ents, base_url):
        self.ents, self.base_url = ents, base_url
        self.inbound = Counter()
        for eid, e in ents.items():
            for rid in set(walk_refs(children(e["data"]), base_url)):
                if rid != eid:
                    self.inbound[rid] += 1

    def cls(self, eid):
        return self.ents[eid]["data"].get("class")

    def identifiers(self, eid):
        out = set()
        for v in iter_key(self.ents[eid]["data"], "identifier"):
            for x in flatten(v):
                uri = x.get("uri") if isinstance(x, dict) else x
                if isinstance(uri, str) and uri.strip():
                    out.add(uri.strip().rstrip("/"))
        return out

    def refs(self, eid, key):
        out = set()
        for v in iter_key(self.ents[eid]["data"], key):
            for x in flatten(v):
                rid = ref_id(x, self.base_url)
                if rid:
                    out.add(rid)
        return out

    def years(self, eid, key):
        out = set()
        for v in iter_key(self.ents[eid]["data"], key):
            for x in flatten(v):
                m = re.search(r"\d{4}", str(x))
                if m:
                    out.add(m.group(0))
        return out

    def n_fields(self, eid):
        return sum(
            1 for v in self.ents[eid]["data"].values() if v not in (None, "", [], {})
        )

    def context_str(self, eid):
        parts = []
        for key in CONTEXT_KEYS:
            vals = []
            for v in iter_key(self.ents[eid]["data"], key):
                for x in flatten(v):
                    vals.append(
                        str(x.get("label", x.get("value", "")))
                        if isinstance(x, dict)
                        else str(x)
                    )
            if vals:
                parts.append(f"{key}={' | '.join(vals[:3])}")
        return "; ".join(parts)


def family(uri):
    for fam, host in ID_FAMILIES.items():
        if host in uri:
            return fam
    return "other"


def pair_verdict(ctx, a, b):
    """('safe'|'review'|'blocked', reason) for two same-class, same-label entities."""
    cls = ctx.cls(a)
    if cls in NEVER_MERGE:
        return "blocked", "distinct manifestations (never merged)"
    ia, ib = ctx.identifiers(a), ctx.identifiers(b)
    for fam in ID_FAMILIES:
        fa = {u for u in ia if family(u) == fam}
        fb = {u for u in ib if family(u) == fam}
        if fa and fb and not (fa & fb):
            return "blocked", f"different {fam} identifiers"
    if ia & ib:
        return "safe", "shared identifier"

    if cls in VOCABULARY_CLASSES:
        return "safe", "controlled-vocabulary term with the same label"

    if cls == "Agent":
        for key in ("date_of_birth", "date_of_death"):
            ya, yb = ctx.years(a, key), ctx.years(b, key)
            if ya and yb and not (ya & yb):
                return "blocked", f"different {key}"
        evidence = any(
            ctx.years(a, k) & ctx.years(b, k)
            for k in ("date_of_birth", "date_of_death")
        )
        return (
            ("safe", "same birth/death year")
            if evidence
            else ("review", "no shared identifier or dates")
        )

    if cls == "MusicComposition":
        ca, cb = ctx.refs(a, "creator"), ctx.refs(b, "creator")
        if ca and cb:
            return (
                ("safe", "same creator")
                if ca & cb
                else ("blocked", "different creators")
            )
        return "review", "creator missing on one side"

    if cls in ("Location", "Place", "Organization"):
        ca, cb = ctx.refs(a, "country"), ctx.refs(b, "country")
        if ca and cb:
            return (
                ("safe", "same country")
                if ca & cb
                else ("blocked", "different countries")
            )
        return "review", "no shared identifier and no country on one side"

    return "review", "no rule for this class"


class UnionFind:
    def __init__(self, items):
        self.p = {i: i for i in items}

    def find(self, x):
        while self.p[x] != x:
            self.p[x] = self.p[self.p[x]]
            x = self.p[x]
        return x

    def union(self, a, b):
        self.p[self.find(a)] = self.find(b)

    def clusters(self):
        out = defaultdict(list)
        for i in self.p:
            out[self.find(i)].append(i)
        return [sorted(v) for v in out.values() if len(v) > 1]


def choose_canonical(ctx, members):
    """Survivor: has Wikidata, most identifiers, most inbound references, most fields, then lowest id."""

    def score(eid):
        ids = ctx.identifiers(eid)
        return (
            any("wikidata.org" in u for u in ids),
            len(ids),
            ctx.inbound[eid],
            ctx.n_fields(eid),
        )

    best = max(score(m) for m in members)
    return sorted(m for m in members if score(m) == best)[0]


def find_groups(ctx):
    """Yield (status, reason, members) clusters."""
    by_label = defaultdict(list)
    for eid, e in ctx.ents.items():
        by_label[
            (e["data"].get("class"), norm_label(e["data"].get("label", "")))
        ].append(eid)

    for (_cls, _label), members in sorted(
        by_label.items(), key=lambda kv: (str(kv[0][0]), kv[0][1])
    ):
        if len(members) < 2 or not _label:
            continue
        verdict = {}
        for i, a in enumerate(members):
            for b in members[i + 1 :]:
                verdict[(a, b)] = pair_verdict(ctx, a, b)

        def pairs(kind):
            return [(k, v[1]) for k, v in verdict.items() if v[0] == kind]

        # 1) safe clusters
        uf = UnionFind(members)
        for (a, b), _ in pairs("safe"):
            uf.union(a, b)
        used = set()
        for cluster in uf.clusters():
            inner_blocked = [
                (k, r)
                for k, r in pairs("blocked")
                if k[0] in cluster and k[1] in cluster
            ]
            if inner_blocked:
                yield "review", "members conflict (" + inner_blocked[0][
                    1
                ] + ")", cluster
            else:
                why = sorted(
                    {
                        v[1]
                        for k, v in verdict.items()
                        if v[0] == "safe" and k[0] in cluster and k[1] in cluster
                    }
                )
                yield "safe", "; ".join(why), cluster
            used.update(cluster)

        # 2) review clusters among the rest
        rest = [m for m in members if m not in used]
        uf = UnionFind(rest)
        for (a, b), _ in pairs("review"):
            if a in rest and b in rest:
                uf.union(a, b)
        for cluster in uf.clusters():
            why = sorted(
                {
                    v[1]
                    for k, v in verdict.items()
                    if v[0] == "review" and k[0] in cluster and k[1] in cluster
                }
            )
            yield "review", "; ".join(why), cluster
            used.update(cluster)

        # 3) whatever is left and blocked
        rest = [m for m in members if m not in used]
        blocked_reasons = Counter(
            r for (a, b), r in pairs("blocked") if a in rest and b in rest
        )
        if len(rest) > 1 and blocked_reasons:
            yield "blocked", blocked_reasons.most_common(1)[0][0], rest


def cmd_duplicates(args):
    ents = load_entities(args.yaml_dir)
    ctx = Context(ents, args.base_url)

    previous = {}
    if args.report.exists():
        with open(args.report, newline="", encoding="utf-8-sig") as fh:
            previous = {r["entity_id"]: r for r in csv.DictReader(fh)}

    rows, n = [], 0
    for status, reason, members in find_groups(ctx):
        n += 1
        gid = f"G{n:04d}"
        canon = choose_canonical(ctx, members) if status != "blocked" else ""
        for eid in members:
            prev = previous.get(eid)
            row_canon = canon
            if prev and prev.get("canonical_id") in members and status != "blocked":
                row_canon = prev["canonical_id"]  # keep a survivor chosen by hand
            is_dup = bool(row_canon) and eid != row_canon
            action = "merge" if (status == "safe" and is_dup) else ""
            if prev and is_dup and status != "blocked":
                action = prev.get(
                    "action", ""
                )  # keep manual decision (even a blank one)
            rows.append(
                dict(
                    group_id=gid,
                    status=status,
                    reason=reason,
                    entity_id=eid,
                    class_=ctx.cls(eid),
                    label=ents[eid]["data"].get("label", ""),
                    role=("keep" if eid == row_canon else "duplicate")
                    if row_canon
                    else "",
                    canonical_id=row_canon,
                    action=action if is_dup else "",
                    identifiers=" ".join(sorted(ctx.identifiers(eid))),
                    inbound_refs=ctx.inbound[eid],
                    n_fields=ctx.n_fields(eid),
                    context=ctx.context_str(eid),
                )
            )

    # same label, different classes: information only
    by_label = defaultdict(list)
    for eid, e in ents.items():
        by_label[norm_label(e["data"].get("label", ""))].append(eid)
    for label, members in sorted(by_label.items()):
        if label and len(members) > 1 and len({ctx.cls(m) for m in members}) > 1:
            n += 1
            for eid in members:
                rows.append(
                    dict(
                        group_id=f"G{n:04d}",
                        status="cross_class",
                        reason="same label, different classes (not merged)",
                        entity_id=eid,
                        class_=ctx.cls(eid),
                        label=ents[eid]["data"].get("label", ""),
                        role="",
                        canonical_id="",
                        action="",
                        identifiers=" ".join(sorted(ctx.identifiers(eid))),
                        inbound_refs=ctx.inbound[eid],
                        n_fields=ctx.n_fields(eid),
                        context=ctx.context_str(eid),
                    )
                )

    REPORT_DIR.mkdir(parents=True, exist_ok=True)
    fields = [
        "group_id",
        "status",
        "reason",
        "entity_id",
        "class",
        "label",
        "role",
        "canonical_id",
        "action",
        "identifiers",
        "inbound_refs",
        "n_fields",
        "context",
    ]
    with open(args.report, "w", newline="", encoding="utf-8-sig") as fh:
        w = csv.writer(fh)
        w.writerow(fields)
        for r in rows:
            w.writerow([r["class_"] if f == "class" else r[f] for f in fields])

    groups = {(r["group_id"], r["status"]) for r in rows}
    summary = Counter(s for _, s in groups)
    to_merge = sum(1 for r in rows if r["action"] == "merge")
    print(f"{len(ents)} entities scanned -> {args.report}")
    print("groups by status:", dict(summary))
    print(
        f"{to_merge} entities pre-marked 'merge' (status safe). Review the 'review' groups, "
        f"then run: merge"
    )


# --------------------------------------------------------------------------- #
# Duplicates: merge
# --------------------------------------------------------------------------- #
def dedupe_list(items):
    seen, out = set(), []
    for x in items:
        k = json.dumps(x, sort_keys=True, ensure_ascii=False, default=str)
        if k not in seen:
            seen.add(k)
            out.append(x)
    return out


def rewrite_refs(node, redirect, labels, base_url):
    """Point references to merged-away ids to the survivor. Returns True if something changed."""
    changed = False
    if isinstance(node, dict):
        v = node.get("value")
        if isinstance(v, str) and v.startswith(base_url):
            eid = v[len(base_url) :].strip("/")
            if eid in redirect:
                node["value"] = base_url.rstrip("/") + "/" + redirect[eid]
                if "label" in node:
                    node["label"] = labels[redirect[eid]]
                changed = True
        elif (
            "id" in node
            and "label" in node
            and "uri" not in node
            and node["id"] in redirect
        ):
            node["id"], node["label"] = (
                redirect[node["id"]],
                labels[redirect[node["id"]]],
            )
            changed = True
        for k, val in node.items():
            if not (k == "value" and isinstance(val, str)):
                changed |= rewrite_refs(val, redirect, labels, base_url)
    elif isinstance(node, list):
        local = False
        for x in node:
            local |= rewrite_refs(x, redirect, labels, base_url)
        if local:
            node[:] = dedupe_list(node)
        changed |= local
    return changed


def merge_into(canon, src):
    """Merge `src` data into `canon` (in place). Returns list of notes about conflicts."""
    notes = []
    if src.get("label") and src["label"] != canon.get("label"):
        aliases = canon.setdefault("aliases", [])
        if src["label"] not in aliases:
            aliases.append(src["label"])
    sn, cn = src.get("nodegoat_id"), canon.get("nodegoat_id")
    if sn not in (None, 0, "0", cn):
        if cn in (None, 0, "0"):
            canon["nodegoat_id"] = sn  # 0 is a placeholder: prefer the real Nodegoat ID
        else:
            notes.append(f"nodegoat_id {sn} dropped")
    for k, v in src.items():
        if k in ("id", "uuid_num", "class", "label", "nodegoat_id"):
            continue
        cv = canon.get(k)
        if cv in (None, "", [], {}):
            canon[k] = v
        elif isinstance(cv, list):
            for item in v if isinstance(v, list) else [v]:
                if item not in cv:
                    cv.append(item)
        elif cv != v:
            notes.append(f"{k}: kept {cv!r}, dropped {v!r}")
    return notes


def drop_self_refs(data, own_id, base_url):
    for k, vals in list(data.items()):
        if (
            k in ("id", "label")
            or k in SELF_REFERENCE_ALLOWED
            or not isinstance(vals, list)
        ):
            continue
        kept = [v for v in vals if ref_id(v, base_url) != own_id]
        if len(kept) != len(vals):
            data[k] = kept
            if not kept:
                del data[k]


def cmd_merge(args):
    if not args.report.exists():
        sys.exit(f"{args.report} not found: run 'duplicates' first")
    ents = load_entities(args.yaml_dir)
    with open(args.report, newline="", encoding="utf-8-sig") as fh:
        rows = list(csv.DictReader(fh))

    redirect, problems = {}, []
    for r in rows:
        if (r.get("action") or "").strip().lower() != "merge":
            continue
        src, dst = r["entity_id"], (r.get("canonical_id") or "").strip()
        if not dst or src == dst:
            problems.append(
                f"{src}: action=merge but canonical_id empty or equal to itself"
            )
        elif src not in ents or dst not in ents:
            problems.append(f"{src} -> {dst}: id not found in {args.yaml_dir}")
        else:
            if r["status"] in ("blocked", "cross_class"):
                print(
                    f"  warning: forcing merge of {src} -> {dst} ({r['status']}: {r['reason']})"
                )
            if ents[src]["data"].get("class") != ents[dst]["data"].get("class"):
                print(f"  warning: {src} and {dst} have different classes")
            redirect[src] = dst
    # resolve chains a->b->c
    for src in list(redirect):
        seen, cur = {src}, redirect[src]
        while cur in redirect:
            if cur in seen:
                problems.append(f"merge cycle involving {src}")
                break
            seen.add(cur)
            cur = redirect[cur]
        redirect[src] = cur
    if problems:
        sys.exit("Cannot merge:\n  " + "\n  ".join(problems))
    if not redirect:
        print("Nothing to merge (no row with action=merge).")
        return

    labels = {eid: e["data"].get("label", "") for eid, e in ents.items()}
    by_canon = defaultdict(list)
    for s, c in redirect.items():
        by_canon[c].append(s)

    changed = set()
    for eid, e in ents.items():  # 1) rewrite references everywhere
        if rewrite_refs(children(e["data"]), redirect, labels, args.base_url):
            changed.add(eid)
    log = []
    for canon, srcs in by_canon.items():  # 2) fold duplicates into survivors
        for s in sorted(srcs):
            notes = merge_into(ents[canon]["data"], ents[s]["data"])
            log.append(
                (s, canon, ents[s]["data"].get("class"), labels[s], "; ".join(notes))
            )
        drop_self_refs(ents[canon]["data"], canon, args.base_url)
        for k, v in ents[canon]["data"].items():
            if isinstance(v, list):
                ents[canon]["data"][k] = dedupe_list(v)
        changed.add(canon)
    changed -= set(redirect)

    print(
        f"{len(redirect)} entities merged into {len(by_canon)} survivors; "
        f"{len(changed)} YAML files rewritten ({len(changed) - len(by_canon)} only to update references)."
    )
    if args.dry_run:
        print("Dry run: nothing written.")
        return

    args.backup_dir.mkdir(parents=True, exist_ok=True)
    for eid in sorted(changed):
        dump_yaml(ents[eid]["data"], ents[eid]["path"])
    for s in redirect:
        shutil.move(str(ents[s]["path"]), str(args.backup_dir / ents[s]["path"].name))
    REPORT_DIR.mkdir(parents=True, exist_ok=True)
    new_log = not MERGE_LOG.exists()
    with open(
        MERGE_LOG, "a", newline="", encoding="utf-8-sig" if new_log else "utf-8"
    ) as fh:
        w = csv.writer(fh)
        if new_log:
            w.writerow(["merged_id", "canonical_id", "class", "label", "notes"])
        w.writerows(log)
    print(
        f"Removed files moved to {args.backup_dir}/ ; log appended to {MERGE_LOG}. "
        f"Run 'duplicates' again to refresh the report."
    )


# --------------------------------------------------------------------------- #
# Images
# --------------------------------------------------------------------------- #
SIGNATURES = {
    ".gif": lambda h: h[:6] in (b"GIF87a", b"GIF89a"),
    ".png": lambda h: h[:8] == b"\x89PNG\r\n\x1a\n",
    ".jpg": lambda h: h[:3] == b"\xff\xd8\xff",
    ".jpeg": lambda h: h[:3] == b"\xff\xd8\xff",
    ".webp": lambda h: h[:4] == b"RIFF" and h[8:12] == b"WEBP",
}


def check_local(path_str, root):
    p = Path(path_str)
    p = p if p.is_absolute() else Path(root) / p
    if not p.exists():
        return "missing file", None
    if p.is_dir():
        return "is a directory", None
    if p.stat().st_size == 0:
        return "empty file", None
    sig = SIGNATURES.get(p.suffix.lower())
    if sig:
        with open(p, "rb") as fh:
            head = fh.read(16)
        if not sig(head):
            return (
                f"corrupt or not a real {p.suffix.lower()} (bad file signature)",
                None,
            )
    return "", None


def _request(url, method, ua, timeout, extra=None):
    headers = {"User-Agent": ua, **(extra or {})}
    req = urllib.request.Request(url, method=method, headers=headers)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.status, resp.headers.get("Content-Type", "")


def check_remote(url, ua, timeout, retries, delay):
    """('' if ok else problem, http_status)."""
    status = None
    for attempt in range(retries + 1):
        time.sleep(delay)
        try:
            try:
                status, ctype = _request(url, "HEAD", ua, timeout)
            except urllib.error.HTTPError as e:
                if e.code in (400, 403, 405, 501):  # some servers refuse HEAD
                    status, ctype = _request(
                        url, "GET", ua, timeout, {"Range": "bytes=0-0"}
                    )
                else:
                    raise
        except urllib.error.HTTPError as e:
            status = e.code
            if e.code in (429, 500, 502, 503, 504) and attempt < retries:
                wait = e.headers.get("Retry-After", "") if e.headers else ""
                time.sleep(int(wait) if wait.isdigit() else 2 ** (attempt + 1))
                continue
            return f"HTTP {e.code}", e.code
        except (
            urllib.error.URLError,
            socket.timeout,
            TimeoutError,
            ConnectionError,
            ValueError,
        ) as e:
            if attempt < retries:
                time.sleep(2**attempt)
                continue
            return f"network error: {getattr(e, 'reason', e)}", None
        if not ctype.lower().startswith("image/"):
            return f"not an image (Content-Type: {ctype or 'none'})", status
        return "", status
    return "failed", status


def cmd_images(args):
    ents = load_entities(args.yaml_dir)
    cache = {}
    if IMG_CACHE.exists() and not args.recheck:
        cache = json.loads(IMG_CACHE.read_text(encoding="utf-8"))

    targets = []  # (entity_id, field, value)
    for eid, e in ents.items():
        for field in ("image", "thumbnails"):
            for v in iter_key(e["data"], field):
                for x in flatten(v):
                    if isinstance(x, str) and x.strip():
                        targets.append((eid, field, x.strip()))

    results = {}
    remote = sorted({t[2] for t in targets if re.match(r"https?://", t[2])})
    if not args.skip_local:
        for value in {t[2] for t in targets if not re.match(r"https?://", t[2])}:
            results[value] = check_local(value, args.root)
    if not args.skip_remote:
        todo = [u for u in remote if u not in cache]
        print(
            f"Checking {len(todo)} remote images ({len(remote) - len(todo)} OK in cache)..."
        )
        with ThreadPoolExecutor(max_workers=args.workers) as pool:
            futs = {
                pool.submit(
                    check_remote,
                    u,
                    args.user_agent,
                    args.timeout,
                    args.retries,
                    args.delay,
                ): u
                for u in todo
            }
            for i, fut in enumerate(as_completed(futs), 1):
                u = futs[fut]
                problem, status = fut.result()
                results[u] = (problem, status)
                if not problem:
                    cache[u] = {"status": status}
                if i % 100 == 0:
                    print(f"  {i}/{len(todo)}")
        for u in remote:
            results.setdefault(u, ("", cache.get(u, {}).get("status")))
        REPORT_DIR.mkdir(parents=True, exist_ok=True)
        IMG_CACHE.write_text(json.dumps(cache, indent=0), encoding="utf-8")

    rows = []
    for eid, field, value in targets:
        if value in results and results[value][0]:
            problem, status = results[value]
            rows.append(
                [
                    eid,
                    ents[eid]["data"].get("label", ""),
                    ents[eid]["data"].get("class", ""),
                    "remote" if re.match(r"https?://", value) else "local",
                    field,
                    value,
                    problem,
                    status or "",
                ]
            )
    REPORT_DIR.mkdir(parents=True, exist_ok=True)
    with open(IMG_REPORT, "w", newline="", encoding="utf-8-sig") as fh:
        w = csv.writer(fh)
        w.writerow(
            [
                "entity_id",
                "label",
                "class",
                "kind",
                "field",
                "target",
                "problem",
                "http_status",
            ]
        )
        w.writerows(sorted(rows))
    kinds = Counter((r[3], r[6].split(" (")[0]) for r in rows)
    print(
        f"{len(targets)} image references checked, {len(rows)} broken -> {IMG_REPORT}"
    )
    for (kind, problem), n in kinds.most_common():
        print(f"   {kind:6} {problem}: {n}")


# --------------------------------------------------------------------------- #
def main():
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("--yaml-dir", type=Path, default=YAML_DIR)
    ap.add_argument("--base-url", default=BASE_URL)
    sub = ap.add_subparsers(dest="cmd", required=True)

    p = sub.add_parser("duplicates", help="report entities sharing the same label")
    p.add_argument("--report", type=Path, default=DUP_REPORT)
    p.set_defaults(func=cmd_duplicates)

    p = sub.add_parser("merge", help="merge the rows of the report marked action=merge")
    p.add_argument("--report", type=Path, default=DUP_REPORT)
    p.add_argument("--backup-dir", type=Path, default=BACKUP_DIR)
    p.add_argument("--dry-run", action="store_true")
    p.set_defaults(func=cmd_merge)

    p = sub.add_parser("images", help="find broken remote images and local thumbnails")
    p.add_argument(
        "--root",
        type=Path,
        default=Path("."),
        help="folder the local paths are relative to",
    )
    p.add_argument("--skip-remote", action="store_true")
    p.add_argument("--skip-local", action="store_true")
    p.add_argument(
        "--recheck", action="store_true", help="ignore the cache of images found OK"
    )
    p.add_argument("--workers", type=int, default=4)
    p.add_argument(
        "--delay",
        type=float,
        default=0.2,
        help="seconds before each request, per worker",
    )
    p.add_argument("--timeout", type=float, default=20)
    p.add_argument("--retries", type=int, default=2)
    p.add_argument("--user-agent", default=USER_AGENT)
    p.set_defaults(func=cmd_images)

    args = ap.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
