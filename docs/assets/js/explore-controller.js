// Run now if the page is already loaded (MkDocs Material instant navigation never fires DOMContentLoaded again)
function onReady(fn) {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", fn);
    else fn();
}

onReady(async function() {
    console.debug("Explore: starting script");
    const resultsGrid = document.getElementById('search-results');
    if (!resultsGrid) {
        console.warn("Explore: #search-results not found - aborting script");
        return;
    }

    const reponame = "nicholascornia89/faam"

    const indexUrl = `https://raw.githubusercontent.com/${reponame}/main/data/advanced_search_index.json`;
    const classCsvUrl = `https://raw.githubusercontent.com/${reponame}/main/data/mappings/yaml_classes2lod.csv`;

    const rawBase = `https://raw.githubusercontent.com/${reponame}/main/`;
    const FALLBACK_ICON = `${rawBase}data/faam/assets/icons/concept.png`;

    // Card title: maximum number of characters shown (the full title stays in the tooltip)
    const MAX_TITLE_LENGTH = 70;

    // ---- helpers (card rendering) ----
    function escapeHtml(s) {
        return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    // Text of a value that can be a string, {label|value}, or a list of those (first non-empty wins)
    function textOf(v) {
        if (v === null || v === undefined) return '';
        if (typeof v === 'string') return v.trim();
        if (typeof v === 'number') return String(v);
        if (Array.isArray(v)) {
            for (const x of v) { const t = textOf(x); if (t) return t; }
            return '';
        }
        if (typeof v === 'object') return textOf(v.label || v.value || v.url);
        return '';
    }

    // URL of an image value: string, {value|url}, or a list of those (first non-empty wins)
    function urlOf(v) {
        if (v === null || v === undefined) return '';
        if (typeof v === 'string') return v.trim();
        if (Array.isArray(v)) {
            for (const x of v) { const u = urlOf(x); if (u) return u; }
            return '';
        }
        if (typeof v === 'object') return urlOf(v.value || v.url);
        return '';
    }

    // Repairs 'https:/host/...' (single slash) and turns repository paths ('data/faam/...') into raw URLs
    function normaliseImageUrl(u) {
        if (!u) return '';
        u = u.replace(/^(https?):\/+/i, '$1://');
        if (/^(https?:)?\/\//i.test(u)) return u;
        const p = u.replace(/^(\.\/)+/, '');
        if (/^(data|faam)\//.test(p)) return rawBase + p;
        return u;
    }

    function truncate(text, max) {
        const chars = Array.from(text);           // count characters, not UTF-16 units
        if (chars.length <= max) return text;
        const cut = chars.slice(0, max - 1).join('');
        const sp = cut.lastIndexOf(' ');
        return (sp > max * 0.6 ? cut.slice(0, sp) : cut).trimEnd() + '…';
    }

    // Preview constants
    const PREVIEW_COUNT = 30;
    let userInteracted = false;
    function markInteracted() {
        if (!userInteracted) {
            userInteracted = true;
            console.debug("Explore: user interacted - future renders will show full result sets");
        }
    }

    // Helper: fetch with timeout
    async function fetchWithTimeout(url, timeout = 10000) {
        const controller = new AbortController();
        const id = setTimeout(() => controller.abort(), timeout);
        try {
            console.debug(`Explore: fetching ${url} (timeout ${timeout}ms)`);
            const resp = await fetch(url, { signal: controller.signal });
            clearTimeout(id);
            return resp;
        } catch (err) {
            clearTimeout(id);
            throw err;
        }
    }

    try {
        // 1) Load index.json with timeout
        let response;
        try {
            response = await fetchWithTimeout(indexUrl, 15000);
        } catch (err) {
            console.error("Explore: failed to fetch index.json:", err);
            throw new Error("Failed to fetch search index");
        }

        if (!response.ok) {
            console.error("Explore: index fetch returned", response.status);
            throw new Error(`Index fetch HTTP ${response.status}`);
        }

        let searchData;
        try {
            const text = await response.text();
            console.debug("Explore: index.json size (bytes):", text.length);
            searchData = JSON.parse(text);
        } catch (err) {
            console.error("Explore: failed to parse index JSON:", err);
            throw new Error("Failed to parse search index JSON");
        }

        if (!Array.isArray(searchData)) {
            console.warn("Explore: searchData is not an array; coercing if possible");
            if (searchData && typeof searchData === 'object') {
                searchData = Object.values(searchData);
            } else {
                searchData = [];
            }
        }

        console.debug("Explore: loaded searchData entries:", searchData.length);

        // Helper: class CSV -> class options (yaml_class column, as stored in the entities) and default images
        function parseCsvLine(line) {
            const out = []; let cur = ''; let inQ = false;
            for (let i = 0; i < line.length; i++) {
                const ch = line[i];
                if (inQ) {
                    if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
                    else if (ch === '"') inQ = false;
                    else cur += ch;
                } else if (ch === '"') inQ = true;
                else if (ch === ',') { out.push(cur); cur = ''; }
                else cur += ch;
            }
            out.push(cur);
            return out.map(s => s.trim());
        }

        const classDefaultImage = {};      // yaml_class -> default icon URL
        async function fetchClassOptions() {
            try {
                const res = await fetchWithTimeout(classCsvUrl, 8000);
                if (!res.ok) {
                    console.warn("Explore: class CSV fetch returned", res.status);
                    return [];
                }
                const lines = (await res.text()).replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean);
                if (lines.length < 2) return [];
                const header = parseCsvLine(lines[0]);
                const iClass = header.indexOf('yaml_class');
                const iImg = header.indexOf('default_image');
                if (iClass < 0) {
                    console.warn("Explore: column 'yaml_class' not found in class CSV:", header);
                    return [];
                }
                const classes = [];
                lines.slice(1).forEach(line => {
                    const parts = parseCsvLine(line);
                    const c = parts[iClass];
                    if (!c) return;
                    classes.push(c);
                    if (iImg >= 0 && parts[iImg] && !classDefaultImage[c]) classDefaultImage[c] = parts[iImg];
                });
                const unique = Array.from(new Set(classes)).sort((a, b) => a.localeCompare(b));
                console.debug("Explore: fetched class options count:", unique.length);
                return unique;
            } catch (err) {
                console.warn("Explore: Failed to load class CSV:", err);
                return [];
            }
        }

        const classOptions = await fetchClassOptions();

        // 2) Setup properties and extract year range ONLY from "date" property
        const propertyKeys = new Set();
        let allYears = [];

        // Helper: extract years from "date" property (arrays of numbers)
        function extractYearsFromDateProperty(dateValue) {
            if (dateValue === null || dateValue === undefined) return [];
            
            const years = [];
            
            // If dateValue is an array (e.g., [1544, 1540])
            if (Array.isArray(dateValue)) {
                dateValue.forEach(item => {
                    if (typeof item === 'number' && !Number.isNaN(item) && item >= 1000 && item <= 3000) {
                        years.push(item);
                    }
                });
            }
            // If dateValue is a single number
            else if (typeof dateValue === 'number' && !Number.isNaN(dateValue) && dateValue >= 1000 && dateValue <= 3000) {
                years.push(dateValue);
            }
            
            return years;
        }

        // Build propertyKeys and allYears (from date property only)
        for (let i = 0; i < searchData.length; i++) {
            const doc = searchData[i];
            if (!doc || typeof doc !== 'object') continue;
            if (doc.properties && typeof doc.properties === 'object') {
                Object.keys(doc.properties).forEach(k => propertyKeys.add(k));
                
                // Extract years ONLY from the "date" property
                const dateValue = doc.properties.date;
                if (dateValue) {
                    const yearsInDoc = extractYearsFromDateProperty(dateValue);
                    allYears.push(...yearsInDoc);
                }
            }
        }

        console.debug("Explore: properties detected:", Array.from(propertyKeys).sort());
        console.debug("Explore: years extracted from 'date' property:", allYears.length);

        const sortedKeys = Array.from(propertyKeys).sort();
        const minYear = (allYears.length > 0) ? Math.min(...allYears) : 0;
        const maxYear = (allYears.length > 0) ? Math.max(...allYears) : 2030;

        // Initialize UI: date range sliders
        const minSlider = document.getElementById('time-min');
        const maxSlider = document.getElementById('time-max');
        if (minSlider && maxSlider) {
            [minSlider, maxSlider].forEach(s => { 
                s.min = minYear; 
                s.max = maxYear; 
            });
            minSlider.value = minYear;
            maxSlider.value = maxYear;
            const minDisplay = document.getElementById('date-display-min');
            const maxDisplay = document.getElementById('date-display-max');
            if (minDisplay) minDisplay.innerText = minYear;
            if (maxDisplay) maxDisplay.innerText = maxYear;
        } else {
            console.warn("Explore: sliders not found in DOM (#time-min/#time-max)");
        }

        // Helper to create value control (class dropdown or text input)
        function createValueControlForProperty(prop) {
            if (prop === 'class') {
                const sel = document.createElement('select');
                sel.className = 'filter-query';
                sel.style.padding = '8px';
                const empty = document.createElement('option');
                empty.value = '';
                empty.textContent = '(any)';
                sel.appendChild(empty);
                for (const c of classOptions) {
                    const opt = document.createElement('option');
                    opt.value = c;
                    opt.textContent = c;
                    sel.appendChild(opt);
                }
                return sel;
            } else {
                const input = document.createElement('input');
                input.type = 'text';
                input.className = 'filter-query';
                input.placeholder = 'Query... (Enter)';
                input.style.flexGrow = '1';
                input.style.padding = '8px';
                return input;
            }
        }

        // Build filter UI
        const filterContainer = document.getElementById('filter-rows');
        if (!filterContainer) {
            console.warn("Explore: #filter-rows not found - filters UI won't be available");
        }

        function addRow() {
            if (!filterContainer) return;
            markInteracted();
            const row = document.createElement('div');
            row.className = 'filter-row';
            row.style = 'display: flex; gap: 10px; margin-bottom: 10px; align-items:center;';

            const propSelect = document.createElement('select');
            propSelect.className = 'filter-property';
            propSelect.style.padding = '8px';
            propSelect.innerHTML = sortedKeys.map(k => `<option value="${k}">${k.replace(/_/g, ' ')}</option>`).join('');

            const initialProp = propSelect.value;
            const valueControl = createValueControlForProperty(initialProp);

            const removeBtn = document.createElement('button');
            removeBtn.className = 'remove-filter';
            removeBtn.style.cursor = 'pointer';
            removeBtn.style.background = 'none';
            removeBtn.style.border = 'none';
            removeBtn.style.fontSize = '20px';
            removeBtn.innerHTML = '&times;';

            row.appendChild(propSelect);
            row.appendChild(valueControl);
            row.appendChild(removeBtn);

            propSelect.addEventListener('change', (e) => {
                markInteracted();
                const newProp = e.target.value;
                const existingValueControl = row.querySelector('.filter-query');
                const newControl = createValueControlForProperty(newProp);
                if (existingValueControl && existingValueControl.tagName === 'INPUT' && newControl.tagName === 'INPUT') {
                    newControl.value = existingValueControl.value;
                }
                if (existingValueControl) existingValueControl.replaceWith(newControl);
                if (newControl.tagName === 'INPUT') {
                    newControl.addEventListener('keydown', ev => { if (ev.key === 'Enter') performSearch(); });
                } else {
                    newControl.addEventListener('change', () => { markInteracted(); performSearch(); });
                }
                performSearch();
            });

            if (valueControl.tagName === 'INPUT') {
                valueControl.addEventListener('keydown', e => { if (e.key === 'Enter') { markInteracted(); performSearch(); } });
            } else {
                valueControl.addEventListener('change', () => { markInteracted(); performSearch(); });
            }

            removeBtn.addEventListener('click', () => { markInteracted(); row.remove(); performSearch(); });

            filterContainer.appendChild(row);
        }

        // Search logic
        function performSearch() {
            console.debug("Explore: performSearch() invoked - userInteracted:", userInteracted);
            const generalEl = document.getElementById('general-search');
            const general = generalEl ? generalEl.value.trim().toLowerCase() : '';
            const minV = minSlider ? parseInt(minSlider.value, 10) : minYear;
            const maxV = maxSlider ? parseInt(maxSlider.value, 10) : maxYear;
            const rows = document.querySelectorAll('.filter-row');

            const results = searchData.filter(doc => {
                if (!doc || typeof doc !== 'object') return false;
                if (!doc.location || !doc.location.startsWith('/entity/')) return false;

                const matchesGeneral = !general || JSON.stringify(doc.properties).toLowerCase().includes(general);

                // Date range filter: only check the "date" property
                let inDateRange = true;
                const dateValue = doc.properties && doc.properties.date;
                if (dateValue) {
                    const docYears = extractYearsFromDateProperty(dateValue);
                    if (docYears.length > 0) {
                        // Accept if ANY year in the date property falls within range
                        inDateRange = docYears.some(y => y >= minV && y <= maxV);
                    } else {
                        // No valid years found in date property, include anyway
                        inDateRange = true;
                    }
                } else {
                    // No date property at all, include anyway (permissive)
                    inDateRange = true;
                }

                // Property filters (AND logic)
                let matchesAll = true;
                rows.forEach(row => {
                    const prop = row.querySelector('.filter-property').value;
                    const control = row.querySelector('.filter-query');
                    if (!control) return;
                    
                    let query = '';
                    if (control.tagName === 'INPUT') {
                        query = control.value.trim().toLowerCase();
                        if (!query) return;
                    } else if (control.tagName === 'SELECT') {
                        query = control.value.trim().toLowerCase();
                        if (!query) return;
                    }

                    const vals = doc.properties[prop] || [];
                    const found = vals.some(v => {
                        if (v === null || v === undefined) return false;
                        if (typeof v === 'object') {
                            const text = v.label || v.value || JSON.stringify(v);
                            return String(text).toLowerCase().includes(query);
                        } else {
                            return String(v).toLowerCase().includes(query);
                        }
                    });
                    if (!found) matchesAll = false;
                });

                return matchesGeneral && inDateRange && matchesAll;
            });

            console.debug("Explore: results count:", results.length);
            renderResults(results);
        }

        function renderResults(results) {
            let resultsToShow = results;
            let prefixNote = '';
            if (!userInteracted && results.length > PREVIEW_COUNT) {
                // pick PREVIEW_COUNT random entries
                const shuffled = results.slice();
                for (let i = shuffled.length - 1; i > 0; i--) {
                    const j = Math.floor(Math.random() * (i + 1));
                    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
                }
                resultsToShow = shuffled.slice(0, PREVIEW_COUNT);
                prefixNote = `<p>Showing ${PREVIEW_COUNT} random entities out of ${results.length}. Interact with the filters or sliders to see the full results.</p>`;
            }

            const html = resultsToShow.map(doc => {
                const props = doc.properties || {};

                // Title (shortened for the card, full text in the tooltip)
                const fullTitle = textOf(props.label) || "Untitled";
                const title = truncate(fullTitle, MAX_TITLE_LENGTH);

                // Image: entity image -> thumbnail -> default icon of its class -> generic icon
                const cls = textOf(props.class);
                const defaultIcon = normaliseImageUrl(classDefaultImage[cls]) || FALLBACK_ICON;
                const ownImage = normaliseImageUrl(urlOf(props.image) || urlOf(props.thumbnails));
                const imgSrc = ownImage || defaultIcon;
                const isIcon = !ownImage;
                const imgStyle = isIcon
                    ? "width:100%; height:100%; object-fit:contain; padding:28px; box-sizing:border-box;"
                    : "width:100%; height:100%; object-fit:cover;";

                return `
                <a href="..${escapeHtml(doc.location)}/" class="card-link" title="${escapeHtml(fullTitle)}">
                    <div class="card" style="border: 1px solid var(--md-typeset-table-color); border-radius: 8px; overflow: hidden; height: 100%;">
                        <div style="height: 180px; background: #eee;">
                            <img src="${escapeHtml(imgSrc)}" data-fallback="${escapeHtml(defaultIcon)}"
                                 style="${imgStyle}" loading="lazy" alt="${escapeHtml(fullTitle)}">
                        </div>
                        <div style="padding: 10px; text-align: center; min-height: 4.2em;">
                            <strong style="font-family: 'Crimson Pro', serif; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere;">${escapeHtml(title)}</strong>
                        </div>
                    </div>
                </a>`;
            }).join('') || '<p>No entities found.</p>';

            resultsGrid.innerHTML = prefixNote + html;

            // A missing/broken image (e.g. a thumbnail that is not on GitHub) falls back to the class icon
            resultsGrid.querySelectorAll('img[data-fallback]').forEach(img => {
                const useFallback = () => {
                    if (img.dataset.failed) return;                 // avoid loops if the fallback fails too
                    img.dataset.failed = "1";
                    img.src = img.dataset.fallback;
                    img.style.objectFit = "contain";
                    img.style.padding = "28px";
                    img.style.boxSizing = "border-box";
                };
                img.addEventListener('error', useFallback);
                if (img.complete && img.naturalWidth === 0 && img.currentSrc) useFallback();
            });
        }

        // Wire UI event listeners
        const addFilterBtn = document.getElementById('add-filter');
        if (addFilterBtn) addFilterBtn.addEventListener('click', () => { markInteracted(); addRow(); });

        const generalInput = document.getElementById('general-search');
        if (generalInput) generalInput.addEventListener('keydown', e => { if (e.key === 'Enter') { markInteracted(); performSearch(); } });

        if (minSlider && maxSlider) {
            [minSlider, maxSlider].forEach(s => s.addEventListener('input', () => {
                const minDisplay = document.getElementById('date-display-min');
                const maxDisplay = document.getElementById('date-display-max');
                if (minDisplay) minDisplay.innerText = minSlider.value;
                if (maxDisplay) maxDisplay.innerText = maxSlider.value;
                markInteracted();
                performSearch();
            }));
        }

        // Start UI: initial preview list
        addRow();
        performSearch();

        console.debug("Explore: initialization complete (preview shown)");
    } catch (err) {
        console.error("Explore script failed:", err);
    }
});