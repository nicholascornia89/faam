document.addEventListener("DOMContentLoaded", function() {
    const assets = window.entityAssets;

    if (!assets) {
        console.warn("OSD: No assets data available");
        return;
    }

    let tileSources = null;

    // 1. Prioritize IIIF Manifest if present and valid
    if (assets.iiif && typeof assets.iiif === 'string' && assets.iiif.trim() !== "") {
        tileSources = assets.iiif;
        console.log("OSD: Loading IIIF Manifest", tileSources);
    } 
    // 2. Fallback to static images if no manifest
    else if (Array.isArray(assets.images) && assets.images.length > 0) {
        tileSources = assets.images
            .map(item => {
                let filename = (typeof item === 'string') ? item : (item && item.value ? item.value : null);
                if (!filename || filename.trim() === "") return null;
                
                const base = (assets.base_github_url || "").trim();
                const path = (assets.local_path || "").trim();
                
                if (!base || !path) {
                    console.warn("OSD: Missing base URL or local path");
                    return null;
                }
                
                // Clean up slashes and prevent "undefined"
                const url = (base + path + filename).replace(/([^:]\/)\/+/g, "$1");
                return {
                    type: 'image',
                    url: url
                };
            })
            .filter(s => s !== null);
        
        if (tileSources.length === 0) {
            console.warn("OSD: No valid images after processing");
            tileSources = null;
        } else {
            console.log("OSD: Loading static images", tileSources);
        }
    }

    // 3. Initialize if we have a valid source, otherwise show placeholder
    if (tileSources && tileSources.length > 0) {
        try {
            var viewer = OpenSeadragon({
                id: "osd-viewer",
                prefixUrl: "https://cdnjs.cloudflare.com/ajax/libs/openseadragon/4.1.0/images/",
                sequenceMode: true,
                showReferenceStrip: true,
                tileSources: tileSources
            });
            addPageControls(
                viewer,
                document.getElementById("osd-viewer"),
                Array.isArray(tileSources) ? tileSources.length : 1
            );
        } catch (err) {
            console.error("OSD initialization failed:", err);
            document.querySelector("#openseadragon-container").innerHTML = 
                '<p style="color: red; padding: 20px;">Image viewer failed to initialize.</p>';
        }
    } else {
        console.info("OSD: No images or IIIF manifest available for this entity");
        // Optionally hide the container or show a message
        const container = document.querySelector("#openseadragon-container");
        if (container) {
            container.innerHTML = '<p style="color: #999; padding: 20px; text-align: center;">No digital assets available for this entity.</p>';
        }
    }

    function addPageControls(viewer, viewerElement, pageCount) {
        const host = viewerElement && viewerElement.parentElement;
        if (!host || pageCount < 2 || host.querySelector(".osd-page-controls")) return;

        host.style.display = "flex";
        host.style.flexDirection = "column";
        viewerElement.style.flex = "1 1 0";
        viewerElement.style.minHeight = "0";
        viewerElement.style.height = "auto";

        const controls = document.createElement("div");
        controls.className = "osd-page-controls";
        controls.setAttribute("role", "group");
        controls.setAttribute("aria-label", "Image page navigation");
        Object.assign(controls.style, {
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: "8px",
            flex: "0 0 auto",
            padding: "8px",
            background: "var(--md-default-bg-color, #fff)",
            color: "var(--md-default-fg-color, #222)"
        });

        const makeButton = (text, label) => {
            const button = document.createElement("button");
            button.type = "button";
            button.textContent = text;
            button.setAttribute("aria-label", label);
            button.style.padding = "4px 10px";
            return button;
        };
        const previous = makeButton("←", "Previous page");
        const next = makeButton("→", "Next page");
        const pageInput = document.createElement("input");
        pageInput.type = "number";
        pageInput.min = "1";
        pageInput.max = String(pageCount);
        pageInput.step = "1";
        pageInput.value = "1";
        pageInput.inputMode = "numeric";
        pageInput.setAttribute("aria-label", "Page number");
        pageInput.style.width = "5em";
        const total = document.createElement("span");
        total.textContent = `/ ${pageCount}`;
        controls.append(previous, pageInput, total, next);
        host.insertBefore(controls, viewerElement);

        const update = () => {
            const current = viewer.currentPage();
            pageInput.value = String(current + 1);
            previous.disabled = current <= 0;
            next.disabled = current >= pageCount - 1;
        };
        const goToInputPage = () => {
            const page = Number(pageInput.value);
            if (Number.isInteger(page) && page >= 1 && page <= pageCount) {
                viewer.goToPage(page - 1);
            } else {
                update();
            }
        };
        previous.addEventListener("click", () => viewer.goToPage(viewer.currentPage() - 1));
        next.addEventListener("click", () => viewer.goToPage(viewer.currentPage() + 1));
        pageInput.addEventListener("change", goToInputPage);
        pageInput.addEventListener("keydown", (event) => {
            if (event.key === "Enter") goToInputPage();
        });
        viewer.addHandler("page", update);
        viewer.addHandler("open", update);
        update();
    }

});