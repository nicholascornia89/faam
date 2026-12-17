// Run now if the page is already loaded (MkDocs Material instant navigation never fires DOMContentLoaded again)
function onReady(fn) {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", fn);
    else fn();
}

onReady(async function() {
    console.debug("Explore: starting script");
    if (!document.getElementById('explore-year-range-styles')) {
        const style = document.createElement('style');
        style.id = 'explore-year-range-styles';
        style.textContent = `
            .year-range-control {
                position: relative !important;
                display: block !important;
                width: min(100%, 560px) !important;
                height: 36px !important;
                min-height: 36px !important;
                margin: 8px 0 !important;
                padding: 0 !important;
                touch-action: none;
                --range-start: 0%;
                --range-end: 100%;
            }
            .year-range-control .year-range-track {
                position: absolute;
                top: 16px;
                right: 9px;
                left: 9px;
                height: 4px;
                border-radius: 4px;
                pointer-events: none;
                background: linear-gradient(
                    to right,
                    var(--md-default-fg-color--lighter, #aaa) 0%,
                    var(--md-default-fg-color--lighter, #aaa) var(--range-start),
                    var(--md-accent-fg-color, #792b4f) var(--range-start),
                    var(--md-accent-fg-color, #792b4f) var(--range-end),
                    var(--md-default-fg-color--lighter, #aaa) var(--range-end),
                    var(--md-default-fg-color--lighter, #aaa) 100%
                );
            }
            .year-range-control input.year-range-input {
                position: absolute !important;
                inset: 0 !important;
                display: block !important;
                width: 100% !important;
                height: 36px !important;
                min-height: 36px !important;
                margin: 0 !important;
                padding: 0 !important;
                border: 0 !important;
                pointer-events: none !important;
                appearance: none !important;
                -webkit-appearance: none !important;
                background: transparent !important;
            }
            .year-range-control input.year-range-input::-webkit-slider-runnable-track {
                height: 4px;
                background: transparent;
            }
            .year-range-control input.year-range-input::-moz-range-track {
                height: 4px;
                background: transparent;
            }
            .year-range-control input.year-range-input::-webkit-slider-thumb {
                width: 18px;
                height: 18px;
                margin-top: -7px;
                border: 2px solid var(--md-default-bg-color, #fff);
                border-radius: 50%;
                background: var(--md-accent-fg-color, #792b4f);
                box-shadow: 0 0 0 1px var(--md-accent-fg-color, #792b4f);
                pointer-events: auto;
                appearance: none;
                -webkit-appearance: none;
                cursor: grab;
            }
            .year-range-control input.year-range-input::-moz-range-thumb {
                width: 14px;
                height: 14px;
                border: 2px solid var(--md-default-bg-color, #fff);
                border-radius: 50%;
                background: var(--md-accent-fg-color, #792b4f);
                box-shadow: 0 0 0 1px var(--md-accent-fg-color, #792b4f);
                pointer-events: auto;
                cursor: grab;
            }
            .search-result-count {
                margin: 4px 0 12px;
                color: var(--md-default-fg-color--light, #666);
                font-size: 0.9em;
            }
        `;
        document.head.appendChild(style);
    }

    const resultsGrid = document.getElementById('search-results');
    if (!resultsGrid) {
        console.warn("Explore: #search-results not found - aborting script");
        return;
    }
    if (resultsGrid.dataset.exploreControllerInitialized === 'true') {
        console.debug("Explore: controller already initialized");
        return;
    }
    resultsGrid.dataset.exploreControllerInitialized = 'true';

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
        if (typeof v === 'string') {
            const value = v.trim();
            return value === 'None' || value === 'null' ? '' : value;
        }
        if (Array.isArray(v)) {
            for (const x of v) { const u = urlOf(x); if (u) return u; }
            return '';
        }
        if (typeof v === 'object') {
            for (const key of ['value', 'url', '@id', 'id', 'src', 'href', 'path', 'image', 'thumbnail']) {
                const url = urlOf(v[key]);
                if (url) return url;
            }
        }
        return '';
    }

    // Repairs 'https:/host/...' (single slash) and turns repository paths ('data/faam/...') into raw URLs
    function normaliseImageUrl(u, pageHref) {
        if (!u) return '';
        u = u.replace(/^(https?):\/+/i, '$1://');
        if (/^(https?:)?\/\//i.test(u)) return u;
        const p = u.replace(/^\/+/, '').replace(/^(\.\/)+/, '');
        if (/^(data|faam)\//.test(p)) return rawBase + p;
        if (pageHref) {
            try {
                return new URL(u, new URL(pageHref, document.baseURI)).href;
            } catch (error) {
                console.debug('Explore: could not resolve relative image URL', u, error);
            }
        }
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

        // Extract 4-digit years from numeric, string, array, or nested date values.
        function extractYearsFromDateProperty(dateValue) {
            const years = new Set();
            const visit = value => {
                if (typeof value === 'number' && Number.isInteger(value) && value >= 1000 && value <= 3000) {
                    years.add(value);
                } else if (typeof value === 'string') {
                    const matches = value.matchAll(/\b(?:1\d{3}|2\d{3}|3000)\b/g);
                    for (const match of matches) years.add(Number(match[0]));
                } else if (Array.isArray(value)) {
                    value.forEach(visit);
                } else if (value && typeof value === 'object') {
                    Object.values(value).forEach(visit);
                }
            };
            visit(dateValue);
            return Array.from(years);
        }
        // Build propertyKeys and allYears (from date property only)
        for (let i = 0; i < searchData.length; i++) {
            const doc = searchData[i];
            if (!doc || typeof doc !== 'object') continue;
            if (doc.properties && typeof doc.properties === 'object') {
                Object.keys(doc.properties).forEach(k => propertyKeys.add(k));
                
                allYears.push(...extractYearsFromDateProperty(doc.properties.date));
            }
        }

        console.debug("Explore: properties detected:", Array.from(propertyKeys).sort());
        console.debug("Explore: years extracted from 'date' property:", allYears.length);

        const sortedKeys = Array.from(propertyKeys).sort();
        let propertyDatalist = document.getElementById('explore-property-options');
        if (!propertyDatalist) {
            propertyDatalist = document.createElement('datalist');
            propertyDatalist.id = 'explore-property-options';
            document.body.appendChild(propertyDatalist);
        }
        propertyDatalist.replaceChildren();
        sortedKeys.forEach(key => {
            const option = document.createElement('option');
            option.value = key;
            propertyDatalist.appendChild(option);
        });
        const minYear = (allYears.length > 0) ? Math.min(...allYears) : 0;
        const maxYear = (allYears.length > 0) ? Math.max(...allYears) : 2030;

        // Keep the existing range inputs and IDs, but present them as one dual-thumb control.
        const minSlider = document.getElementById('time-min');
        const maxSlider = document.getElementById('time-max');
        const minDisplay = document.getElementById('date-display-min');
        const maxDisplay = document.getElementById('date-display-max');
        let yearRangeControl;
        let yearRangeTrack;
        if (minSlider && maxSlider) {
            yearRangeControl = document.getElementById('year-range-control');
            if (!yearRangeControl) {
                yearRangeControl = document.createElement('div');
                yearRangeControl.id = 'year-range-control';
                yearRangeControl.className = 'year-range-control';
                yearRangeTrack = document.createElement('div');
                yearRangeTrack.className = 'year-range-track';
                yearRangeTrack.setAttribute('aria-hidden', 'true');
                const originalParent = minSlider.parentNode;
                originalParent.insertBefore(yearRangeControl, minSlider);
                yearRangeControl.append(yearRangeTrack, minSlider, maxSlider);
            } else {
                yearRangeTrack = yearRangeControl.querySelector('.year-range-track');
                if (!yearRangeTrack) {
                    yearRangeTrack = document.createElement('div');
                    yearRangeTrack.className = 'year-range-track';
                    yearRangeTrack.setAttribute('aria-hidden', 'true');
                    yearRangeControl.prepend(yearRangeTrack);
                }
                yearRangeControl.append(minSlider, maxSlider);
            }

            [minSlider, maxSlider].forEach(slider => {
                slider.type = 'range';
                slider.min = String(minYear);
                slider.max = String(maxYear);
                slider.step = '1';
                slider.classList.add('year-range-input');
            });
            minSlider.classList.add('year-range-min');
            maxSlider.classList.add('year-range-max');
            minSlider.setAttribute('aria-label', 'Earliest year');
            maxSlider.setAttribute('aria-label', 'Latest year');
            minSlider.value = String(minYear);
            maxSlider.value = String(maxYear);

            const updateYearRange = (changed) => {
                let minValue = Number(minSlider.value);
                let maxValue = Number(maxSlider.value);
                if (minValue > maxValue) {
                    if (changed === minSlider) maxValue = minValue;
                    else minValue = maxValue;
                    minSlider.value = String(minValue);
                    maxSlider.value = String(maxValue);
                }
                const span = maxYear - minYear || 1;
                const start = ((minValue - minYear) / span) * 100;
                const end = ((maxValue - minYear) / span) * 100;
                yearRangeControl.style.setProperty('--range-start', `${start}%`);
                yearRangeControl.style.setProperty('--range-end', `${end}%`);
                minSlider.style.zIndex = minValue > maxYear - 1 ? '4' : '3';
                maxSlider.style.zIndex = minValue > maxYear - 1 ? '3' : '4';
                if (minDisplay) minDisplay.textContent = String(minValue);
                if (maxDisplay) maxDisplay.textContent = String(maxValue);
            };
            const setYearFromPointer = (event, slider) => {
                const bounds = yearRangeControl.getBoundingClientRect();
                const thumbInset = 9;
                const usableWidth = Math.max(1, bounds.width - thumbInset * 2);
                const ratio = Math.max(0, Math.min(1,
                    (event.clientX - bounds.left - thumbInset) / usableWidth));
                slider.value = String(Math.round(minYear + ratio * (maxYear - minYear)));
                slider.dispatchEvent(new Event('input', { bubbles: true }));
            };
            let activeYearSlider = null;
            yearRangeControl.addEventListener('pointerdown', event => {
                if (event.button !== 0 && event.pointerType !== 'touch') return;
                const bounds = yearRangeControl.getBoundingClientRect();
                const usableWidth = Math.max(1, bounds.width - 18);
                const position = Math.max(0, Math.min(1, (event.clientX - bounds.left - 9) / usableWidth));
                const minPosition = (Number(minSlider.value) - minYear) / (maxYear - minYear || 1);
                const maxPosition = (Number(maxSlider.value) - minYear) / (maxYear - minYear || 1);
                activeYearSlider = Math.abs(position - minPosition) <= Math.abs(position - maxPosition)
                    ? minSlider : maxSlider;
                event.preventDefault();
                yearRangeControl.setPointerCapture(event.pointerId);
                setYearFromPointer(event, activeYearSlider);
            });
            yearRangeControl.addEventListener('pointermove', event => {
                if (activeYearSlider && yearRangeControl.hasPointerCapture(event.pointerId)) {
                    setYearFromPointer(event, activeYearSlider);
                }
            });
            const endYearDrag = event => {
                if (yearRangeControl.hasPointerCapture(event.pointerId)) {
                    yearRangeControl.releasePointerCapture(event.pointerId);
                }
                activeYearSlider = null;
            };
            yearRangeControl.addEventListener('pointerup', endYearDrag);
            yearRangeControl.addEventListener('pointercancel', endYearDrag);
            updateYearRange();
            [minSlider, maxSlider].forEach(slider => {
                slider.addEventListener('input', () => {
                    updateYearRange(slider);
                    markInteracted();
                    performSearch();
                });
                slider.addEventListener('change', () => {
                    updateYearRange(slider);
                    markInteracted();
                    performSearch();
                });
            });
        } else {
            console.warn("Explore: sliders not found in DOM (#time-min/#time-max)");
        }

        let resultCount = document.getElementById('search-result-count');
        if (!resultCount) {
            resultCount = document.createElement('p');
            resultCount.id = 'search-result-count';
            resultCount.className = 'search-result-count';
        }
        resultCount.setAttribute('role', 'status');
        resultCount.setAttribute('aria-live', 'polite');
        if (yearRangeControl) {
            yearRangeControl.insertAdjacentElement('afterend', resultCount);
        } else if (minSlider || maxSlider) {
            (minSlider || maxSlider).insertAdjacentElement('afterend', resultCount);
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

            const propInput = document.createElement('input');
            propInput.type = 'search';
            propInput.className = 'filter-property explore-control';
            propInput.setAttribute('list', propertyDatalist.id);
            propInput.setAttribute('aria-label', 'Search properties');
            propInput.placeholder = 'Search properties…';
            propInput.value = sortedKeys[0] || '';

            const valueControl = createValueControlForProperty(propInput.value);

            const removeBtn = document.createElement('button');
            removeBtn.className = 'remove-filter';
            removeBtn.style.cursor = 'pointer';
            removeBtn.style.background = 'none';
            removeBtn.style.border = 'none';
            removeBtn.style.fontSize = '20px';
            removeBtn.innerHTML = '&times;';

            row.appendChild(propInput);
            row.appendChild(valueControl);
            row.appendChild(removeBtn);

            const updatePropertyControl = () => {
                markInteracted();
                const existingValueControl = row.querySelector('.filter-query');
                const newControl = createValueControlForProperty(propInput.value);
                if (existingValueControl && existingValueControl.tagName === 'INPUT' && newControl.tagName === 'INPUT') {
                    newControl.value = existingValueControl.value;
                }
                if (existingValueControl) existingValueControl.replaceWith(newControl);
                bindValueControl(newControl);
                performSearch();
            };
            propInput.addEventListener('change', updatePropertyControl);
            propInput.addEventListener('keydown', event => {
                if (event.key === 'Enter') {
                    event.preventDefault();
                    updatePropertyControl();
                }
            });

            bindValueControl(valueControl);

            removeBtn.addEventListener('click', () => { markInteracted(); row.remove(); performSearch(); });

            filterContainer.appendChild(row);
        }

        function bindValueControl(control) {
            if (control.tagName === 'INPUT') {
                control.addEventListener('keydown', event => {
                    if (event.key === 'Enter') {
                        markInteracted();
                        performSearch();
                    }
                });
                control.addEventListener('change', () => {
                    markInteracted();
                    performSearch();
                });
            } else {
                control.addEventListener('change', () => {
                    markInteracted();
                    performSearch();
                });
            }
        }

        // Search logic
        function performSearch() {
            console.debug("Explore: performSearch() invoked - userInteracted:", userInteracted);
            const generalEl = document.getElementById('general-search');
            const general = generalEl ? generalEl.value.trim().toLowerCase() : '';
            const minRaw = minSlider ? Number(minSlider.value) : minYear;
            const maxRaw = maxSlider ? Number(maxSlider.value) : maxYear;
            let minV = Number.isFinite(minRaw) ? minRaw : minYear;
            let maxV = Number.isFinite(maxRaw) ? maxRaw : maxYear;
            if (minV > maxV) [minV, maxV] = [maxV, minV];
            const rows = document.querySelectorAll('.filter-row');

            const results = searchData.filter(doc => {
                if (!doc || typeof doc !== 'object') return false;
                if (!doc.location || !doc.location.startsWith('/entity/')) return false;

                const matchesGeneral = !general ||
                    JSON.stringify(doc.properties || {}).toLowerCase().includes(general);

                // Only properties.date is used; records without a valid date remain included.
                const docYears = extractYearsFromDateProperty(doc.properties?.date);
                const inDateRange = docYears.length === 0 || docYears.some(year => year >= minV && year <= maxV);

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

                    const rawValues = doc.properties?.[prop];
                    const vals = Array.isArray(rawValues)
                        ? rawValues
                        : rawValues === null || rawValues === undefined ? [] : [rawValues];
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
            if (resultCount) {
                resultCount.textContent = `${results.length.toLocaleString()} search ${results.length === 1 ? 'result' : 'results'}`;
            }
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
                const entityHref = `..${doc.location}/`;
                const ownImageValue = urlOf(props.image) || urlOf(props.thumbnail) ||
                    urlOf(props.thumbnails) || urlOf(props.image_url) || urlOf(props.thumbnail_url);
                const ownImage = normaliseImageUrl(ownImageValue, entityHref);
                const imgSrc = ownImage || defaultIcon;
                const isIcon = !ownImage;
                const imgStyle = isIcon
                    ? "width:100%; height:100%; object-fit:contain; padding:28px; box-sizing:border-box;"
                    : "width:100%; height:100%; object-fit:cover;";

                return `
                <a href="${escapeHtml(entityHref)}" class="card-link" title="${escapeHtml(fullTitle)}">
                    <div class="card" style="border: 1px solid var(--md-typeset-table-color); border-radius: 8px; overflow: hidden; height: 100%;">
                        <div style="height: 270px; background: #eee;">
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

        // Start UI: initial preview list
        addRow();
        performSearch();

        console.debug("Explore: initialization complete (preview shown)");
    } catch (err) {
        console.error("Explore script failed:", err);
    }
});