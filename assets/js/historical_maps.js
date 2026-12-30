(function () {
  const CATALOG_URL = '/assets/data/historical_maps.json';
  const TILE_PROXY_BASE_URL = 'https://spark.cyrilng.com/historical-maps';
  const DEFAULT_SLUG = 'victoria-1889';
  const DEFAULT_OPACITY = 75;
  const MAX_BLEND = 200;
  const HK_DEFAULT_CENTER = [22.281, 114.158];
  const HK_DEFAULT_ZOOM = 14;
  const MAX_CONCURRENT_TILES = 6;
  const MAX_TILE_RETRIES = 2;
  const TILE_TIMEOUT_MS = 20000;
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
  let currentBlend = DEFAULT_OPACITY;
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
      ? Math.max(0, Math.min(MAX_BLEND, Math.round(rawOpacity)))
      : DEFAULT_OPACITY;
    return { slug, opacity };
  }

  function applyBlend(value) {
    currentBlend = Math.max(0, Math.min(MAX_BLEND, Math.round(value)));
    const historicalOpacity = Math.min(currentBlend, 100) / 100;
    const baseOpacity = 1 - Math.max(0, currentBlend - 100) / 100;

    baseTileLayers.forEach((layer) => layer.setOpacity(baseOpacity));
    if (opacityValue) {
      opacityValue.textContent = `Map ${Math.round(historicalOpacity * 100)}% / base ${Math.round(baseOpacity * 100)}%`;
    }
    if (opacityInput) {
      opacityInput.setAttribute(
        'aria-valuetext',
        `${Math.round(historicalOpacity * 100)}% historical map, ${Math.round(baseOpacity * 100)}% basemap`
      );
    }
    map.getContainer().classList.toggle('history-map-fade-white', currentBlend > 100);
    if (overlayLayer) overlayLayer.setOpacity(historicalOpacity);
  }

  function syncUrl() {
    const selected = maps[currentIndex];
    if (!selected) return;
    const params = new URLSearchParams(window.location.search);
    params.set('map', selected.slug);
    params.set('opacity', String(currentBlend));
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
  const baseTileLayers = [];
  Object.values(baseLayers).forEach((layer) => {
    if (layer.eachLayer) {
      layer.eachLayer((tileLayer) => baseTileLayers.push(tileLayer));
    } else {
      baseTileLayers.push(layer);
    }
  });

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
        Tiles are proxied and cached via <code>spark.cyrilng.com</code> from the CSDI Portal WMS service; scanned paper maps may show dark border collars around the sheet edge.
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

  const ThrottledTileLayer = L.TileLayer.extend({
    initialize: function (url, options) {
      L.TileLayer.prototype.initialize.call(this, url, options);
      this._queue = [];
      this._inFlight = 0;
      this._retryTimers = new Set();
      this._maxConcurrent = options.maxConcurrent || MAX_CONCURRENT_TILES;
      this._maxRetries = options.maxRetries ?? MAX_TILE_RETRIES;
      this._timeoutMs = options.tileTimeoutMs || TILE_TIMEOUT_MS;
      this._destroyed = false;
    },

    onRemove: function (targetMap) {
      this._destroyed = true;
      this._queue.forEach((job) => {
        job.cancelled = true;
        if (job.timeoutId) clearTimeout(job.timeoutId);
      });
      this._queue = [];
      this._retryTimers.forEach((id) => clearTimeout(id));
      this._retryTimers.clear();
      L.TileLayer.prototype.onRemove.call(this, targetMap);
    },

    _removeTile: function (key) {
      const tileObj = this._tiles[key];
      const job = tileObj?.el?._queueJob;
      if (job) {
        job.cancelled = true;
        if (job.timeoutId) {
          clearTimeout(job.timeoutId);
          job.timeoutId = null;
        }
        if (job.retryTimer) {
          clearTimeout(job.retryTimer);
          this._retryTimers.delete(job.retryTimer);
          job.retryTimer = null;
        }
        if (job.active) {
          job.active = false;
          tileObj.el.onload = null;
          tileObj.el.onerror = null;
          tileObj.el.src = '';
          this._inFlight = Math.max(0, this._inFlight - 1);
          this._drainQueue();
        }
      }
      L.TileLayer.prototype._removeTile.call(this, key);
    },

    createTile: function (coords, done) {
      const tile = document.createElement('img');
      tile.alt = '';
      tile.setAttribute('role', 'presentation');
      tile.className = 'leaflet-tile';

      if (this.options.crossOrigin || this.options.crossOrigin === '') {
        tile.crossOrigin = this.options.crossOrigin === true ? '' : this.options.crossOrigin;
      }

      const job = {
        tile,
        url: this.getTileUrl(coords),
        done,
        attempts: 0,
        active: false,
        cancelled: false,
        timeoutId: null,
        retryTimer: null
      };
      tile._queueJob = job;

      this._queue.push(job);
      this._drainQueue();
      return tile;
    },

    _drainQueue: function () {
      if (this._destroyed) return;
      while (this._inFlight < this._maxConcurrent && this._queue.length > 0) {
        const job = this._queue.shift();
        if (job.cancelled) continue;
        this._startJob(job);
      }
    },

    _finishJob: function (job, err) {
      if (job.timeoutId) {
        clearTimeout(job.timeoutId);
        job.timeoutId = null;
      }
      job.tile.onload = null;
      job.tile.onerror = null;
      if (job.active) {
        job.active = false;
        this._inFlight = Math.max(0, this._inFlight - 1);
      }
      this._drainQueue();
      if (!job.cancelled && !this._destroyed) {
        job.done(err, job.tile);
      }
    },

    _handleFailure: function (job, err) {
      if (job.timeoutId) {
        clearTimeout(job.timeoutId);
        job.timeoutId = null;
      }
      job.tile.onload = null;
      job.tile.onerror = null;
      job.tile.src = '';
      if (job.active) {
        job.active = false;
        this._inFlight = Math.max(0, this._inFlight - 1);
      }

      if (job.cancelled || this._destroyed) {
        this._drainQueue();
        return;
      }

      if (job.attempts <= this._maxRetries) {
        const delayMs = 600 * job.attempts;
        const timerId = setTimeout(() => {
          this._retryTimers.delete(timerId);
          job.retryTimer = null;
          if (!job.cancelled && !this._destroyed) {
            this._queue.push(job);
            this._drainQueue();
          }
        }, delayMs);
        job.retryTimer = timerId;
        this._retryTimers.add(timerId);
        this._drainQueue();
      } else {
        this._drainQueue();
        job.done(err || new Error('Tile failed to load'), job.tile);
      }
    },

    _startJob: function (job) {
      job.active = true;
      job.attempts += 1;
      this._inFlight += 1;

      job.tile.onload = () => {
        this._finishJob(job, null);
      };

      job.tile.onerror = (err) => {
        this._handleFailure(job, err);
      };

      job.timeoutId = setTimeout(() => {
        if (!job.active || job.cancelled || this._destroyed) return;
        this._handleFailure(job, new Error('Tile request timed out'));
      }, this._timeoutMs);

      job.tile.src = job.url;
    }
  });

  function showMap(index, shouldFit) {
    if (index < 0 || index >= maps.length) return;
    map.stop();
    currentIndex = index;
    const entry = maps[index];

    if (selectEl && selectEl.value !== entry.slug) {
      selectEl.value = entry.slug;
    }
    updateNavButtons();
    renderDetails(entry);
    syncUrl();

    if (overlayLayer) {
      // Let Leaflet detach its map listeners before clearing the layer's own listeners.
      map.removeLayer(overlayLayer);
      overlayLayer.off();
      overlayLayer = null;
    }

    tileErrorCount = 0;
    tileLoadCount = 0;
    setStatus('Loading tiles…', false);

    const tileUrl = `${TILE_PROXY_BASE_URL}/${encodeURIComponent(entry.slug)}/tiles/{z}/{x}/{y}.png`;
    overlayLayer = new ThrottledTileLayer(tileUrl, {
      bounds: entry.bounds,
      opacity: Math.min(currentBlend, 100) / 100,
      pane: 'historicalOverlay',
      tileSize: 512,
      zoomOffset: -1,
      updateWhenIdle: true,
      updateWhenZooming: false,
      keepBuffer: 1,
      minZoom: 10,
      maxZoom: 20,
      maxConcurrent: MAX_CONCURRENT_TILES,
      maxRetries: MAX_TILE_RETRIES,
      tileTimeoutMs: TILE_TIMEOUT_MS,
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
      if (tileErrorCount >= 2 && tileLoadCount === 0) {
        setStatus('Tiles failed to load.', true);
      }
    });

    overlayLayer.on('load', () => {
      if (tileErrorCount > 0 && tileLoadCount === 0) {
        setStatus('Tiles failed to load.', true);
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
      applyBlend(Number(event.target.value));
      syncUrl();
    });
  }

  async function init() {
    const initial = readQueryParams();
    if (opacityInput) opacityInput.value = String(initial.opacity);
    applyBlend(initial.opacity);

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
