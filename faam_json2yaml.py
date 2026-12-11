#!/usr/bin/env python3
"""
Convert legacy FAAM JSON entities (./data/old-json) into kblight YAML files.

Mappings used:
  ./data/mappings/yaml_properties2lod.csv   faam_property -> yaml_property
  ./data/mappings/yaml_classes2lod.csv      faam_object_type -> yaml_class
  ./data/mappings/iiif_mapping.json         library permalink -> IIIF manifest URL

Usage (from project root):
  python faam_json2yaml.py                   # convert everything
  python faam_json2yaml.py --fetch-iiif      # also download IIIF manifests
  python faam_json2yaml.py --out data/yaml   # change output folder
"""
import argparse
import calendar
import csv
import json
import re
import sys
import urllib.error
import urllib.request
from urllib.parse import quote, unquote, urlparse
from collections import Counter
from pathlib import Path

import yaml

# --------------------------------------------------------------------------- #
# Configuration
# --------------------------------------------------------------------------- #
JSON_DIR = Path("data/old-json")
MAP_DIR = Path("data/mappings")
SCORES_DIR = Path("data/faam/assets/scores")
THUMBS_DIR = Path("data/faam/assets/thumbs")
IIIF_CACHE_DIR = Path("data/faam/iiif")
DEFAULT_OUT = Path("data/yaml")
REPORT_DIR = Path("data/reports")
TODO_REPORT = REPORT_DIR / "manifestations_without_assets.csv"
LEGACY_BNF_REPORT = (
    REPORT_DIR / "bnf_manifestations.csv"
)  # previous report name: still read for filled-in values
UNRESOLVED_REPORT = REPORT_DIR / "unresolved_references.csv"
EMPTY_PLACEHOLDERS = {
    "",
    "not available",
    "n/a",
    "none",
}  # permalink values meaning "no link"
ISSUES_REPORT = REPORT_DIR / "data_quality_issues.csv"

# Base URI of entities in the knowledge base: every entity reference becomes {value: BASE_URL + id, label}
# (same value as base_url in import_yaml_data.py; override with --base-url)
BASE_URL = "https://nicholascornia89.github.io/faam/entity/"
# Prefix local paths with './' (e.g. ./data/faam/assets/scores/<FAAM_ID>)
DOT_PREFIX_THUMBNAILS = (
    True  # set False to leave 'thumbnails' as data/faam/assets/thumbs/...
)
# Literal string values meaning "no value" (not applied to label/aliases/description/note)
PLACEHOLDER_VALUES = {"not available", "n/a", "na"}
# Properties whose text is whitespace-normalised
TEXT_CLEAN_PROPS = {"label", "aliases"}
DATE_PROPERTIES = {"date_of_birth", "date_of_death"}
# Entities may reference themselves only through these properties (e.g. Monaco -> country -> Monaco)
SELF_REFERENCE_ALLOWED = {"country"}
COMMONS_FILE_BASE = (
    "https://commons.wikimedia.org/w/index.php?title=Special:Redirect/file/"
)

# Used only if the property is absent from yaml_properties2lod.csv
EXTRA_PROPERTIES = {
    "CPDL ID": {"yaml_property": "identifier", "wd_pid": ""},
}

# Properties written as a single value instead of a list
SINGLE_VALUED = {
    "id",
    "uuid_num",
    "label",
    "description",
    "class",
    "nodegoat_id",
    "FAAM_ID",
    "permalink",
    "call_number",
    "abbreviation",
}

# Canonical URI for Wikidata entities AND properties: http://www.wikidata.org/entity/{Q or P ID}
WIKIDATA_ENTITY = "http://www.wikidata.org/entity/"
WIKIDATA_BASE_VARIANTS = (
    {  # variants found in the legacy data -> rewritten to canonical
        "http://wwww.wikidata.org/entity/",
        "https://www.wikidata.org/entity/",
        "http://wikidata.org/entity/",
        "https://wikidata.org/entity/",
    }
)
# Valid shape of the identifier itself (checked before building the URI). Source -> regex.
# Invalid ones (e.g. VIAF IDs corrupted into scientific notation '6,47E+34') are dropped and reported.
IDENTIFIER_PATTERNS = {
    "Wikidata": r"Q\d+",
    "VIAF": r"\d+",
    "GeoNames": r"\d+",
    "RISM": r"(people|institutions|sources)/\d+",  # value is the path below https://rism.online/
}
IDENTIFIER_SOURCES = {
    "qid": "Wikidata",
    "VIAF ID": "VIAF",
    "RISM ID": "RISM",
    "IMSLP ID": "IMSLP",
    "GeoNames ID": "GeoNames",
    "CPDL ID": "CPDL",
}


# --------------------------------------------------------------------------- #
# Mapping loaders
# --------------------------------------------------------------------------- #
def load_property_map():
    with open(MAP_DIR / "yaml_properties2lod.csv", newline="", encoding="utf-8") as fh:
        return {r["faam_property"]: r for r in csv.DictReader(fh)}


def load_class_map():
    with open(MAP_DIR / "yaml_classes2lod.csv", newline="", encoding="utf-8") as fh:
        return {r["faam_object_type"]: r["yaml_class"] for r in csv.DictReader(fh)}


def lookup_property(key, pmap):
    return pmap.get(key) or EXTRA_PROPERTIES.get(key)


# --------------------------------------------------------------------------- #
# IIIF
# --------------------------------------------------------------------------- #
class IIIFResolver:
    """Turns a library permalink (viewer URL) into an IIIF manifest URL."""

    def __init__(self, mapping_path):
        self.rules = []
        with open(mapping_path, encoding="utf-8") as fh:
            for rule in json.load(fh):
                for tmpl in rule["viewer_urls"]:
                    self.rules.append((rule, self._compile(tmpl, rule["id_regex"])))

    @staticmethod
    def _compile(template, id_regex):
        before, after = template.split("{id}")
        before = re.sub(r"^https?", "https?", re.escape(before))  # tolerate http/https
        # tolerate optional trailing path/query/fragment (e.g. Gallica '/f1.item')
        pattern = (
            "^" + before + f"(?P<id>{id_regex})" + re.escape(after) + r"(?:[/?#].*)?$"
        )
        return re.compile(pattern)

    def resolve(self, permalink):
        """Return (manifest_url, library_label) or (None, None)."""
        if not permalink:
            return None, None
        permalink = permalink.strip()
        for rule, rx in self.rules:
            m = rx.match(permalink)
            if m:
                return rule["iiif_url"].replace("{id}", m.group("id")), rule["label"]
        return None, None


def normalise_manual_iiif(value, resolver):
    """Value typed by hand in the BnF report: manifest URL, Gallica viewer URL or bare ark (bpt6k...)."""
    value = (value or "").strip()
    if not value:
        return None
    if re.fullmatch(r"[A-Za-z0-9]+", value):  # bare ark id
        value = f"https://gallica.bnf.fr/ark:/12148/{value}"
    manifest, _ = resolver.resolve(value)
    if manifest:
        return manifest
    return (
        value if value.startswith("http") else None
    )  # assume it already is a manifest URL


def read_csv_flexible(path):
    """Read a CSV edited in Excel: UTF-8 (with/without BOM) or Windows-1252, delimiter , ; or tab."""
    raw = Path(path).read_bytes()
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = raw.decode("cp1252")
    first = text.splitlines()[0] if text.strip() else ""
    delim = max(",;\t", key=first.count)
    rows = csv.DictReader(text.splitlines(), delimiter=delim)
    return [{(k or "").strip(): (v or "").strip() for k, v in r.items()} for r in rows]


def load_manual_iiif():
    """Hand-filled rows of the report: {entity_id: IIIF_manifest}. Also reads the old BnF report."""
    manual = {}
    for path in (LEGACY_BNF_REPORT, TODO_REPORT):  # the new file wins
        if path.exists():
            for r in read_csv_flexible(path):
                if r.get("IIIF_manifest") and r.get("entity_id"):
                    manual[r["entity_id"]] = r["IIIF_manifest"]
    return manual


def write_todo_report(rows, overrides):
    """Rewrite the report, keeping every value typed by hand in IIIF_manifest (even unusable ones)."""
    REPORT_DIR.mkdir(parents=True, exist_ok=True)
    listed = {r["entity_id"] for r in rows}
    for r in rows:
        r["IIIF_manifest"] = overrides.get(r["entity_id"], "")
    for (
        eid,
        value,
    ) in overrides.items():  # rows whose entity is not (or no longer) listed
        if eid not in listed:
            rows.append({"entity_id": eid, "FAAM_ID": "", "IIIF_manifest": value})
    fields = [
        "entity_id",
        "FAAM_ID",
        "label",
        "call_number",
        "library",
        "permalink",
        "IIIF_auto",
        "IIIF_manifest",
    ]
    with open(
        TODO_REPORT, "w", newline="", encoding="utf-8-sig"
    ) as fh:  # BOM: opens cleanly in Excel
        w = csv.DictWriter(fh, fieldnames=fields)
        w.writeheader()
        w.writerows(sorted(rows, key=lambda r: (r.get("FAAM_ID", ""), r["entity_id"])))


def fetch_manifest(url, timeout=30):
    req = urllib.request.Request(
        url, headers={"Accept": "application/json", "User-Agent": "faam-json2yaml/1.0"}
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def manifest_summary(manifest):
    """Small IIIF v2/v3-agnostic summary."""
    items = manifest.get("items") or [
        c for s in manifest.get("sequences", []) for c in s.get("canvases", [])
    ]
    return {"id": manifest.get("id") or manifest.get("@id"), "canvases": len(items)}


# --------------------------------------------------------------------------- #
# Value conversion
# --------------------------------------------------------------------------- #
def dedupe(seq):
    seen, out = set(), []
    for x in seq:
        k = json.dumps(x, sort_keys=True, ensure_ascii=False)
        if k not in seen:
            seen.add(k)
            out.append(x)
    return out


def clean_text(text):
    """Collapse runs of whitespace and strip."""
    return " ".join(str(text).split())


def normalise_date(value):
    """ISO 8601 with reduced precision. Returns (date, recognised).
    '1648-00-00' -> '1648'; '1863-05-00' -> '1863-05'; '18-04-1908' -> '1908-04-18'; '06-1933' -> '1933-06'.
    """
    s = str(value).strip()
    m = re.fullmatch(r"(\d{4})(?:-(\d{1,2})(?:-(\d{1,2}))?)?", s)
    if m:
        y, mo, d = m.groups()
    elif re.fullmatch(r"\d{1,2}-\d{1,2}-\d{4}", s):  # dd-mm-yyyy
        d, mo, y = s.split("-")
    elif re.fullmatch(r"\d{1,2}-\d{4}", s):  # mm-yyyy
        mo, y = s.split("-")
        d = None
    else:
        return s, False
    mo = int(mo) if mo else 0
    d = int(d) if d else 0
    if not 1 <= mo <= 12:
        return y, True
    if not 1 <= d <= calendar.monthrange(int(y), mo)[1]:
        return f"{y}-{mo:02d}", True
    return f"{y}-{mo:02d}-{d:02d}", True


def dotted(path):
    """'data/x' -> './data/x' (leaves ./, ../ and absolute paths alone)."""
    s = Path(path).as_posix()
    return s if s.startswith(("./", "../", "/")) else "./" + s


def entity_uri(entity_id, base_url):
    return base_url.rstrip("/") + "/" + entity_id


def commons_url(base, value):
    """Wikimedia Commons file URL; full URLs (e.g. Google Books) are kept as they are."""
    value = str(value).strip()
    if re.match(r"https?://", value):
        return value
    name = unquote(value)
    name = re.sub(r"^(File|Image):", "", name).replace(" ", "_")
    return (base or COMMONS_FILE_BASE) + quote(name, safe="()!,'*~:@$;")


def external_uri(entry, faam_key):
    """URI of an external identifier, or None if the identifier is empty/invalid."""
    base, value = entry.get("base_url", ""), str(entry.get("value", "")).strip()
    if not value:
        return None
    source = IDENTIFIER_SOURCES.get(faam_key)
    if source in IDENTIFIER_PATTERNS and not re.fullmatch(
        IDENTIFIER_PATTERNS[source], value
    ):
        return None
    if re.match(r"https?://", value):  # value already is a full URL
        uri = value
    else:
        if base in WIKIDATA_BASE_VARIANTS or (
            not base and re.fullmatch(r"[QP]\d+", value)
        ):
            base = WIKIDATA_ENTITY
        if not base:
            return None
        uri = base + value.replace(" ", "_")
    if "wikidata.org" in uri:  # canonical Wikidata URI
        m = re.search(r"([QP]\d+)$", uri)
        uri = WIKIDATA_ENTITY + m.group(1) if m else uri
    return uri.rstrip("/")


def convert_value(entry, yaml_prop, wd_pid, faam_key, report, owner):
    """Convert one JSON value entry. Returns None for empty/invalid values."""
    t, v = entry.get("type"), entry.get("value")
    if v in ("", None):
        return None
    if t == "item":
        return {"id": v, "label": clean_text(entry.get("label", ""))}
    if t == "externalid":
        uri = external_uri(entry, faam_key)
        if uri is None:
            report["issues"].append((owner, "invalid identifier", f"{faam_key}: {v!r}"))
            return None
        if yaml_prop == "identifier":
            return uri  # identifiers are plain URIs
        return {"id": v, "label": clean_text(entry.get("label", "")), "uri": uri}
    if t == "date" or yaml_prop in DATE_PROPERTIES:
        date, ok = normalise_date(v)
        if not ok:
            report["issues"].append(
                (owner, "unrecognised date format", f"{yaml_prop}: {v!r}")
            )
        return date
    if t == "html":
        lines = [l.strip() for l in str(v).splitlines()]
        collapsed = [
            l for i, l in enumerate(lines) if l and (i == 0 or l != lines[i - 1])
        ]
        return "\n".join(collapsed)
    if isinstance(v, str):
        v = v.strip()
        if yaml_prop in TEXT_CLEAN_PROPS:
            v = clean_text(v)
        elif v.lower() in PLACEHOLDER_VALUES:
            return None
    return v


def convert_agent(entry, report, owner):
    """'agent' statement with qualifiers -> contributor entry (internal {id,label} form)."""
    if not entry.get("value"):
        return None
    out = {"id": entry["value"], "label": clean_text(entry.get("label", ""))}
    for q in entry.get("qualifiers", []):
        if q.get("value") in ("", None):
            continue
        name = {"role": "role", "place": "location", "date": "date"}.get(
            q["property"], q["property"]
        )
        if q["type"] == "item":
            out[name] = {"id": q["value"], "label": clean_text(q.get("label", ""))}
        elif q["type"] == "date" or name == "date":
            out[name], ok = normalise_date(q["value"])
            if not ok:
                report["issues"].append(
                    (
                        owner,
                        "unrecognised date format",
                        f"contributor date: {q['value']!r}",
                    )
                )
        else:
            out[name] = q["value"]
    return out


def is_wikidata_ref(entity_id, known_ids):
    """A reference whose id is a Wikidata Q-number with no entity of its own in the knowledge base."""
    return bool(re.fullmatch(r"Q\d+", str(entity_id))) and entity_id not in known_ids


def to_uri_refs(node, base_url, known_ids):
    """Internal {id,label[,uri]} references -> {value: URI, label} (recursively, incl. qualifiers).
    Q-numbers without an entity stay Wikidata URIs; everything else becomes <base_url>/<id>.
    """
    if isinstance(node, list):
        return [to_uri_refs(x, base_url, known_ids) for x in node]
    if isinstance(node, dict):
        if "id" in node and "label" in node:
            if node.get("uri"):
                uri = node["uri"]
            elif is_wikidata_ref(node["id"], known_ids):
                uri = WIKIDATA_ENTITY + node["id"]
            else:
                uri = entity_uri(node["id"], base_url)
            ref = {"value": uri, "label": node["label"]}
            for k, v in node.items():
                if k not in ("id", "label", "uri"):
                    ref[k] = to_uri_refs(v, base_url, known_ids)
            return ref
        return {k: to_uri_refs(v, base_url, known_ids) for k, v in node.items()}
    return node


# --------------------------------------------------------------------------- #
# Entity conversion
# --------------------------------------------------------------------------- #
def convert_entity(
    data, pmap, cmap, resolver, report, labels, overrides, base_url, fetch_iiif=False
):
    meta, stmts, res = data["metadata"], data["statements"], data.get("resources", {})
    owner = data["id"]
    out = {"id": data["id"], "uuid_num": data.get("uuid_num")}

    # --- class ----------------------------------------------------------- #
    otype = meta["object_type"][0]["value"]
    cls = cmap.get(otype)
    if cls is None:
        report["unknown_class"][otype] += 1
        cls = otype
    out["class"] = cls

    identifiers = []
    others = {}

    def handle(section):
        for key, values in section.items():
            if key in ("object_type", "id"):
                continue
            info = lookup_property(key, pmap)
            if info is None:
                report["unmapped_property"][key] += 1
                yprop = re.sub(r"\W+", "_", key.strip().lower())
                wd_pid = ""
            else:
                yprop, wd_pid = info["yaml_property"], info.get("wd_pid", "")
            if key == "agent":
                vals = [
                    a for a in (convert_agent(v, report, owner) for v in values) if a
                ]
                if vals:
                    others["contributor"] = vals
                continue
            converted = [
                c
                for c in (
                    convert_value(v, yprop, wd_pid, key, report, owner) for v in values
                )
                if c is not None
            ]
            if not converted:
                continue
            if yprop == "identifier":
                identifiers.extend(converted)
            elif yprop in SINGLE_VALUED:
                others[yprop] = converted[0]
            else:
                others.setdefault(yprop, []).extend(converted)

    handle(meta)
    handle(stmts)

    # --- tidy metadata --------------------------------------------------- #
    label = others.get("label", "")
    if "aliases" in others:
        al = [a for a in dedupe(others["aliases"]) if a != label]
        if al:
            others["aliases"] = al
        else:
            del others["aliases"]
    for k in ("label", "aliases", "description", "nodegoat_id"):
        if k in others:
            out[k] = others.pop(k)
    if "nodegoat_id" in out:
        try:
            out["nodegoat_id"] = int(str(out["nodegoat_id"]).strip())
            if (
                out["nodegoat_id"] == 0
            ):  # 0 = entity never existed in the old Nodegoat DB
                del out["nodegoat_id"]
                report["nodegoat_zero"] += 1
        except ValueError:
            report["issues"].append(
                (owner, "nodegoat_id is not an integer", repr(out["nodegoat_id"]))
            )
    if identifiers:
        out["identifier"] = dedupe(identifiers)  # plain list of URIs

    # --- manifestation specific: FAAM_ID, assets, IIIF ------------------- #
    faam_id = others.get("FAAM_ID")
    if str(others.get("permalink", "")).strip().lower() in EMPTY_PLACEHOLDERS:
        others.pop("permalink", None)  # e.g. 'not available'
    for k in (
        "FAAM_ID",
        "permalink",
        "call_number",
        "score_format",
        "score_complexity",
        "abbreviation",
        "copyright",
    ):
        if k in others:
            out[k] = others.pop(k)

    if otype == "manifestation" or faam_id:
        permalink = out.get("permalink")
        folder = SCORES_DIR / faam_id if faam_id else None
        has_folder = bool(folder and folder.is_dir())
        auto_url, library = resolver.resolve(permalink)
        manual_url = normalise_manual_iiif(overrides.get(data["id"]), resolver)
        if data["id"] in overrides:
            report["manual_seen"].add(data["id"])
            if not manual_url:
                report["issues"].append(
                    (
                        owner,
                        "manual IIIF_manifest ignored (not a URL)",
                        overrides[data["id"]],
                    )
                )
        manifest_url = manual_url or auto_url  # a hand-filled value wins
        if manual_url:
            library = "manual (report)"
        # permalink but no local scores -> to be completed by hand (IIIF manifest or local images);
        # rows that already carry a manual value are kept so that it is not lost
        if permalink and (not has_folder or manual_url):
            report["todo"].append(
                {
                    "entity_id": data["id"],
                    "FAAM_ID": faam_id or "",
                    "label": label,
                    "call_number": out.get("call_number", ""),
                    "library": urlparse(permalink).netloc,
                    "permalink": permalink,
                    "IIIF_auto": auto_url or "",
                }
            )
        if manifest_url:
            out["IIIF_manifest"] = manifest_url
            report["iiif_resolved"].append((data["id"], library, manifest_url))
            if fetch_iiif and faam_id:
                try:
                    manifest = fetch_manifest(manifest_url)
                    IIIF_CACHE_DIR.mkdir(parents=True, exist_ok=True)
                    (IIIF_CACHE_DIR / f"{faam_id}.json").write_text(
                        json.dumps(manifest, ensure_ascii=False, indent=1),
                        encoding="utf-8",
                    )
                    out["IIIF_summary"] = manifest_summary(manifest)
                except (urllib.error.URLError, ValueError, TimeoutError) as exc:
                    report["iiif_failed"].append((data["id"], manifest_url, str(exc)))

        out["local_asset_path"] = ""
        out["thumbnails"] = ""
        if faam_id:
            folder = SCORES_DIR / faam_id
            out["local_asset_path"] = dotted(folder)
            if not has_folder:
                report["missing_asset_dir"].append(faam_id)
            thumbs = (
                sorted(THUMBS_DIR.glob(f"{faam_id}.*")) if THUMBS_DIR.is_dir() else []
            )
            if thumbs:
                out["thumbnails"] = (
                    dotted(thumbs[0]) if DOT_PREFIX_THUMBNAILS else thumbs[0].as_posix()
                )
            else:
                # fall back to the legacy extension (gif) even if the file is not yet on disk
                legacy = (res.get("thumb") or [{}])[0].get("value", "")
                ext = Path(legacy).suffix or ".gif"
                thumb = THUMBS_DIR / f"{faam_id}{ext}"
                out["thumbnails"] = (
                    dotted(thumb) if DOT_PREFIX_THUMBNAILS else thumb.as_posix()
                )
                report["missing_thumb"].append(faam_id)

    # --- remote images (Wikimedia Commons) ------------------------------- #
    images = dedupe(
        [
            commons_url(r.get("base_url"), r["value"])
            for r in res.get("image", [])
            if r.get("value")
        ]
    )
    if images:
        out["image"] = images

    out.update(others)

    for k, v in out.items():  # the source JSON sometimes repeats a value
        if isinstance(v, list):
            out[k] = dedupe(v)

    children = {k: v for k, v in out.items() if k not in ("id", "label")}
    fill_labels(children, labels, report["unresolved"], owner)

    # self-references (an entity listing itself, e.g. as 'related_to') are dropped and reported
    for k, vals in children.items():
        if isinstance(vals, list) and k not in SELF_REFERENCE_ALLOWED:
            kept = [
                v for v in vals if not (isinstance(v, dict) and v.get("id") == owner)
            ]
            if len(kept) != len(vals):
                report["issues"].append((owner, "self-reference dropped", k))
                out[k] = kept
                if not kept:
                    del out[k]

    # every entity reference -> {value: base_url/id, label}
    for k in list(out):
        if k not in ("id", "label"):
            out[k] = to_uri_refs(out[k], base_url, labels.keys())
    return out


def fill_labels(node, labels, unresolved, owner):
    """Fill empty labels of {id,label} references from the dataset; log ids that do not exist."""
    if isinstance(node, dict):
        if (
            "id" in node
            and "label" in node
            and "uri" not in node
            and isinstance(node["id"], str)
        ):
            if not node["label"] and labels.get(node["id"]):
                node["label"] = labels[node["id"]]
            if node["id"] not in labels and not is_wikidata_ref(node["id"], labels):
                unresolved.add((owner, node["id"], node["label"]))
        for v in node.values():
            fill_labels(v, labels, unresolved, owner)
    elif isinstance(node, list):
        for v in node:
            fill_labels(v, labels, unresolved, owner)


# --------------------------------------------------------------------------- #
# Loading
# --------------------------------------------------------------------------- #
def load_entities(files, skipped):
    """Load JSON entities; tolerate odd files. Entity id falls back to metadata.id, then file name."""
    entities = []
    for f in files:
        try:
            data = json.loads(f.read_text(encoding="utf-8"))
        except (ValueError, UnicodeDecodeError) as exc:
            skipped.append((f.name, f"invalid JSON: {exc}"))
            continue
        if not isinstance(data, dict) or not isinstance(data.get("metadata"), dict):
            skipped.append((f.name, "no 'metadata' object (not an entity?)"))
            continue
        otype = (data["metadata"].get("object_type") or [{}])[0].get("value")
        if not otype:
            skipped.append((f.name, "no metadata.object_type"))
            continue
        if not data.get("id"):
            meta_id = (data["metadata"].get("id") or [{}])[0].get("value")
            data["id"] = meta_id or f.stem
            skipped.append(
                (f.name, f"no top-level 'id' - used '{data['id']}' (loaded anyway)")
            )
            skipped[-1] = skipped[-1] + ("warning",)
        data.setdefault("statements", {})
        data.setdefault("resources", {})
        entities.append(data)
    return entities


# --------------------------------------------------------------------------- #
# Main
# --------------------------------------------------------------------------- #
def main():
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT)
    ap.add_argument(
        "--base-url",
        default=BASE_URL,
        help="base URI of entities (default: %(default)s)",
    )
    ap.add_argument(
        "--fetch-iiif", action="store_true", help="download resolved IIIF manifests"
    )
    args = ap.parse_args()

    pmap, cmap = load_property_map(), load_class_map()
    resolver = IIIFResolver(MAP_DIR / "iiif_mapping.json")
    report = {k: Counter() for k in ("unknown_class", "unmapped_property")}
    report["nodegoat_zero"] = 0
    report.update(
        {
            k: []
            for k in (
                "iiif_resolved",
                "iiif_failed",
                "missing_asset_dir",
                "missing_thumb",
                "todo",
            )
        }
    )
    report["unresolved"] = set()
    report["issues"] = []
    report["manual_seen"] = set()

    files = sorted(JSON_DIR.glob("*.json"))
    if not files:
        sys.exit(f"No JSON files found in {JSON_DIR}")
    args.out.mkdir(parents=True, exist_ok=True)

    skipped = []
    entities = load_entities(files, skipped)
    labels = {
        d["id"]: clean_text((d["metadata"].get("label") or [{}])[0].get("value", ""))
        for d in entities
    }
    overrides = load_manual_iiif()

    for data in entities:
        entity = convert_entity(
            data,
            pmap,
            cmap,
            resolver,
            report,
            labels,
            overrides,
            args.base_url,
            args.fetch_iiif,
        )
        (args.out / f"{data['id']}.yaml").write_text(
            yaml.safe_dump(entity, allow_unicode=True, sort_keys=False, width=100),
            encoding="utf-8",
        )

    print(f"Converted {len(entities)} of {len(files)} JSON files -> {args.out}/")
    for item in skipped:
        kind = "warning" if item[-1] == "warning" else "SKIPPED"
        print(f"  {kind}: {item[0]} - {item[1]}")
    if report["unknown_class"]:
        print(
            "! Classes missing from yaml_classes2lod.csv (raw object_type used):",
            dict(report["unknown_class"]),
        )
    if report["unmapped_property"]:
        print(
            "! Properties missing from yaml_properties2lod.csv:",
            dict(report["unmapped_property"]),
        )
    write_todo_report(report["todo"], overrides)
    filled = sum(1 for r in report["todo"] if overrides.get(r["entity_id"]))
    print(
        f"To-do: {len(report['todo'])} manifestations with a permalink but no scores folder "
        f"-> {TODO_REPORT} ({filled} with IIIF_manifest filled in, "
        f"{sum(1 for r in report['todo'] if not overrides.get(r['entity_id']) and r['IIIF_auto'])} "
        f"auto-resolved, {sum(1 for r in report['todo'] if not overrides.get(r['entity_id']) and not r['IIIF_auto'])} still open)"
    )
    if report["nodegoat_zero"]:
        print(
            f"{report['nodegoat_zero']} entities have no Nodegoat ID (nodegoat_id 0 omitted)"
        )
    if report["issues"]:
        REPORT_DIR.mkdir(parents=True, exist_ok=True)
        with open(ISSUES_REPORT, "w", newline="", encoding="utf-8-sig") as fh:
            w = csv.writer(fh)
            w.writerow(["entity_id", "label", "issue", "detail"])
            for owner, issue, detail in sorted(set(report["issues"])):
                w.writerow([owner, labels.get(owner, ""), issue, detail])
        kinds = Counter(i[1] for i in set(report["issues"]))
        print(
            f"! {len(set(report['issues']))} data-quality issues -> {ISSUES_REPORT}: {dict(kinds)}"
        )
    if report["unresolved"]:
        REPORT_DIR.mkdir(parents=True, exist_ok=True)
        with open(UNRESOLVED_REPORT, "w", newline="", encoding="utf-8-sig") as fh:
            w = csv.writer(fh)
            w.writerow(["entity_id", "referenced_id", "label_in_json"])
            w.writerows(sorted(report["unresolved"]))
        print(
            f"! {len(report['unresolved'])} references point to IDs with no JSON file "
            f"-> {UNRESOLVED_REPORT}"
        )
    manual_ok = sum(
        1 for _, lib, _ in report["iiif_resolved"] if str(lib).startswith("manual")
    )
    print(
        f"IIIF: {len(report['iiif_resolved'])} manifests resolved ({manual_ok} from your report, "
        f"{len(report['iiif_resolved']) - manual_ok} from the library rules)"
    )
    unused = sorted(set(overrides) - report["manual_seen"])
    if unused:
        print(
            f"! {len(unused)} IIIF_manifest rows in the report match no entity (ids: {', '.join(unused[:5])}...)"
        )
    for fid, url, err in report["iiif_failed"]:
        print(f"    fetch failed: {fid}  {url}  ({err})")
    if report["missing_asset_dir"]:
        print(
            f"Note: {len(report['missing_asset_dir'])} score folders not found on disk"
        )
    if report["missing_thumb"]:
        print(f"Note: {len(report['missing_thumb'])} thumbnails not found on disk")


if __name__ == "__main__":
    main()
