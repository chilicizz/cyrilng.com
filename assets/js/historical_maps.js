(function () {
  const CATALOG_URL = '/assets/data/historical_maps.json';
  const DEFAULT_SLUG = 'victoria-1889';
  const DEFAULT_OPACITY = 75;
  const HK_DEFAULT_CENTER = [22.281, 114.158];
  const HK_DEFAULT_ZOOM = 14;
  const LANDSD_ATTRIBUTION = 'Basemap &copy; <a href="https://api.portal.hkmapservice.gov.hk/disclaimer" target="_blank" rel="noopener">Lands Department</a>';
  const OSM_ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors';

  const selectEl = document.getElementById('historical_map_select');
  const prevBtn = document.getElementById('historical_map_prev');
  const nextBtn = document.getElementById('historical_map_next');
  const fitBtn = document.getElementById('historical_map_fit');
  const opacityInput = document.getElementById('historical_map_opacity');
  const opacityValue = document.getElementById('historical_map_opacity_value');
  const statusEl = document.getElementById('historical_map_status');
  const detailsEl = document.getElementById('historical_map_details');

  let catalog = null;
  let maps = [];
  let currentIndex = 0;
  let currentOpacity = DEFAULT_OPACITY / 100;
  let overlayLayer = null;
  let tileErrorCount = 0;
  let tileLoadCount = 0;

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function setStatus(message, isError) {
    if (!statusEl) return;
    statusEl.textContent = message || '';
    statusEl.classList.toggle('history-status-error', Boolean(isError));
  }

  function readQueryParams() {
    const params = new URLSearchParams(window.location.search);
    const slug = params.get('map');
    const rawOpacityParam = params.get('opacity');
    const rawOpacity = rawOpacityParam !== null && rawOpacityParam.trim() !== ''
      ? Number(rawOpacityParam)
      : NaN;
    const opacity = Number.isFinite(rawOpacity)
      ? Math.max(0, Math.min(100, Math.round(rawOpacity)))
      : DEFAULT_OPACITY;
    return { slug, opacity };
  }

  function syncUrl() {
    const selected = maps[currentIndex];
    if (!selected) return;
    const params = new URLSearchParams(window.location.search);
    params.set('map', selected.slug);
    params.set('opacity', String(Math.round(currentOpacity * 100)));
    const nextUrl = `${window.location.pathname}?${params.toString()}${window.location.hash}`;
    window.history.replaceState(null, '', nextUrl);
  }

  function createBaseLayers() {
    const landsdTopo = L.tileLayer(
      'https://mapapi.hkmapservice.gov.hk/gs/api/v1.0.0/xyz/basemap/WGS84/{z}/{x}/{y}.png',
      { maxZoom: 20, attribution: LANDSD_ATTRIBUTION }
    );
    const landsdTopoLabels = L.tileLayer(
      'https://mapapi.hkmapservice.gov.hk/gs/api/v1.0.0/xyz/label/hk/en/WGS84/{z}/{x}/{y}.png',
      { maxZoom: 20 }
    );
    const landsdImagery = L.tileLayer(
      'https://mapapi.hkmapservice.gov.hk/gs/api/v1.0.0/xyz/imagery/WGS84/{z}/{x}/{y}.png',
      { maxZoom: 20, attribution: LANDSD_ATTRIBUTION }
    );
    const landsdImageryLabels = L.tileLayer(
      'https://mapapi.hkmapservice.gov.hk/gs/api/v1.0.0/xyz/label/hk/en/WGS84/{z}/{x}/{y}.png',
      { maxZoom: 20 }
    );
    const osm = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: OSM_ATTRIBUTION
    });

    return {
      'Hong Kong Map (LandsD)': L.layerGroup([landsdTopo, landsdTopoLabels]),
      'Aerial Imagery (LandsD)': L.layerGroup([landsdImagery, landsdImageryLabels]),
      'OpenStreetMap': osm
    };
  }

  const map = L.map('historical_map', {
    center: HK_DEFAULT_CENTER,
    zoom: HK_DEFAULT_ZOOM,
    maxZoom: 20,
    minZoom: 10
  });

  const baseLayers = createBaseLayers();
  baseLayers['Hong Kong Map (LandsD)'].addTo(map);
  L.control.layers(baseLayers, null, { position: 'topright' }).addTo(map);

  map.createPane('historicalOverlay');
  map.getPane('historicalOverlay').style.zIndex = 450;

  function renderDetails(entry) {
    if (!detailsEl || !entry) return;
    const links = [];
    if (entry.csdiUrl) {
      links.push(`<a href="${escapeHtml(entry.csdiUrl)}" target="_blank" rel="noopener">CSDI Portal</a>`);
    }
    if (entry.downloadUrl) {
      links.push(`<a href="${escapeHtml(entry.downloadUrl)}" target="_blank" rel="noopener">Download GeoTIFF (ZIP)</a>`);
    }
    if (catalog?.sourceUrl) {
      links.push(`<a href="${escapeHtml(catalog.sourceUrl)}" target="_blank" rel="noopener">DATA.GOV.HK Dataset</a>`);
    }

    detailsEl.innerHTML = `
      <div class="history-details-header">
        <h2>${escapeHtml(entry.title)}</h2>
        <span class="history-badge">${escapeHtml(entry.year)}</span>
      </div>
      <div class="history-meta">
        <span><strong>Area:</strong> ${escapeHtml(entry.area)}</span>
        <span><strong>Scale:</strong> ${escapeHtml(entry.scale)}</span>
        <span><strong>Layer:</strong> <code>${escapeHtml(entry.layers)}</code></span>
      </div>
      <p>${escapeHtml(entry.description)}</p>
      <div class="history-links">${links.join(' &middot; ')}</div>
      <p class="history-note">
        ${escapeHtml(catalog?.attribution || 'Historical maps © Lands Department, HKSAR Government')}.
        Tiles are streamed directly from the CSDI Portal WMS service; scanned paper maps may show dark border collars around the sheet edge.
      </p>
    `;
  }

  function updateNavButtons() {
    if (prevBtn) prevBtn.disabled = currentIndex <= 0;
    if (nextBtn) nextBtn.disabled = currentIndex >= maps.length - 1;
  }

  function fitCurrentMap() {
    const entry = maps[currentIndex];
    if (!entry || !Array.isArray(entry.bounds) || entry.bounds.length !== 2) return;
    map.fitBounds(entry.bounds, { padding: [20, 20], maxZoom: 18 });
  }

  function showMap(index, shouldFit) {
    if (index < 0 || index >= maps.length) return;
    currentIndex = index;
    const entry = maps[index];

    if (selectEl && selectEl.value !== entry.slug) {
      selectEl.value = entry.slug;
    }
    updateNavButtons();
    renderDetails(entry);
    syncUrl();

    if (overlayLayer) {
      overlayLayer.off();
      map.removeLayer(overlayLayer);
      overlayLayer = null;
    }

    tileErrorCount = 0;
    tileLoadCount = 0;
    setStatus('Loading tiles…', false);

    overlayLayer = L.tileLayer.wms(entry.wmsUrl, {
      layers: entry.layers,
      styles: '',
      format: entry.format || 'image/png',
      transparent: true,
      version: '1.3.0',
      crs: L.CRS.EPSG3857,
      bounds: entry.bounds,
      opacity: currentOpacity,
      pane: 'historicalOverlay',
      maxZoom: 20,
      attribution: catalog?.attribution || 'Lands Department, HKSAR Government'
    });

    overlayLayer.on('loading', () => {
      tileErrorCount = 0;
      tileLoadCount = 0;
      setStatus('Loading tiles…', false);
    });

    overlayLayer.on('tileload', () => {
      tileLoadCount += 1;
    });

    overlayLayer.on('tileerror', () => {
      tileErrorCount += 1;
      if (tileErrorCount >= 3 && tileLoadCount === 0) {
        setStatus('Tiles failed to load from CSDI Portal.', true);
      }
    });

    overlayLayer.on('load', () => {
      if (tileErrorCount > 0 && tileLoadCount === 0) {
        setStatus('Tiles failed to load from CSDI Portal.', true);
      } else if (tileErrorCount > 0) {
        setStatus('Some tiles failed to load.', true);
      } else {
        setStatus('', false);
      }
    });

    overlayLayer.addTo(map);

    if (shouldFit) {
      fitCurrentMap();
    }
  }

  function populateSelect() {
    if (!selectEl) return;
    selectEl.innerHTML = maps.map((entry) => (
      `<option value="${escapeHtml(entry.slug)}">${escapeHtml(entry.year)} — ${escapeHtml(entry.title)} (${escapeHtml(entry.area)})</option>`
    )).join('');
  }

  function attachEvents() {
    selectEl?.addEventListener('change', (event) => {
      const idx = maps.findIndex((entry) => entry.slug === event.target.value);
      if (idx >= 0) showMap(idx, true);
    });

    prevBtn?.addEventListener('click', () => {
      if (currentIndex > 0) showMap(currentIndex - 1, true);
    });

    nextBtn?.addEventListener('click', () => {
      if (currentIndex < maps.length - 1) showMap(currentIndex + 1, true);
    });

    fitBtn?.addEventListener('click', () => {
      fitCurrentMap();
    });

    opacityInput?.addEventListener('input', (event) => {
      const pct = Number(event.target.value);
      currentOpacity = Math.max(0, Math.min(1, pct / 100));
      if (opacityValue) opacityValue.textContent = `${Math.round(pct)}%`;
      if (overlayLayer) overlayLayer.setOpacity(currentOpacity);
      syncUrl();
    });
  }

  async function init() {
    const initial = readQueryParams();
    currentOpacity = initial.opacity / 100;
    if (opacityInput) opacityInput.value = String(initial.opacity);
    if (opacityValue) opacityValue.textContent = `${initial.opacity}%`;

    try {
      const response = await fetch(CATALOG_URL);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      catalog = await response.json();
      maps = Array.isArray(catalog?.maps) ? catalog.maps : [];
      if (!maps.length) {
        throw new Error('Historical maps catalog is empty.');
      }

      populateSelect();
      attachEvents();

      const requestedIndex = initial.slug
        ? maps.findIndex((entry) => entry.slug === initial.slug)
        : -1;
      const defaultIndex = maps.findIndex((entry) => entry.slug === DEFAULT_SLUG);
      const startIndex = requestedIndex >= 0 ? requestedIndex : (defaultIndex >= 0 ? defaultIndex : 0);

      showMap(startIndex, true);
    } catch (err) {
      console.error('Failed to load historical maps catalog:', err);
      if (selectEl) {
        selectEl.innerHTML = '<option value="">Unavailable</option>';
        selectEl.disabled = true;
      }
      setStatus('Unable to load historical maps catalog.', true);
      if (detailsEl) {
        detailsEl.innerHTML = '<p style="color: #ff8a8a;">Failed to load the historical maps list. Please try again later.</p>';
      }
    }
  }

  init();
})();
