---
hide:
  - toc
---

# Music Annotation Ontology

Based on the annotations arising from the FAAM corpus, we have constructed a small ontology of annotation types. Most of these types are linked to [Wikidata](https://www.wikidata.org/) entities.

## Ontology graphical representation

<div class="kb-graph" id="annotation-graph-page">
  <div class="graph-toolbar">
    <label>
      <input id="toggleLabels" type="checkbox" checked>
      Show labels
    </label>
    <label>
      <input id="toggleProperties" type="checkbox">
      Show properties
    </label>
    <input id="search" type="search" placeholder="Search node label…"
      aria-label="Search node label">
    <div class="graph-zoom-controls">
      <button id="zoom-in" type="button" title="Zoom in" aria-label="Zoom in">+</button>
      <button id="zoom-out" type="button" title="Zoom out" aria-label="Zoom out">−</button>
      <button id="zoom-reset" type="button" title="Reset view">Reset</button>
    </div>
  </div>

  <fieldset id="class-filters" class="graph-class-filters">
    <legend>Filter nodes by class</legend>
  </fieldset>
  <div id="legend" class="graph-legend" aria-label="Graph class legend"></div>

  <div id="graph-container">
    <div id="graph-loading">Loading ontology graph…</div>
    <button id="fullscreen" class="graph-fullscreen" type="button"
      title="View graph fullscreen" aria-label="View graph fullscreen">
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path fill="currentColor"
          d="M4 4h6v2H6v4H4V4zm10 0h6v6h-2V6h-4V4zM4 14h2v4h4v2H4v-6zm14 0h2v6h-6v-2h4v-4z"/>
      </svg>
    </button>
    <div id="modal-backdrop" role="dialog" aria-modal="true" aria-hidden="true">
      <div id="modal-dialog">
        <button id="modal-close" type="button" aria-label="Close node details">&times;</button>
        <div id="modal-media"></div>
        <h2 id="modal-title"></h2>
        <p id="modal-desc"></p>
        <a id="modal-link" class="md-button" href="#" target="_blank" rel="noopener">Open page</a>
      </div>
    </div>
  </div>
</div>

<script>
  window.entityGraphUrl =
    "https://raw.githubusercontent.com/nicholascornia89/faam/main/data/annotation_ontology.json";
</script>
<script src="https://cdn.jsdelivr.net/npm/d3@7"></script>
<script src="../assets/js/d3-graph.js"></script>
