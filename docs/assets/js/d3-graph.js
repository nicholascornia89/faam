// D3 force graph used by KBLight entity pages and ontology pages.
// Configure with window.entityGraphUrl or window.kbGraphConfig.graphUrl.
(function () {
    function onReady(fn) {
        if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", fn);
        else fn();
    }

    onReady(async function () {
        const config = window.kbGraphConfig || {};
        const graphUrl = window.entityGraphUrl || config.graphUrl;
        if (!graphUrl || typeof graphUrl !== "string" || !graphUrl.trim() ||
            graphUrl === "None" || graphUrl === "null") {
            console.warn("D3 Graph: No valid graph URL provided.", { graphUrl });
            return;
        }

        const graphContainer = document.querySelector("#graph-container");
        if (!graphContainer) {
            console.warn("D3 Graph: #graph-container not found");
            return;
        }
        if (graphContainer.dataset.graphInitialised === graphUrl) return;
        graphContainer.dataset.graphInitialised = graphUrl;

        const root = graphContainer.closest(".kb-graph") || document;
        const select = (selector) => root.querySelector(selector);
        const loadingEl = select("#graph-loading");
        const csvUrl = window.classCsvUrl || config.classCsvUrl ||
            "https://raw.githubusercontent.com/nicholascornia89/faam/main/data/mappings/yaml_classes2lod.csv";

        function setStatus(message, isError) {
            console[isError ? "error" : "log"]("D3 Graph: " + message);
            if (loadingEl) {
                loadingEl.textContent = message;
                loadingEl.style.color = isError ? "#c62828" : "";
                loadingEl.style.textAlign = "center";
                loadingEl.style.padding = "0 20px";
            }
        }
        function clearStatus() {
            if (loadingEl) loadingEl.remove();
        }

        if (typeof d3 === "undefined") {
            setStatus("The D3 library did not load.", true);
            return;
        }

        async function fetchText(url) {
            let response;
            try {
                response = await fetch(url);
            } catch (error) {
                throw new Error(`Network error while loading ${url} (${error.message})`);
            }
            if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText} for ${url}`);
            return response.text();
        }

        let graph;
        try {
            graph = JSON.parse(await fetchText(graphUrl));
        } catch (error) {
            setStatus("Could not load the graph: " + error.message, true);
            return;
        }
        if (!graph || !Array.isArray(graph.nodes) || graph.nodes.length === 0) {
            setStatus("The graph file is empty or has no 'nodes' list: " + graphUrl, true);
            return;
        }

        const nodes = graph.nodes.map((node) => ({ ...node, id: String(node.id) }));
        const nodeById = new Map(nodes.map((node) => [node.id, node]));
        const endpointId = (value) => String(value && typeof value === "object" ? value.id : value);
        const inputLinks = Array.isArray(graph.links) ? graph.links : [];
        const links = inputLinks
            .filter((link) => nodeById.has(endpointId(link.source)) && nodeById.has(endpointId(link.target)))
            .map((link) => ({
                ...link,
                sourceId: endpointId(link.source),
                targetId: endpointId(link.target)
            }));
        if (links.length !== inputLinks.length) {
            console.warn(`D3 Graph: ${inputLinks.length - links.length} invalid links ignored.`);
        }

        let mappingData = [];
        try {
            mappingData = d3.csvParse(await fetchText(csvUrl));
        } catch (error) {
            console.warn("D3 Graph: class colours not available, using defaults. " + error.message);
        }

        const palette = d3.schemeTableau10;
        const nodeMapping = {};
        mappingData.forEach((row) => {
            if (row.yaml_class && !nodeMapping[row.yaml_class]) {
                nodeMapping[row.yaml_class] = { color: row.color, image: row.default_image };
            }
        });
        Array.from(new Set(nodes.map((node) => node.class).filter(Boolean))).forEach((className, index) => {
            if (!nodeMapping[className]) {
                nodeMapping[className] = { color: palette[index % palette.length], image: null };
            }
        });

        const classNames = Array.from(new Set(nodes.map((node) => node.class || "Unclassified"))).sort();
        const classFilter = select("#class-filters");
        const visibleClasses = new Set(classNames);
        if (classFilter) {
            classFilter.replaceChildren();
            classNames.forEach((className) => {
                const label = document.createElement("label");
                label.className = "graph-class-filter";
                const checkbox = document.createElement("input");
                checkbox.type = "checkbox";
                checkbox.checked = true;
                checkbox.value = className;
                checkbox.addEventListener("change", () => {
                    if (checkbox.checked) visibleClasses.add(className);
                    else visibleClasses.delete(className);
                    render();
                });
                const swatch = document.createElement("span");
                swatch.className = "legend-circle";
                swatch.style.backgroundColor = nodeMapping[className]?.color || "#aaa";
                label.append(checkbox, swatch, document.createTextNode(className));
                classFilter.append(label);
            });
        }

        select("#legend")?.remove();

        const degree = new Map(nodes.map((node) => [node.id, 0]));
        const neighbors = new Map(nodes.map((node) => [node.id, new Set()]));
        links.forEach((link) => {
            degree.set(link.sourceId, degree.get(link.sourceId) + 1);
            degree.set(link.targetId, degree.get(link.targetId) + 1);
            neighbors.get(link.sourceId).add(link.targetId);
            neighbors.get(link.targetId).add(link.sourceId);
        });

        // For large graphs, turn low-degree neighbors of hubs into expandable groups.
        const clusterThreshold = Number(config.clusterThreshold) || 80;
        const degrees = Array.from(degree.values()).sort((a, b) => a - b);
        const hubDegree = Math.max(4, degrees[Math.floor(degrees.length * 0.75)] || 0);
        const hubs = nodes
            .filter((node) => degree.get(node.id) >= hubDegree)
            .sort((a, b) => degree.get(b.id) - degree.get(a.id));
        const assigned = new Set();
        const clusters = [];
        if (nodes.length > clusterThreshold) {
            hubs.forEach((hub) => {
                const members = Array.from(neighbors.get(hub.id))
                    .map((id) => nodeById.get(id))
                    .filter((member) => !assigned.has(member.id) &&
                        degree.get(member.id) < hubDegree);
                if (members.length < 2) return;
                const id = `cluster:${hub.id}`;
                members.forEach((member) => assigned.add(member.id));
                clusters.push({ id, hub, members });
            });
        }
        const clusterForNode = new Map();
        clusters.forEach((cluster) => cluster.members.forEach((member) => {
            clusterForNode.set(member.id, cluster);
        }));
        const expandedClusters = new Set();
        const searchInput = select("#search");
        const labelToggle = select("#toggleLabels");
        const propertyToggle = select("#toggleProperties");
        let searchTerm = "";

        const containerSelection = d3.select(graphContainer);
        containerSelection.selectAll("svg.d3-graph-svg").remove();
        let width = graphContainer.clientWidth || 800;
        let height = graphContainer.clientHeight || 600;
        let spacePressed = false;
        const svg = containerSelection.append("svg")
            .attr("class", "d3-graph-svg")
            .attr("width", "100%")
            .attr("height", "100%")
            .attr("viewBox", `0 0 ${width} ${height}`)
            .attr("role", "img")
            .attr("aria-label", "Interactive knowledge graph")
            .style("display", "block")
            .style("position", "absolute")
            .style("inset", "0")
            .style("max-width", "none")
            .style("cursor", "grab");

        svg.append("defs").append("marker")
            .attr("id", "graph-arrowhead")
            .attr("viewBox", "0 -5 10 10")
            .attr("refX", 28).attr("refY", 0)
            .attr("markerWidth", 6).attr("markerHeight", 6)
            .attr("orient", "auto")
            .append("path").attr("d", "M0,-5L10,0L0,5").attr("fill", "#999");

        const scene = svg.append("g").attr("class", "graph-scene");
        const linkLayer = scene.append("g").attr("class", "graph-links")
            .attr("stroke", "#999").attr("stroke-opacity", 0.6);
        const propertyLayer = scene.append("g").attr("class", "graph-properties");
        const nodeLayer = scene.append("g").attr("class", "graph-nodes");
        const zoom = d3.zoom()
            .scaleExtent([0.25, 5])
            .filter((event) => {
                if (event.type === "wheel") return true;
                if (event.type === "mousedown") {
                    return event.button === 0 &&
                        (spacePressed || event.target === svg.node() ||
                            event.target.classList?.contains("graph-background"));
                }
                return !event.button;
            })
            .on("zoom", (event) => scene.attr("transform", event.transform));
        zoom.on("start", () => svg.style("cursor", "grabbing"))
            .on("end", () => svg.style("cursor", "grab"));
        svg.call(zoom).on("dblclick.zoom", null);

        const configuredNumber = (key, fallback) => {
            const value = Number(config[key]);
            return Number.isFinite(value) ? value : fallback;
        };
        const linkDistance = Math.max(20, configuredNumber("linkDistance", 105));
        const repulsion = Math.min(0, configuredNumber("repulsion", -1200));
        const gravity = Math.max(0, Math.min(1, configuredNumber("gravity", 0.025)));

        const simulation = d3.forceSimulation()
            .force("link", d3.forceLink().id((node) => node.id).distance(linkDistance).strength(0.45))
            .force("charge", d3.forceManyBody().strength(repulsion))
            .force("center", d3.forceCenter(width / 2, height / 2))
            .force("x", d3.forceX(width / 2).strength(gravity))
            .force("y", d3.forceY(height / 2).strength(gravity))
            .force("collide", d3.forceCollide((node) => node.collisionRadius || 30).iterations(2));

        function clippedLabel(text, maxLength = 28) {
            const value = String(text || "");
            return value.length > maxLength ? value.slice(0, maxLength - 1) + "…" : value;
        }
        function nodeRadius(node) {
            if (node.kind === "cluster") return 23;
            const neighborCount = neighbors.get(node.id)?.size || 0;
            return 18 + Math.min(14, 3.5 * Math.log2(neighborCount + 1));
        }
        function matchesSearch(node) {
            return !searchTerm || String(node.label || node.id).toLocaleLowerCase().includes(searchTerm);
        }
        function isDisplayMatch(node) {
            return node.kind === "cluster"
                ? node.members.some(matchesSearch)
                : matchesSearch(node);
        }
        function nodeClass(node) {
            return node.class || "Unclassified";
        }
        function colorFor(node) {
            return nodeMapping[nodeClass(node)]?.color || "#aaa";
        }

        function visibleRepresentatives() {
            const representatives = new Map();
            const visible = [];
            nodes.forEach((node) => {
                if (!visibleClasses.has(nodeClass(node))) return;
                const cluster = clusterForNode.get(node.id);
                const representative = cluster && !expandedClusters.has(cluster.id)
                    ? cluster : node;
                if (representative === node) visible.push(node);
                representatives.set(node.id, representative);
            });
            clusters.forEach((cluster) => {
                if (expandedClusters.has(cluster.id)) return;
                const visibleMembers = cluster.members.filter((member) =>
                    visibleClasses.has(nodeClass(member)));
                if (!visibleMembers.length) return;
                const proxy = {
                    id: cluster.id,
                    kind: "cluster",
                    hub: cluster.hub,
                    members: visibleMembers,
                    label: `${visibleMembers.length} related nodes`,
                    class: cluster.hub.class,
                    x: cluster.hub.x,
                    y: cluster.hub.y,
                    collisionRadius: 42
                };
                visible.push(proxy);
                visibleMembers.forEach((member) => representatives.set(member.id, proxy));
            });
            visible.forEach((node) => {
                if (node.kind !== "cluster") {
                    node.kind = "node";
                    node.label = node._displayLabel || node.label || node.id;
                    node.collisionRadius = Math.max(
                        nodeRadius(node) + 7,
                        Math.min(52, clippedLabel(node.label).length * 1.4 + 20)
                    );
                }
            });
            return { visible, representatives };
        }

        function render() {
            const previousPositions = new Map(
                simulation.nodes().map((node) => [node.id, { x: node.x, y: node.y, vx: node.vx, vy: node.vy }])
            );
            const { visible, representatives } = visibleRepresentatives();
            visible.forEach((node) => {
                const previous = previousPositions.get(node.id);
                if (previous) Object.assign(node, previous);
                else if (node.kind === "cluster") {
                    node.x = node.hub.x;
                    node.y = node.hub.y;
                } else if (clusterForNode.has(node.id)) {
                    const cluster = clusterForNode.get(node.id);
                    const clusterPosition = previousPositions.get(cluster.id);
                    node.x = clusterPosition?.x ?? cluster.hub.x;
                    node.y = clusterPosition?.y ?? cluster.hub.y;
                }
            });

            const aggregateLinks = new Map();
            links.forEach((link) => {
                if (!visibleClasses.has(nodeClass(nodeById.get(link.sourceId))) ||
                    !visibleClasses.has(nodeClass(nodeById.get(link.targetId)))) return;
                const source = representatives.get(link.sourceId);
                const target = representatives.get(link.targetId);
                if (!source || !target || source.id === target.id) return;
                const key = [source.id, target.id].sort().join("\u0000");
                if (!aggregateLinks.has(key)) {
                    aggregateLinks.set(key, {
                        id: key,
                        source,
                        target,
                        properties: [],
                        count: 0
                    });
                }
                const aggregate = aggregateLinks.get(key);
                aggregate.count += 1;
                const property = String(link.property || "").replaceAll("_", " ");
                if (property && !aggregate.properties.includes(property)) aggregate.properties.push(property);
            });
            const displayedLinks = Array.from(aggregateLinks.values());

            linkLayer.selectAll("line")
                .data(displayedLinks, (link) => link.id)
                .join(
                    (enter) => enter.append("line")
                        .attr("marker-end", "url(#graph-arrowhead)")
                        .attr("stroke-width", (link) => Math.min(4, 1 + Math.log2(link.count))),
                    (update) => update,
                    (exit) => exit.remove()
                );
            propertyLayer.selectAll("text")
                .data(displayedLinks, (link) => link.id)
                .join("text")
                .text((link) => clippedLabel(link.properties.join(", "), 36))
                .attr("font-size", "10px")
                .attr("fill", "#666")
                .attr("text-anchor", "middle")
                .style("display", propertyToggle?.checked ? null : "none")
                .style("pointer-events", "none");

            const groups = nodeLayer.selectAll("g.node-group")
                .data(visible, (node) => node.id)
                .join(
                    (enter) => {
                        const group = enter.append("g")
                            .attr("class", "node-group")
                            .style("cursor", (node) => node.kind === "cluster" ? "pointer" : "grab");
                        group.append("circle");
                        group.filter((node) => node.kind !== "cluster" && nodeMapping[node.class]?.image)
                            .append("image")
                            .attr("href", (node) => nodeMapping[node.class].image)
                            .attr("xlink:href", (node) => nodeMapping[node.class].image)
                            .attr("x", -12).attr("y", -12).attr("width", 24).attr("height", 24)
                            .on("error", function () { d3.select(this).remove(); });
                        group.append("text")
                            .attr("class", "node-label")
                            .attr("text-anchor", "middle")
                            .style("pointer-events", "none");
                        return group;
                    },
                    (update) => update,
                    (exit) => exit.remove()
                );

            groups.select("circle")
                .attr("r", nodeRadius)
                .attr("fill", colorFor)
                .attr("stroke", (node) => node.kind === "cluster" ? "#333" : "#000")
                .attr("stroke-width", (node) => node.kind === "cluster" ? 3 : 1.5)
                .attr("stroke-dasharray", (node) => node.kind === "cluster" ? "4 2" : null);
            groups.select("text.node-label")
                .text((node) => clippedLabel(node.kind === "cluster" ? node.label : node.label || node.id))
                .attr("y", (node) => -(nodeRadius(node) + 9))
                .style("display", labelToggle?.checked === false ? "none" : null);

            groups
                .attr("aria-label", (node) => node.kind === "cluster"
                    ? `${node.members.length} related nodes. Click to expand.`
                    : node.label || node.id)
                .on("click", (event, node) => {
                    if (event.defaultPrevented) return;
                    if (node.kind === "cluster") {
                        expandedClusters.add(node.id);
                        render();
                    } else {
                        openModal(node);
                    }
                })
                .call(d3.drag()
                    .filter((event) => event.button === 0 && !spacePressed)
                    .on("start", dragstarted)
                    .on("drag", dragged)
                    .on("end", dragended));

            groups
                .classed("search-match", (node) => Boolean(searchTerm) && isDisplayMatch(node))
                .attr("opacity", (node) => !searchTerm || isDisplayMatch(node) ? 1 : 0.2);
            groups.select("circle")
                .attr("stroke", (node) => searchTerm && isDisplayMatch(node) ? "#ffd600" :
                    node.kind === "cluster" ? "#333" : "#000")
                .attr("stroke-width", (node) => searchTerm && isDisplayMatch(node) ? 4 :
                    node.kind === "cluster" ? 3 : 1.5);
            linkLayer.selectAll("line")
                .attr("opacity", (link) => !searchTerm ||
                    (link.source.kind === "cluster" ? link.source.members.some(matchesSearch) : matchesSearch(link.source)) ||
                    (link.target.kind === "cluster" ? link.target.members.some(matchesSearch) : matchesSearch(link.target)) ? 0.8 : 0.12);
            propertyLayer.selectAll("text")
                .style("display", propertyToggle?.checked ? null : "none");

            simulation.nodes(visible);
            simulation.force("link").links(displayedLinks);
            simulation.force("center").x(width / 2).y(height / 2);
            simulation.force("x").x(width / 2);
            simulation.force("y").y(height / 2);
            simulation.alpha(0.6).restart();
        }

        simulation.on("tick", () => {
            linkLayer.selectAll("line")
                .attr("x1", (link) => link.source.x).attr("y1", (link) => link.source.y)
                .attr("x2", (link) => link.target.x).attr("y2", (link) => link.target.y);
            propertyLayer.selectAll("text")
                .attr("x", (link) => (link.source.x + link.target.x) / 2)
                .attr("y", (link) => (link.source.y + link.target.y) / 2);
            nodeLayer.selectAll("g.node-group")
                .attr("transform", (node) => `translate(${node.x},${node.y})`);
        });

        function dragstarted(event, node) {
            if (!event.active) simulation.alphaTarget(0.25).restart();
            node.fx = node.x;
            node.fy = node.y;
        }
        function dragged(event, node) {
            node.fx = event.x;
            node.fy = event.y;
        }
        function dragended(event, node) {
            if (!event.active) simulation.alphaTarget(0);
            node.fx = null;
            node.fy = null;
        }

        function openModal(node) {
            const modal = document.getElementById("modal-backdrop");
            if (!modal) return;
            const title = document.getElementById("modal-title");
            const description = document.getElementById("modal-desc");
            if (title) title.textContent = node.label || node.id;
            if (description) description.textContent = node.description || "No description available.";
            const media = document.getElementById("modal-media");
            if (media) {
                media.replaceChildren();
                const icon = nodeMapping[node.class]?.image;
                if (icon) {
                    const image = document.createElement("img");
                    image.src = icon;
                    image.alt = "";
                    image.addEventListener("error", () => image.remove());
                    media.append(image);
                }
            }
            const pageLink = document.getElementById("modal-link");
            if (pageLink) pageLink.href = node.id;
            modal.style.display = "flex";
            modal.setAttribute("aria-hidden", "false");
        }

        const closeModal = () => {
            const modal = document.getElementById("modal-backdrop");
            if (modal) {
                modal.style.display = "none";
                modal.setAttribute("aria-hidden", "true");
            }
        };
        document.getElementById("modal-close")?.addEventListener("click", closeModal);
        document.getElementById("modal-backdrop")?.addEventListener("click", (event) => {
            if (event.target === event.currentTarget) closeModal();
        });

        select("#zoom-in")?.addEventListener("click", () => svg.transition().duration(250).call(zoom.scaleBy, 1.4));
        select("#zoom-out")?.addEventListener("click", () => svg.transition().duration(250).call(zoom.scaleBy, 0.7));
        select("#zoom-reset")?.addEventListener("click", () =>
            svg.transition().duration(500).call(zoom.transform, d3.zoomIdentity));
        select("#fullscreen")?.addEventListener("click", async () => {
            try {
                if (document.fullscreenElement) await document.exitFullscreen();
                else if (graphContainer.requestFullscreen) await graphContainer.requestFullscreen();
            } catch (error) {
                console.warn("D3 Graph: Could not change fullscreen state.", error);
            }
        });

        labelToggle?.addEventListener("change", () =>
            nodeLayer.selectAll("text.node-label").style("display", labelToggle.checked ? null : "none"));
        propertyToggle?.addEventListener("change", () =>
            propertyLayer.selectAll("text").style("display", propertyToggle.checked ? null : "none"));
        searchInput?.addEventListener("input", () => {
            searchTerm = searchInput.value.trim().toLocaleLowerCase();
            if (searchTerm) {
                clusters.forEach((cluster) => {
                    if (cluster.members.some(matchesSearch)) expandedClusters.add(cluster.id);
                });
            }
            render();
        });

        function setSpacePressed(pressed) {
            spacePressed = pressed;
        }
        document.addEventListener("keydown", (event) => {
            const target = event.target;
            const typing = target instanceof HTMLElement &&
                (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
            if (event.code === "Space" && !typing) {
                event.preventDefault();
                setSpacePressed(true);
            }
            if (event.key === "Escape") closeModal();
        });
        document.addEventListener("keyup", (event) => {
            if (event.code === "Space") setSpacePressed(false);
        });
        window.addEventListener("blur", () => setSpacePressed(false));

        const resize = () => {
            width = graphContainer.clientWidth || width;
            height = graphContainer.clientHeight || height;
            svg.attr("viewBox", `0 0 ${width} ${height}`);
            simulation.force("center").x(width / 2).y(height / 2);
            simulation.alpha(0.2).restart();
        };
        if (typeof ResizeObserver !== "undefined") {
            new ResizeObserver(resize).observe(graphContainer);
        } else {
            window.addEventListener("resize", resize);
        }
        document.addEventListener("fullscreenchange", resize);

        clearStatus();
        render();
    });
})();
