#!/usr/bin/env python3
"""Build a combined graph containing only Annotation nodes and their links."""

import json
from pathlib import Path
from typing import Any


ROOT = Path(__file__).resolve().parent
INPUT_DIR = ROOT / "data" / "graph"
OUTPUT_FILE = ROOT / "data" / "annotation_ontology.json"


def endpoint_id(value: Any) -> str | None:
    """Get an endpoint's ID whether it is a string or an object with an `id`."""
    if isinstance(value, dict):
        value = value.get("id")

    if value is None:
        return None

    return str(value)


def main() -> None:
    if not INPUT_DIR.is_dir():
        raise SystemExit(f"Input directory does not exist: {INPUT_DIR}")

    nodes_by_id: dict[str, dict[str, Any]] = {}
    links_by_key: dict[tuple[str, str, str], dict[str, Any]] = {}

    input_files = sorted(INPUT_DIR.rglob("*.json"))
    if not input_files:
        raise SystemExit(f"No JSON files found under: {INPUT_DIR}")

    for path in input_files:
        try:
            with path.open(encoding="utf-8") as file:
                graph = json.load(file)
        except (OSError, json.JSONDecodeError) as error:
            print(f"Skipping {path}: {error}")
            continue

        if not isinstance(graph, dict):
            print(f"Skipping {path}: expected a JSON object")
            continue

        graph_nodes = graph.get("nodes", [])
        graph_links = graph.get("links", [])

        if not isinstance(graph_nodes, list) or not isinstance(graph_links, list):
            print(f"Skipping {path}: expected `nodes` and `links` arrays")
            continue

        annotation_ids: set[str] = set()

        for node in graph_nodes:
            if not isinstance(node, dict) or node.get("class") != "Annotation":
                continue

            node_id = endpoint_id(node.get("id"))
            if node_id is None:
                print(f"Skipping a node without an ID in {path}")
                continue

            annotation_ids.add(node_id)
            # Keep the first copy encountered if an entity appears in multiple files.
            nodes_by_id.setdefault(node_id, node)

        for link in graph_links:
            if not isinstance(link, dict):
                continue

            source_id = endpoint_id(link.get("source"))
            target_id = endpoint_id(link.get("target"))

            if source_id not in annotation_ids or target_id not in annotation_ids:
                continue

            property_name = str(link.get("property", ""))
            key = (source_id, target_id, property_name)
            links_by_key.setdefault(key, link)

    result = {
        "nodes": list(nodes_by_id.values()),
        "links": list(links_by_key.values()),
    }

    OUTPUT_FILE.parent.mkdir(parents=True, exist_ok=True)
    with OUTPUT_FILE.open("w", encoding="utf-8") as file:
        json.dump(result, file, ensure_ascii=False, indent=2)
        file.write("\n")

    print(
        f"Wrote {len(result['nodes'])} nodes and {len(result['links'])} links "
        f"to {OUTPUT_FILE}"
    )


if __name__ == "__main__":
    main()
