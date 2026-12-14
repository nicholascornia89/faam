// D3 force graph used by the entity pages and by the music annotation ontology page.
// The page must define window.entityGraphUrl (URL of the graph JSON: {nodes: [...], links: [...]}).
(function () {
    // Run now if the page is already loaded (MkDocs Material instant navigation never fires
    // DOMContentLoaded again, and the script may be loaded after it anyway).
    function onReady(fn) {
        if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", fn);
        else fn();
    }

    onReady(async function () {
        const graphUrl = window.entityGraphUrl;

        if (!graphUrl || typeof graphUrl !== "string" || graphUrl.trim() === "" ||
            graphUrl === "None" || graphUrl === "null") {
            console.warn("D3 Graph: No valid graph URL provided.", { graphUrl });
            return;
        }

        const graphContainer = document.querySelector("#graph-container");
        if (!graphContainer) {
            console.warn("D3 Graph: #graph-container not found");
            return;
        }
        // the script can be included twice (global extra_javascript + explicit tag): initialise once
        if (graphContainer.dataset.graphInitialised === graphUrl) return;
        graphContainer.dataset.graphInitialised = graphUrl;

        const csvUrl = window.classCsvUrl ||
            "https://raw.githubusercontent.com/nicholascornia89/faam/main/data/mappings/yaml_classes2lod.csv";

        // ---- status / error message shown in the page (not only in the console) ----
        const loadingEl = document.getElementById("graph-loading");
        function setStatus(message, isError) {
            console[isError ? "error" : "log"]("D3 Graph: " + message);
            if (loadingEl) {
                loadingEl.textContent = message;
                loadingEl.style.color = isError ? "#c62828" : "";
                loadingEl.style.textAlign = "center";
                loadingEl.style.padding = "0 20px";
            }
        }
        function clearStatus() { if (loadingEl) loadingEl.remove(); }

        if (typeof d3 === "undefined") {
            setStatus("The D3 library did not load (is https://cdn.jsdelivr.net/npm/d3@7 blocked?).", true);
            return;
        }

        // ---- loading: errors name the URL that failed ----
        async function fetchText(url) {
            let resp;
            try {
                resp = await fetch(url);
            } catch (err) {
                throw new Error(`Network error while loading ${url} (${err.message})`);
            }
            if (!resp.ok) throw new Error(`HTTP ${resp.status} ${resp.statusText} for ${url}`);
            return resp.text();
        }

        let graph;
        try {
            graph = JSON.parse(await fetchText(graphUrl));
        } catch (err) {
            setStatus("Could not load the graph: " + err.message, true);
            return;
        }
        if (!graph || !Array.isArray(graph.nodes) || graph.nodes.length === 0) {
            setStatus("The graph file is empty or has no 'nodes' list: " + graphUrl, true);
            return;
        }
        graph.links = Array.isArray(graph.links) ? graph.links : [];

        // The CSV only provides colours and icons: the graph is still drawn without it
        let mappingData = [];
        try {
            mappingData = d3.csvParse(await fetchText(csvUrl));
        } catch (err) {
            console.warn("D3 Graph: class colours not available, using defaults. " + err.message);
        }

        // ---- links must point to existing nodes (d3.forceLink throws otherwise) ----
        const nodeIds = new Set(graph.nodes.map(n => n.id));
        const endpoint = x => (x !== null && typeof x === "object") ? x.id : x;
        const validLinks = graph.links.filter(l => nodeIds.has(endpoint(l.source)) && nodeIds.has(endpoint(l.target)));
        if (validLinks.length !== graph.links.length) {
            console.warn(`D3 Graph: ${graph.links.length - validLinks.length} links ignored because source or ` +
                "target is not in the node list.");
        }
        graph.links = validLinks;

        // ---- colours / icons per class (+ legend) ----
        const palette = d3.schemeTableau10;
        const nodeMapping = {};
        const legendContainer = d3.select("#legend");
        legendContainer.selectAll("*").remove();

        mappingData.forEach(row => {
            if (!row.yaml_class || nodeMapping[row.yaml_class]) return;
            nodeMapping[row.yaml_class] = { color: row.color, image: row.default_image };
        });
        // classes present in the graph but not in the CSV
        Array.from(new Set(graph.nodes.map(n => n.class).filter(Boolean))).forEach((c, i) => {
            if (!nodeMapping[c]) nodeMapping[c] = { color: palette[i % palette.length], image: null };
        });
        // legend: the classes that appear in this graph
        const classesInGraph = new Set(graph.nodes.map(n => n.class));
        Object.keys(nodeMapping).filter(cls => classesInGraph.has(cls)).forEach(cls => {
            const item = legendContainer.append("div").attr("class", "legend-item");
            item.append("span").style("background-color", nodeMapping[cls].color).attr("class", "legend-circle");
            item.append("span").text(cls);
        });

        // ---- drawing ----
        const width = graphContainer.clientWidth || 800;
        const height = graphContainer.clientHeight || 600;

        const extent = [[0, 0], [width, height]];
        const zoom = d3.zoom()
            .scaleExtent([0.5, 4])
            .translateExtent(extent)   // restricted to the container to prevent "lost" graphs
            .on("zoom", (event) => g.attr("transform", event.transform));

        d3.select(graphContainer).selectAll("svg").remove();
        const svg = d3.select(graphContainer).append("svg")
            .attr("width", "100%").attr("height", height)
            .attr("viewBox", `0 0 ${width} ${height}`)
            .call(zoom)
            .on("dblclick.zoom", null);

        svg.append("defs").append("marker")
            .attr("id", "arrowhead").attr("viewBox", "0 -5 10 10").attr("refX", 28).attr("refY", 0)
            .attr("markerWidth", 6).attr("markerHeight", 6).attr("orient", "auto")
            .append("path").attr("d", "M0,-5L10,0L0,5").attr("fill", "#999");

        const g = svg.append("g");

        const simulation = d3.forceSimulation(graph.nodes)
            .force("link", d3.forceLink(graph.links).id(d => d.id).distance(150))
            .force("charge", d3.forceManyBody().strength(-1000))
            .force("center", d3.forceCenter(width / 2, height / 2));

        const link = g.append("g").attr("stroke", "#999").attr("stroke-opacity", 0.6)
            .selectAll("line").data(graph.links).join("line").attr("marker-end", "url(#arrowhead)");

        const linkLabels = g.append("g").selectAll("text")
            .data(graph.links).join("text")
            .text(d => String(d.property || "").replaceAll("_", " "))
            .attr("font-size", "10px").attr("fill", "#666").style("display", "none");

        const node = g.append("g").selectAll("g")
            .data(graph.nodes).join("g").attr("class", "node-group")
            .on("click", (event, d) => openModal(d))
            .call(d3.drag().on("start", dragstarted).on("drag", dragged).on("end", dragended));

        node.append("circle").attr("r", 18).attr("fill", d => nodeMapping[d.class]?.color || "#ccc")
            .attr("stroke", "#000").attr("stroke-width", 2);

        node.filter(d => nodeMapping[d.class]?.image).append("image")
            .attr("href", d => nodeMapping[d.class].image)
            .attr("xlink:href", d => nodeMapping[d.class].image)
            .attr("x", -12).attr("y", -12).attr("width", 24).attr("height", 24)
            .on("error", function () { d3.select(this).remove(); });   // a missing icon must not show a broken image

        const labels = node.append("text").text(d => d.label || d.id)
            .attr("x", 0).attr("y", -25).attr("text-anchor", "middle").attr("class", "node-label")
            .style("font-family", "'Crimson Pro', serif");

        clearStatus();

        // ---- controls ----
        d3.select("#zoom-in").on("click", () => svg.transition().duration(300).call(zoom.scaleBy, 1.4));
        d3.select("#zoom-out").on("click", () => svg.transition().duration(300).call(zoom.scaleBy, 0.7));
        d3.select("#zoom-reset").on("click", () =>
            svg.transition().duration(750).call(zoom.transform, d3.zoomIdentity));

        d3.select("#fullscreen").on("click", () => {
            if (document.fullscreenElement) document.exitFullscreen();
            else if (graphContainer.requestFullscreen) graphContainer.requestFullscreen();
        });

        d3.select("#toggleLabels").on("change", (e) => labels.style("display", e.target.checked ? "block" : "none"));
        d3.select("#toggleProperties").on("change", (e) => linkLabels.style("display", e.target.checked ? "block" : "none"));

        d3.select("#search").on("keydown", (event) => {
            if (event.key === "Enter") {
                const term = event.target.value.toLowerCase();
                const hit = d => term && d.label?.toLowerCase().includes(term);
                node.selectAll("circle").transition().duration(500)
                    .attr("r", d => hit(d) ? 30 : 18)
                    .attr("stroke", d => hit(d) ? "#ffeb3b" : "#000")
                    .attr("stroke-width", d => hit(d) ? 6 : 2);
            }
        });

        // ---- modal ----
        function openModal(d) {
            d3.select("#modal-title").text(d.label || d.id);
            d3.select("#modal-desc").text(d.description || "No description available.");
            const media = d3.select("#modal-media");
            media.selectAll("*").remove();
            const icon = nodeMapping[d.class]?.image;
            if (icon) {
                media.append("img").attr("src", icon).style("max-width", "80px").style("margin-bottom", "10px")
                    .on("error", function () { d3.select(this).remove(); });
            }
            d3.select("#modal-link").attr("href", d.id);   // absolute URL
            d3.select("#modal-backdrop").style("display", "flex").attr("aria-hidden", "false");
        }

        d3.select("#modal-close").on("click", () => {
            d3.select("#modal-backdrop").style("display", "none").attr("aria-hidden", "true");
        });

        simulation.on("tick", () => {
            link.attr("x1", d => d.source.x).attr("y1", d => d.source.y)
                .attr("x2", d => d.target.x).attr("y2", d => d.target.y);
            linkLabels.attr("x", d => (d.source.x + d.target.x) / 2).attr("y", d => (d.source.y + d.target.y) / 2);
            node.attr("transform", d => `translate(${d.x},${d.y})`);
        });

        function dragstarted(event, d) { if (!event.active) simulation.alphaTarget(0.3).restart(); d.fx = d.x; d.fy = d.y; }
        function dragged(event, d) { d.fx = event.x; d.fy = event.y; }
        function dragended(event, d) { if (!event.active) simulation.alphaTarget(0); d.fx = null; d.fy = null; }
    });
})();