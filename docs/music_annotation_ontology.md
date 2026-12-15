---
hide:
  - toc
---

# Music Annotation Ontology

Based on the annotations arising from the FAAM corpus, we have constructed a small ontology of annotation types. Most of these types are linked to [Wikidata](https://www.wikidata.org/) entities.

## Ontology graphical representation

<div id="annotation-graph-page">
  <div id="graph-toolbar">
    <label>
      <input id="toggleLabels" type="checkbox" checked>
      Show labels
    </label>

    <label>
      <input id="toggleProperties" type="checkbox">
      Show properties
    </label>

    <input
      id="search"
      type="search"
      placeholder="Search node label..."
      aria-label="Search node label"
    >

    <div id="zoom-controls">
      <button id="zoom-in" type="button" title="Zoom in">+</button>
      <button id="zoom-out" type="button" title="Zoom out">−</button>
      <button id="zoom-reset" type="button" title="Reset view">Reset</button>
      <button id="fullscreen" type="button" title="View graph fullscreen">
        Fullscreen
      </button>
    </div>
  </div>

  <div id="legend"></div>

  <div id="graph-container">
    <div id="graph-loading">Loading ontology graph…</div>
  </div>
</div>

<div
  id="modal-backdrop"
  role="dialog"
  aria-modal="true"
  aria-hidden="true"
>
  <div id="modal-dialog">
    <button
      id="modal-close"
      type="button"
      aria-label="Close node details"
    >
      &times;
    </button>

    <div id="modal-media"></div>
    <h2 id="modal-title"></h2>
    <p id="modal-desc"></p>
    <a
      id="modal-link"
      class="md-button"
      href="#"
      target="_blank"
      rel="noopener"
    >
      Open page
    </a>
  </div>
</div>

<script>
window.entityGraphUrl =
  "https://raw.githubusercontent.com/nicholascornia89/faam/main/data/annotation_ontology.json";
</script>

<script src="https://cdn.jsdelivr.net/npm/d3@7"></script>
<script src="../assets/javascripts/d3-graph.js"></script>

<style>
#annotation-graph-page {
  width: 100%;
  margin: 1.5rem 0;
}

#graph-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  margin-bottom: 10px;
  padding: 10px;
  border-radius: 6px;
  background: var(--md-code-bg-color);
}

#search {
  min-width: 230px;
  max-width: 100%;
  padding: 6px 8px;
  border: 1px solid var(--md-default-fg-color--lighter);
  border-radius: 4px;
  background: var(--md-default-bg-color);
  color: var(--md-default-fg-color);
}

#zoom-controls {
  display: flex;
  gap: 6px;
  margin-left: auto;
}

#zoom-controls button {
  min-width: 36px;
  min-height: 32px;
  padding: 4px 10px;
  border: 1px solid var(--md-default-fg-color--lighter);
  border-radius: 4px;
  cursor: pointer;
  background: var(--md-default-bg-color);
  color: var(--md-default-fg-color);
}

#legend {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  min-height: 24px;
  margin-bottom: 10px;
}

.legend-item {
  display: flex;
  align-items: center;
  gap: 6px;
}

.legend-circle {
  display: inline-block;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  border: 1px solid #000;
}

#graph-container {
  position: relative;
  width: 100%;
  height: 800px;
  overflow: hidden;
  border: 1px solid var(--md-default-fg-color--lightest);
  border-radius: 8px;
  background: var(--md-default-bg-color);
}

#graph-container:fullscreen {
  width: 100vw;
  height: 100vh;
  border: 0;
  border-radius: 0;
  background: var(--md-default-bg-color);
}

#graph-loading {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  color: var(--md-default-fg-color--light);
}

.node-label {
  pointer-events: none;
  paint-order: stroke;
  stroke: var(--md-default-bg-color);
  stroke-width: 4px;
  stroke-linejoin: round;
  font-family: "Crimson Pro", serif;
}

#modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1000;
  display: none;
  align-items: center;
  justify-content: center;
  padding: 20px;
  background: rgba(0, 0, 0, 0.7);
}

#modal-dialog {
  position: relative;
  max-width: 400px;
  width: 100%;
  padding: 25px;
  border-radius: 8px;
  text-align: center;
  background: var(--md-default-bg-color);
  box-shadow: 0 4px 20px rgba(0, 0, 0, 0.5);
}

#modal-close {
  position: absolute;
  top: 8px;
  right: 12px;
  border: 0;
  background: none;
  color: currentColor;
  cursor: pointer;
  font-size: 24px;
}

#modal-media img {
  max-width: 80px;
  margin-bottom: 10px;
}

#modal-desc {
  font-size: 0.9em;
  color: var(--md-default-fg-color--light);
}

@media (max-width: 760px) {
  #graph-container {
    height: 600px;
  }

  #zoom-controls {
    width: 100%;
    margin-left: 0;
  }

  #search {
    width: 100%;
  }
}
</style>
