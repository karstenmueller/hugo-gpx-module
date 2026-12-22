(function (global) {
  'use strict';

  // Resolve Leaflet from window.L on each use: a page-level `const L` shadows
  // the bare identifier and breaks every map.
  function getLeaflet() {
    const leaflet = global.L;
    if (!leaflet || typeof leaflet.map !== 'function' || !leaflet.control) return null;
    return leaflet;
  }

  // Third-party text (e.g. OSM tags) must never reach innerHTML unescaped.
  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  function safeHttpUrl(value) {
    try {
      const url = new URL(value, global.location.href);
      return (url.protocol === 'http:' || url.protocol === 'https:') ? url.href : null;
    } catch { return null; }
  }

  // Module-wide Leaflet reference, resolved lazily from window.L by init() (see getLeaflet).
  let Leaflet = null;

  class GPXMapHandler {
    constructor(mapId, statsId, gpxFiles, config) {
      this.mapId = mapId;
      this.statsId = statsId;
      this.gpxFiles = gpxFiles;
      this.config = config;

      this.map = null;
      this.routeLayers = new Map();
      this.markerLayers = new Map();
      this.harborLayer = null;
      this.routeData = new Map();
      this.routeStats = new Map();
      this.colorIndex = 0;

      this.colors = (config.colors && Array.isArray(config.colors) && config.colors.length > 0)
        ? config.colors
        : ['#e74c3c', '#3498db', '#2ecc71', '#f39c12', '#9b59b6'];

      this.focusMarker = null;
      this.isElevationVisible = this.config.ele.active;
      // Start unit comes from the shortcode (`units`: "km" | "M"; "nm" is the former name of "M").
      // Older configs without it: NM if the unit toggle is shown, otherwise KM.
      this.useNauticalMiles = this.config.units
        ? this.config.units === 'M' || this.config.units === 'nm'
        : String(this.config.showUnitToggle) === 'true';

      this._harborHandler = this.loadHarbors.bind(this);
    }

    formatDistance(distKm) {
      if (this.useNauticalMiles) {
        return (distKm * 0.539957).toFixed(2) + " M";
      }
      return distKm.toFixed(2) + " km";
    }

    // Speed in m/s -> "5.2 kn" (nautical) or "18.7 km/h"
    formatSpeed(ms, withUnit = true) {
      if (ms === null || ms === undefined || !isFinite(ms)) return '--';
      const v = this.useNauticalMiles ? ms * 1.943844 : ms * 3.6;
      return v.toFixed(1) + (withUnit ? (this.useNauticalMiles ? ' kn' : ' km/h') : '');
    }

    speedUnit() { return this.useNauticalMiles ? 'kn' : 'km/h'; }

    _speedPills(s) {
      if (!s.avgSpeed) return '';
      const max = s.maxSpeed ? ` · max ${this.formatSpeed(s.maxSpeed)} (${s.maxBasis})` : '';
      return `<span class="route-stat-pill gpx-text-muted" title="${this.config.txt.speed}: Ø under way (≥ 1 kn) · max = fastest ${s.maxBasis}">⛵ Ø ${this.formatSpeed(s.avgSpeed)}${max}</span>`;
    }

    _popupHtml(routeName, stats) {
      const showEleInfo = String(this.config.ele.info) !== 'false';
      let elevHtml = '';
      if (showEleInfo) {
        elevHtml = `<span class="gpx-popup-stat">🏔️ Elev: <span style="color:#28a745">↗ ${stats.elevationGain}m</span> <span style="color:#dc3545">↘ ${stats.elevationLoss}m</span></span>`;
      }
      let speedHtml = '';
      if (stats.avgSpeed) {
        speedHtml = `<span class="gpx-popup-stat">⛵ ${this.config.txt.speed}: <b>Ø ${this.formatSpeed(stats.avgSpeed)}</b>${stats.maxSpeed ? ` · max ${this.formatSpeed(stats.maxSpeed)} (${stats.maxBasis})` : ''}</span>`;
      }
      return `
            <div class="gpx-popup-content">
                <span class="gpx-popup-title">${escapeHtml(routeName)}</span>
                <span class="gpx-popup-stat">📏 Dist: <b>${this.formatDistance(stats.distance)}</b></span>
                ${elevHtml}
                ${speedHtml}
            </div>
        `;
    }

    updateDistanceUnit(isNautical) {
      this.useNauticalMiles = isNautical;

      this.updateUnitButton();
      this.updateAllComponents();
      this.createRouteSelector();
      this.updatePopups();
    }

    updateUnitButton() {
      const btn = document.getElementById(`${this.mapId}-unit-toggle`);
      if (!btn) return;

      if (this.useNauticalMiles) {
        btn.textContent = 'M';
        btn.style.background = '#0056b3';
      } else {
        btn.textContent = 'km';
        btn.style.background = '#17a2b8';
      }
    }

    updatePopups() {
      const showEleInfo = String(this.config.ele.info) !== 'false';

      this.routeLayers.forEach((layer, index) => {
        const stats = this.routeStats.get(index);
        const data = this.routeData.get(index);
        layer.bindPopup(this._popupHtml(data.popupName || data.name, stats));
      });
    }

    async init() {
      const L = getLeaflet();
      if (!L) {
        // Leaflet not available yet.
        this._leafletRetries = (this._leafletRetries || 0) + 1;
        if (this._leafletRetries > 100) {
          console.error("GPX Init Error: Leaflet (window.L) is not available");
          return;
        }
        setTimeout(() => this.init(), 50);
        return;
      }
      this._leafletRetries = 0;
      Leaflet = L;
      try { await this.initMap(); await this.loadGPXFiles(); }
      catch (err) { console.error("GPX Init Error:", err); }
    }

    async initMap() {
      const L = getLeaflet();
      if (!L) return Promise.reject('Leaflet (window.L) not available');
      return new Promise((resolve, reject) => {
        const el = document.getElementById(this.mapId);
        if (!el) return reject('Map element missing');

        this.map = Leaflet.map(this.mapId, {
          zoomControl: false,
          attributionControl: true,
          preferCanvas: true,
          zoomAnimation: true,
          markerZoomAnimation: true,
          fadeAnimation: true,
          inertia: true
        });

        // Add Transparent Zoom Control to Bottom Right
        const zoomCtrl = Leaflet.control.zoom({ position: 'bottomright' }).addTo(this.map);
        const zoomContainer = zoomCtrl.getContainer();
        if (zoomContainer) {
          zoomContainer.style.opacity = '0.9';
          const links = zoomContainer.querySelectorAll('a');
          links.forEach(link => {
            link.style.backgroundColor = 'rgba(255, 255, 255, 0.85)';
            link.style.color = '#333';
            link.style.border = '1px solid #ccc';
          });
        }

        // Add Fullscreen Control
        const fsCtrl = Leaflet.Control.extend({
          onAdd: () => {
            const btn = Leaflet.DomUtil.create('button', 'leaflet-bar leaflet-control leaflet-control-custom');
            btn.style.backgroundColor = 'rgba(255, 255, 255, 0.85)';
            btn.style.width = '30px';
            btn.style.height = '30px';
            btn.style.cursor = 'pointer';
            btn.style.border = '2px solid rgba(0,0,0,0.2)';
            btn.style.display = 'flex';
            btn.style.alignItems = 'center';
            btn.style.justifyContent = 'center';
            btn.style.fontSize = '18px';
            btn.style.color = '#333';
            btn.innerHTML = '⛶';
            btn.title = this.config.txt.fullscreen;

            btn.onclick = (e) => {
              e.stopPropagation();
              e.preventDefault(); // Prevent accidental form submit or jump
              this.toggleFullscreen();
            };
            return btn;
          }
        });
        new fsCtrl({ position: 'topleft' }).addTo(this.map);

        // --- Tile Layers ---
        const osm = Leaflet.tileLayer(this.config.tiles.osm.url, { maxZoom: 19, attribution: this.config.tiles.osm.attr });
        const topo = Leaflet.tileLayer(this.config.tiles.topo.url, { maxZoom: 17, attribution: this.config.tiles.topo.attr });
        const satellite = Leaflet.tileLayer(this.config.tiles.sat.url, { attribution: this.config.tiles.sat.attr });
        const seamarksEnabled = this.config.showSeamarks === true || this.config.showSeamarks === 'true';

        // Helpers for tiles recoloured in the browser (marine base map, land mask of the depth
        // shading). Esri Light Gray Canvas tiles send CORS headers, so their pixels can be read:
        // water there is rgb(208,207,212), land neutral grey (r = g = b). The blue excess gives
        // each pixel's water share (0..1), which keeps the anti-aliased coastline soft.
        const ESRI_GRAY = 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}';
        // Requests are shared: tiles that need the same image (the depth tile enlarged beyond
        // zoom 12, the Esri tile used by both the base map and the land mask) wait for one load.
        // `owner` (the tile canvas) registers as a user, so a tile that leaves the view before
        // its images have loaded drops out, and a request nobody needs any more is cancelled
        // (see cancelOnUnload). Otherwise stale tiles from panning or zooming keep the
        // browser's few connections per server busy.
        const pendingImgs = new Map();
        const loadImg = (url, owner) => {
          let entry = pendingImgs.get(url);
          if (!entry) {
            const img = new Image();
            entry = { url, img, users: 0 };
            entry.promise = new Promise((resolve) => {
              const finish = (ok) => { pendingImgs.delete(url); resolve(ok ? img : null); };
              let tries = 0;
              img.crossOrigin = 'anonymous';
              img.onload = () => finish(true);
              // The depth server turns requests away now and then, for some seconds after a
              // burst (the error carries no CORS header), so a failure is tried twice more
              // after a pause before the tile stays empty.
              img.onerror = () => {
                if (tries >= 2 || entry.users <= 0) { finish(false); return; }
                tries++;
                setTimeout(() => {
                  if (pendingImgs.get(url) === entry) img.src = url + (url.includes('?') ? '&' : '?') + '_retry=' + tries;
                }, tries === 1 ? 1500 : 5000);
              };
            });
            pendingImgs.set(url, entry);
            img.src = url;
          }
          entry.users++;
          if (owner) (owner._gpxImgs = owner._gpxImgs || []).push(entry);
          return entry.promise;
        };
        const cancelOnUnload = (layer) => layer.on('tileunload', (e) => {
          (e.tile._gpxImgs || []).forEach((entry) => {
            if (pendingImgs.get(entry.url) === entry && --entry.users <= 0) {
              pendingImgs.delete(entry.url);
              entry.img.onload = entry.img.onerror = null;
              entry.img.src = '';
            }
          });
          e.tile._gpxImgs = null;
        });
        const pixels = (img) => {
          const c = document.createElement('canvas');
          c.width = c.height = 256;
          const g = c.getContext('2d', { willReadFrequently: true });
          g.drawImage(img, 0, 0, 256, 256);
          return g.getImageData(0, 0, 256, 256).data;
        };
        const waterShare = (m, i) => (m[i + 3] === 0 || m[i] > 236) ? 0 : Math.min(1, Math.max(0, (m[i + 2] - m[i] - 0.5) / 3.5));
        const isWaterPx = (m, i) => waterShare(m, i) >= 0.5;

        // Marine mode: "Standard" becomes a calm chart in the style of sailing apps (Orca):
        // light grey land with pale green woods, white water, thin blue coastline,
        // quiet labels. Geometry comes from the Esri Light Gray Canvas tile; the green areas are
        // read from the OSM tile of the same place (not shown itself). Normal mode keeps OSM.
        let standard = osm;
        const marineTiles = this.config.tiles.marine;
        if (seamarksEnabled && marineTiles && marineTiles.url) {
          if (!this.map.getPane('gpxLabels')) this.map.createPane('gpxLabels').style.zIndex = 255;
          const osmUrl = this.config.tiles.osm.url;
          const osmTileUrl = (c) => Leaflet.Util.template(osmUrl, Object.assign({ s: 'abc'[Math.abs(c.x + c.y) % 3], r: '' }, c));
          // Palette taken from an Orca screenshot: land light grey rgb(230,229,227), woods pale
          // green rgb(214,226,206), water white, thin blue coastline. Esri land is rgb(239,239,239);
          // the offset keeps its roads and built-up areas as slightly darker grey lines.
          const LAND_TINT = [-9, -10, -12], LAND_GREEN = [214, 226, 206], COAST = [120, 168, 212];
          const ChartLayer = Leaflet.GridLayer.extend({
            createTile(coords, done) {
              const tile = document.createElement('canvas');
              tile.width = tile.height = 256;
              const base = Leaflet.Util.template(marineTiles.url, coords);
              Promise.all([loadImg(base, tile), loadImg(osmTileUrl(coords), tile)]).then(([bImg, oImg]) => {
                if (bImg) {
                  const g = tile.getContext('2d');
                  const out = g.createImageData(256, 256);
                  const b = pixels(bImg), v = oImg ? pixels(oImg) : null, o = out.data;
                  for (let i = 0; i < b.length; i += 4) {
                    const t = waterShare(b, i);
                    const x = (i >> 2) & 255, y = i >> 10;
                    const coast = t >= 0.5 && ((x < 255 && !isWaterPx(b, i + 4)) || (y < 255 && !isWaterPx(b, i + 1024)) ||
                      (x > 0 && !isWaterPx(b, i - 4)) || (y > 0 && !isWaterPx(b, i - 1024)));
                    // land: Esri grey shifted to the Orca grey; OSM woods (rgb 173,209,158) in pale green
                    let land = [b[i] + LAND_TINT[0], b[i + 1] + LAND_TINT[1], b[i + 2] + LAND_TINT[2]];
                    if (v && v[i] < 190 && v[i + 1] - v[i] > 25 && v[i + 1] - v[i + 2] > 25) land = LAND_GREEN;
                    const water = coast ? COAST : [255, 255, 255];
                    const w = coast ? 1 : t;
                    o[i] = land[0] + (water[0] - land[0]) * w;
                    o[i + 1] = land[1] + (water[1] - land[1]) * w;
                    o[i + 2] = land[2] + (water[2] - land[2]) * w;
                    o[i + 3] = 255;
                  }
                  g.putImageData(out, 0, 0);
                }
                done(null, tile);
              });
              return tile;
            }
          });
          // Only the Esri Light Gray tiles can be recoloured; another marineUrl is shown as it is
          const layers = [marineTiles.url === ESRI_GRAY
            ? cancelOnUnload(new ChartLayer({ maxNativeZoom: 16, maxZoom: 19, updateWhenZooming: false, attribution: marineTiles.attr }))
            : Leaflet.tileLayer(marineTiles.url, { maxNativeZoom: 16, maxZoom: 19, attribution: marineTiles.attr })];
          if (marineTiles.labels) layers.push(Leaflet.tileLayer(marineTiles.labels, { maxNativeZoom: 16, maxZoom: 19, pane: 'gpxLabels' }));
          standard = Leaflet.layerGroup(layers);
        }

        const baseMaps = {};
        baseMaps[this.config.txt.standard] = standard;
        baseMaps[this.config.txt.topo] = topo;
        baseMaps[this.config.txt.satellite] = satellite;

        const overlayMaps = {};

        const harborsLabel = this.config.txt.harbors;
        if (seamarksEnabled) {
          // Own panes keep the order fixed: base map < depth shading < labels < seamarks < tracks
          if (!this.map.getPane('gpxDepth')) {
            this.map.createPane('gpxDepth').style.zIndex = 250;
            this.map.createPane('gpxSeamarks').style.zIndex = 260;
          }
          const sea = Leaflet.tileLayer(this.config.tiles.sea.url, { attribution: this.config.tiles.sea.attr, pane: 'gpxSeamarks' });

          // Sea depth profile (depth shading), two layers in one overlay:
          // 1. GEBCO 2021 via OpenSeaMap WMS: global, sea only, used where EMODnet has no data
          const gebco = Leaflet.tileLayer.wms('https://geoserver.openseamap.org/geoserver/wms', {
            layers: 'gebco2021:gebco_2021',
            format: 'image/png',
            transparent: true,
            opacity: 0.8,
            pane: 'gpxDepth',
            updateWhenZooming: false,
            attribution: '<a href="https://www.gebco.net/" target="_blank" rel="noopener">GEBCO</a>'
          });
          // 2. EMODnet Bathymetry DTM (WMS, GeoServer): European seas, much finer near the coast.
          //    Coloured in depth bands: below 25 m the GEBCO bands of the OpenSeaMap layer above,
          //    so both match at zoom 7; 0-25 m in the steps of the Orca app (2, 4, 6, 10 m).
          //    Areas without data stay transparent.
          //    Each entry colours the depths below its value (down to the entry before).
          //    The colours are stored darker so that the layer opacity 0.8 over the white
          //    water of the base map shows the Orca colours on screen: c = (orca - 51) / 0.8.
          const depthBands = [ // [upper bound in m (negative = below sea level), colour]
            [-5500, '#0D247F'], [-5000, '#122E8F'], [-4500, '#16399D'], [-4000, '#1C43AA'],
            [-3500, '#214FB7'], [-3000, '#285CC1'], [-2500, '#3067CB'], [-2000, '#3A76D3'],
            [-1750, '#4283DA'], [-1500, '#4E92E0'], [-1250, '#57A3E7'], [-1000, '#63B6EC'],
            [-750, '#72C6F1'], [-500, '#82D2F5'], [-250, '#92DFF8'], [-100, '#A6F1FC'],
            [-50, '#C1F7FD'], [-25, '#DBFFFF'],
            // Orca (sampled from a screenshot of Langør, Samsø): >10 m white,
            // 6-10 m rgb(238,245,248), 4-6 m rgb(205,226,236), 2-4 m rgb(172,207,224),
            // 0-2 m rgb(140,188,212)
            [-10, '#FFFFFF'], [-6, '#EAF2F6'], [-4, '#C0DBE7'], [-2, '#97C3D8'], [0, '#6FABC9'],
            // Drying flats (above chart datum, e.g. the Wadden Sea) in Orca's olive green
            // rgb(198,206,174). Land is cut away by the water mask below, so polders stay grey.
            [8, '#B8C29A']
          ];
          // The server does not deliver the colours themselves but the depth, packed into red
          // and green of a continuous ramp (red: -6000..-30 m, green: -30..+8.5 m in ~15 cm steps).
          // The browser turns the depth into the band colour (see below). Values blended between
          // pixels therefore stay depths, which is what makes the smooth band edges possible.
          const DEPTH_CODE = [[-6000, 0, 0], [-1000, 60, 0], [-250, 120, 0], [-100, 170, 0], [-30, 255, 0], [8.5, 255, 255]];
          const rgbHex = (r, g) => '#' + [r, g, 0].map((v) => v.toString(16).padStart(2, '0')).join('');
          const depthSld = '<?xml version="1.0" encoding="UTF-8"?>' +
            '<StyledLayerDescriptor version="1.0.0" xmlns="http://www.opengis.net/sld" xmlns:ogc="http://www.opengis.net/ogc">' +
            '<NamedLayer><Name>emodnet:mean</Name><UserStyle><FeatureTypeStyle><Rule><RasterSymbolizer>' +
            '<ColorMap type="ramp">' +
            DEPTH_CODE.map(([q, r, g]) => `<ColorMapEntry color="${rgbHex(r, g)}" quantity="${q}" opacity="1"/>`).join('') +
            '<ColorMapEntry color="#FFFF00" quantity="8.6" opacity="0"/></ColorMap>' +
            '</RasterSymbolizer></Rule></FeatureTypeStyle></UserStyle></NamedLayer></StyledLayerDescriptor>';
          const decodeDepth = (r, g) => {
            if (g > 0) return -30 + g / 255 * 38.5;
            for (let j = 1; j < DEPTH_CODE.length; j++) {
              const [q0, r0] = DEPTH_CODE[j - 1], [q1, r1] = DEPTH_CODE[j];
              if (r <= r1) return q0 + (q1 - q0) * (r - r0) / (r1 - r0);
            }
            return -30;
          };
          // Depth of each code (r, g), computed once
          const depthOfCode = new Float32Array(256 * 256);
          for (let r = 0; r < 256; r++) {
            for (let g = 0; g < 256; g++) depthOfCode[(r << 8) | g] = decodeDepth(r, g);
          }
          const bandOfDepth = (dep) => { // index into depthBands, -1 = transparent
            for (let j = 0; j < depthBands.length; j++) if (dep < depthBands[j][0]) return j;
            return -1;
          };
          // Depth grid of a server tile (NaN = no data), lightly smoothed (3x3) so the flat
          // blocks of the ~115 m cells blend into each other. Cached on the image, which is
          // shared by all tiles cut from it.
          // Server tiles carry a margin of DM pixels on every side, so smoothing and
          // interpolation see the neighbouring data and tile borders leave no seams.
          const DM = 8, DW = 256 + 2 * DM;
          const depthGrid = (img) => {
            if (img._gpxDepth) return img._gpxDepth;
            const c = document.createElement('canvas');
            c.width = c.height = DW;
            const cg = c.getContext('2d', { willReadFrequently: true });
            cg.drawImage(img, 0, 0, DW, DW);
            const px = cg.getImageData(0, 0, DW, DW).data;
            const raw = new Float32Array(DW * DW), out = new Float32Array(DW * DW);
            for (let p = 0, i = 0; p < raw.length; p++, i += 4) {
              raw[p] = px[i + 3] >= 128 ? depthOfCode[(px[i] << 8) | px[i + 1]] : NaN;
            }
            for (let y = 0; y < DW; y++) {
              for (let x = 0; x < DW; x++) {
                const p = y * DW + x;
                if (Number.isNaN(raw[p])) { out[p] = NaN; continue; }
                let sum = 0, n = 0;
                for (let dy = -1; dy <= 1; dy++) {
                  const yy = y + dy;
                  if (yy < 0 || yy >= DW) continue;
                  for (let dx = -1; dx <= 1; dx++) {
                    const xx = x + dx;
                    if (xx < 0 || xx >= DW) continue;
                    const v = raw[yy * DW + xx];
                    if (!Number.isNaN(v)) { sum += v; n++; }
                  }
                }
                out[p] = sum / n;
              }
            }
            img._gpxDepth = out;
            return out;
          };
          // Bilinear sample of the depth grid at (u, v) in tile pixels (0..256); NaN where no data
          const sampleDepth = (grid, u, v) => {
            u = Math.min(DW - 1, Math.max(0, u + DM)); v = Math.min(DW - 1, Math.max(0, v + DM));
            const x0 = Math.floor(u), y0 = Math.floor(v), x1 = Math.min(DW - 1, x0 + 1), y1 = Math.min(DW - 1, y0 + 1);
            const fx = u - x0, fy = v - y0;
            const a = grid[y0 * DW + x0], b = grid[y0 * DW + x1], c = grid[y1 * DW + x0], d = grid[y1 * DW + x1];
            if (Number.isNaN(a) || Number.isNaN(b) || Number.isNaN(c) || Number.isNaN(d)) {
              return grid[(fy < 0.5 ? y0 : y1) * DW + (fx < 0.5 ? x0 : x1)]; // edge of the data: nearest
            }
            return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
          };
          // Orca's thin contour line is drawn on the shallow side of each edge between the
          // 0-25 m bands (14 darker on screen = 18 darker stored).
          const hex = (c) => [1, 3, 5].map((i) => parseInt(c.substr(i, 2), 16));
          const bandRgb = depthBands.map(([, c]) => hex(c));
          const SHALLOW_FROM = depthBands.findIndex(([q]) => q === -10); // 10-25 m .. 0-2 m
          const SHALLOW_TO = SHALLOW_FROM + 4;
          // EMODnet also holds land heights near the coast, so polders, marshes and Köge below
          // sea level would be coloured as sea. Each tile is therefore masked with the water
          // share of the Esri Light Gray Canvas tile for the same place (see waterShare above).
          const R = 20037508.342789244; // half the Web Mercator extent in m
          const depthUrl = ({ x, y, z }) => {
            const size = 2 * R / Math.pow(2, z), mg = size * DM / 256;
            const bbox = [-R + x * size - mg, R - (y + 1) * size - mg, -R + (x + 1) * size + mg, R - y * size + mg].join(',');
            return 'https://ows.emodnet-bathymetry.eu/wms?service=WMS&request=GetMap&version=1.1.1' +
              '&layers=emodnet:mean&styles=&format=image/png&transparent=true&srs=EPSG:3857' +
              '&width=' + DW + '&height=' + DW + '&bbox=' + bbox +
              '&interpolations=bilinear&SLD_BODY=' + encodeURIComponent(depthSld);
          };
          // The server renders every tile on request (the own colour scale rules out its tile
          // cache): about 0.4-0.9 s per tile, roughly 10 tiles per second. It does not interpolate:
          // each ~115 m grid cell comes back as a flat block, which shows as stair steps along the
          // band edges when zoomed in. So depth tiles are fetched at most at zoom 10 (one pixel
          // ~ one grid cell); the browser decodes the depths, smooths the cell blocks and
          // interpolates bilinearly before cutting into bands: smooth edges, and one request
          // covers 4 tiles at zoom 11, 64 at zoom 13. The land mask stays at full zoom.
          const DEPTH_MAX_Z = 10;
          const MaskedDepthLayer = Leaflet.GridLayer.extend({
            createTile(coords, done) {
              const tile = document.createElement('canvas');
              tile.width = tile.height = 256;
              const k = Math.pow(2, Math.max(0, coords.z - DEPTH_MAX_Z));
              const dCoords = { x: Math.floor(coords.x / k), y: Math.floor(coords.y / k), z: coords.z - Math.log2(k) };
              const part = 256 / k, sx = (coords.x % k) * part, sy = (coords.y % k) * part;
              Promise.all([loadImg(depthUrl(dCoords), tile), loadImg(Leaflet.Util.template(ESRI_GRAY, coords), tile)]).then(([dImg, mImg]) => {
                if (dImg) {
                  const g = tile.getContext('2d');
                  const out = g.createImageData(256, 256);
                  const d = out.data, m = mImg ? pixels(mImg) : null;
                  const grid = depthGrid(dImg), step = part / 256;
                  const band = new Int16Array(256 * 256).fill(-1);
                  for (let p = 0; p < band.length; p++) {
                    const dep = sampleDepth(grid, sx + ((p & 255) + 0.5) * step - 0.5, sy + ((p >> 8) + 0.5) * step - 0.5);
                    if (!Number.isNaN(dep)) band[p] = bandOfDepth(dep);
                  }
                  for (let p = 0, i = 0; p < band.length; p++, i += 4) {
                    const b = band[p];
                    if (b < 0) { d[i + 3] = 0; continue; }
                    let [r, gg, bb] = bandRgb[b];
                    if (b > SHALLOW_FROM && b <= SHALLOW_TO) {
                      const x = p & 255, y = p >> 8;
                      const deeper = (q) => q >= SHALLOW_FROM && q < b;
                      if ((x < 255 && deeper(band[p + 1])) || (x > 0 && deeper(band[p - 1])) ||
                          (y < 255 && deeper(band[p + 256])) || (y > 0 && deeper(band[p - 256]))) {
                        r -= 18; gg -= 18; bb -= 18;
                      }
                    }
                    d[i] = r; d[i + 1] = gg; d[i + 2] = bb;
                    d[i + 3] = m ? Math.round(255 * waterShare(m, i)) : 255;
                  }
                  g.putImageData(out, 0, 0);
                }
                done(null, tile);
              });
              return tile;
            }
          });
          const emodnet = cancelOnUnload(new MaskedDepthLayer({
            minZoom: 7,          // coastal scale; ocean overviews stay with GEBCO only
            maxNativeZoom: 16,   // deepest Esri mask level; scaled beyond
            updateWhenZooming: false, // no tiles for the zoom levels passed through
            opacity: 0.8,        // same as GEBCO
            pane: 'gpxDepth',
            attribution: '<a href="https://emodnet.ec.europa.eu/en/bathymetry" target="_blank" rel="noopener">EMODnet Bathymetry</a> (CC BY 4.0), land mask © Esri'
          }));
          const meeresprofil = Leaflet.layerGroup([gebco, emodnet]);

          overlayMaps[this.config.txt.seamarks] = sea;
          overlayMaps[harborsLabel] = Leaflet.layerGroup(); // Placeholder for vector layer
          overlayMaps[this.config.txt.seaProfile] = meeresprofil;

          // Activate Seamarks and the depth shading by default (depth-shading="false" starts without it)
          sea.addTo(this.map);
          if (this.config.depthShading !== false) meeresprofil.addTo(this.map);
          this.harborLayer = overlayMaps[harborsLabel];
        }

        if (this.config.defaultLayer === 'satellite') satellite.addTo(this.map);
        else if (this.config.defaultLayer === 'topo') topo.addTo(this.map);
        else standard.addTo(this.map);

        Leaflet.control.layers(baseMaps, overlayMaps, { position: 'topright' }).addTo(this.map);

        // Bind Harbor Events
        if (seamarksEnabled && this.harborLayer) {
          this.map.on('overlayadd', e => {
            if (e.name === harborsLabel) {
              this.loadHarbors();
              this.map.on('moveend', this._harborHandler);
            }
          });
          this.map.on('overlayremove', e => {
            if (e.name === harborsLabel) {
              this.map.off('moveend', this._harborHandler);
              this.harborLayer.clearLayers();
            }
          });
        }

        this.map.setView([this.config.view.lat, this.config.view.lon], this.config.view.zoom);
        this.setupResizeHandling();

        resolve();
      });
    }

    async loadHarbors() {
      const L = getLeaflet();
      if (!L) return;
      if (!this.harborLayer || !this.map.hasLayer(this.harborLayer)) return;

      if (this.map.getZoom() < 10) {
        this.harborLayer.clearLayers();
        return;
      }

      const bounds = this.map.getBounds();
      const bbox = `${bounds.getSouth()},${bounds.getWest()},${bounds.getNorth()},${bounds.getEast()}`;

      const query = `
        [out:json][timeout:25];
        (
          node["harbour"](${bbox});
          node["leisure"="marina"](${bbox});
        );
        out body;
        >;
        out skel qt;
      `;

      try {
        const response = await fetch('https://overpass-api.de/api/interpreter', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: "data=" + encodeURIComponent(query)
        });
        const data = await response.json();

        this.harborLayer.clearLayers();

        data.elements.forEach(el => {
          if (el.type === 'node' && el.lat && el.lon) {
            let name = el.tags && el.tags.name ? el.tags.name : this.config.txt.harbor;
            let icon = '⚓';
            if (el.tags && el.tags.leisure === 'marina') icon = '⛵';

            const marker = Leaflet.marker([el.lat, el.lon], {
              icon: Leaflet.divIcon({
                className: 'gpx-harbor-icon',
                html: `<div style="font-size: 1.2rem; text-shadow: 0 0 2px white;">${icon}</div>`,
                iconSize: [20, 20],
                iconAnchor: [10, 10]
              })
            });

            let content = `<b>${escapeHtml(name)}</b>`;
            if (el.tags) {
              const website = el.tags.website ? safeHttpUrl(el.tags.website) : null;
              if (website) content += `<br><a href="${escapeHtml(website)}" target="_blank" rel="noopener noreferrer">${escapeHtml(this.config.txt.website)}</a>`;
              if (el.tags.phone) content += `<br>${escapeHtml(this.config.txt.phone)}: ${escapeHtml(el.tags.phone)}`;
            }
            marker.bindPopup(content);
            this.harborLayer.addLayer(marker);
          }
        });
      } catch (e) {
        console.error("Overpass API Error:", e);
      }
    }

    _getDistance(lat1, lon1, lat2, lon2) {
      const R = 6371e3; const φ1 = lat1 * Math.PI / 180; const φ2 = lat2 * Math.PI / 180;
      const Δφ = (lat2 - lat1) * Math.PI / 180; const Δλ = (lon2 - lon1) * Math.PI / 180;
      const a = Math.sin(Δφ / 2) ** 2 + Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ / 2) ** 2;
      return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    }

    async loadGPXFiles() {
      for (let i = 0; i < this.gpxFiles.length; i++) {
        try { await this.loadSingleGPX(this.gpxFiles[i], i); }
        catch (e) { console.warn('Load failed: ' + this.gpxFiles[i], e); }
      }

      const loader = document.querySelector(`#${this.mapId} .gpx-loading`);
      if (loader) loader.style.display = 'none';

      this.createRouteSelector();
      this.bindControlEvents();
      this.updateUnitButton(); // Ensure button reflects default state (KM)
      this.fitToRoutes();
      if (this.config.showStats) this.calculateAndShowTotalStats();

      this.updateElevationButton();
      if (this.isElevationVisible) this._drawElevationProfile();
    }

    bindControlEvents() {
      const container = document.getElementById(`${this.mapId}-route-selector`);
      if (!container) return;

      const toggle = document.getElementById(`${this.mapId}-unit-toggle`);
      if (toggle) {
        toggle.addEventListener('click', () => {
          this.useNauticalMiles = !this.useNauticalMiles;
          this.updateDistanceUnit(this.useNauticalMiles);
          this.updateUnitButton();
        });
      }

      const buttons = container.querySelectorAll('.gpx-route-controls button[data-action]');
      buttons.forEach(btn => {
        btn.addEventListener('click', (e) => {
          const action = e.currentTarget.getAttribute('data-action');
          if (action === 'toggle-elevation') this.toggleElevation();
          else if (action === 'show-all') this.showAllRoutes();
          else if (action === 'hide-all') this.hideAllRoutes();
          else if (action === 'fit-bounds') this.fitToVisibleRoutes();
        });
      });
    }

    /**
     * Close small gaps: tools like gpx.studio often split one trip into several
     * <trk>/<trkseg> pieces, which Leaflet draws with visible gaps. Consecutive
     * pieces of one file are joined when the gap is at most `joinGap` metres
     * (default 500, 0 = off) and, if both ends carry timestamps, at most
     * 10 minutes apart. Larger gaps stay as separate lines.
     */
    joinSmallGaps(tracks) {
      const maxGap = Number(this.config.joinGap);
      if (!(maxGap > 0) || !tracks.length) return tracks;
      const MAX_TIME_GAP = 10 * 60 * 1000;
      const segs = tracks.flatMap(t => t.segments);
      const joined = [segs[0].slice()];
      let didJoin = false;
      for (let i = 1; i < segs.length; i++) {
        const cur = joined[joined.length - 1], next = segs[i];
        const a = cur[cur.length - 1], b = next[0];
        const gap = this._getDistance(a.lat, a.lon, b.lat, b.lon);
        const dt = (a.time && b.time) ? b.time - a.time : null;
        if (gap <= maxGap && (dt === null || (dt >= 0 && dt <= MAX_TIME_GAP))) { cur.push(...next); didJoin = true; }
        else joined.push(next.slice());
      }
      if (!didJoin) return tracks;
      return [{ name: tracks[0].name, segments: joined }];
    }

    async loadSingleGPX(file, index) {
      const L = getLeaflet();
      if (!L) return;
      const response = await fetch(file);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);

      const gpxText = await response.text();
      const parser = new DOMParser();
      const xmlDoc = parser.parseFromString(gpxText, 'text/xml');

      const parsePoints = (pts) => Array.from(pts).map(point => {
        const ele = parseFloat(point.querySelector('ele')?.textContent || '0');
        const timeNode = point.querySelector('time');
        return { lat: parseFloat(point.getAttribute('lat')), lon: parseFloat(point.getAttribute('lon')), ele: ele, time: timeNode ? new Date(timeNode.textContent).getTime() : null };
      }).filter(p => !isNaN(p.lat));

      let tracks = Array.from(xmlDoc.querySelectorAll('trk')).map(trk => {
        const name = trk.querySelector('name')?.textContent || `Track ${index + 1}`;
        const segments = Array.from(trk.querySelectorAll('trkseg')).map(seg => parsePoints(seg.querySelectorAll('trkpt'))).filter(s => s.length > 0);
        return { name, segments };
      }).filter(t => t.segments.length > 0);
      tracks = this.joinSmallGaps(tracks);

      const routes = Array.from(xmlDoc.querySelectorAll('rte')).map(rte => {
        const name = rte.querySelector('name')?.textContent || `Route ${index + 1}`;
        return { name, points: parsePoints(rte.querySelectorAll('rtept')) };
      }).filter(r => r.points.length > 0);

      if (!tracks.length && !routes.length) return;

      const geojson = { type: 'FeatureCollection', features: [] };
      const addFeatures = (list, isRoute) => list.forEach(item => {
        const coords = isRoute ? item.points : item.segments.flat();
        const coordinates = isRoute ? coords.map(p => [p.lon, p.lat, p.ele, p.time]) : item.segments.map(s => s.map(p => [p.lon, p.lat, p.ele, p.time]));
        const type = isRoute ? 'LineString' : 'MultiLineString';
        geojson.features.push({ type: 'Feature', properties: { name: item.name }, geometry: { type, coordinates } });
      });
      addFeatures(tracks, false); addFeatures(routes, true);

      const stats = this.calculateRouteStats(geojson);
      this.routeStats.set(index, stats);

      const nextColor = this.colors[this.colorIndex % this.colors.length];
      this.colorIndex++;

      this.routeData.set(index, { geojson, color: nextColor, originalFile: file, name: this.getFileName(file) });

      const layer = Leaflet.geoJSON(geojson, {
        style: {
          color: nextColor,
          weight: this.config.style.weight,
          opacity: this.config.style.opacity,
          lineCap: 'round', lineJoin: 'round'
        }, smoothFactor: 1.0
      }).addTo(this.map);
      this.routeLayers.set(index, layer);

      if (this.config.showMarkers) this.addStartEndMarkers(index, geojson);

      const routeName = tracks[0]?.name || routes[0]?.name || this.getFileName(file);
      this.routeData.get(index).popupName = routeName;
      layer.bindPopup(this._popupHtml(routeName, stats));
    }

    addStartEndMarkers(index, geojson) {
      const markers = Leaflet.layerGroup();
      geojson.features.forEach(f => {
        const coords = f.geometry.coordinates;
        const flat = (f.geometry.type === 'MultiLineString') ? coords.flat() : coords;
        if (flat.length > 0) {
          const start = flat[0]; const end = flat[flat.length - 1];
          Leaflet.marker([start[1], start[0]], { icon: Leaflet.divIcon({ className: 'gpx-marker-start', html: '', iconSize: [12, 12] }), interactive: false }).addTo(markers);
          Leaflet.marker([end[1], end[0]], { icon: Leaflet.divIcon({ className: 'gpx-marker-end', html: '', iconSize: [12, 12] }), interactive: false }).addTo(markers);
        }
      });
      markers.addTo(this.map);
      this.markerLayers.set(index, markers);
    }

    calculateRouteStats(geojson) {
      let d = 0, eg = 0, el = 0, hp = -Infinity, startTime = null, endTime = null;
      const ELEVATION_THRESHOLD = 5;
      geojson.features.forEach(f => {
        const coords = (f.geometry.type === 'MultiLineString') ? f.geometry.coordinates.flat() : f.geometry.coordinates;
        if (!coords.length) return;
        const t1 = coords[0][3]; const t2 = coords[coords.length - 1][3];
        if (t1 && (!startTime || t1 < startTime)) startTime = t1;
        if (t2 && (!endTime || t2 > endTime)) endTime = t2;
        let prevEle = coords[0][2] || 0;
        for (let i = 1; i < coords.length; i++) {
          const [lon1, lat1] = coords[i - 1]; const [lon2, lat2, ele2] = coords[i];
          d += this._getDistance(lat1, lon1, lat2, lon2);
          const currentEle = ele2 || 0; const diff = currentEle - prevEle;
          if (Math.abs(diff) >= ELEVATION_THRESHOLD) {
            if (diff > 0) eg += diff; else el += Math.abs(diff);
            prevEle = currentEle;
          }
          hp = Math.max(hp, currentEle);
        }
      });
      return Object.assign(
        { distance: d / 1000, elevationGain: Math.round(eg), elevationLoss: Math.round(el), highestPoint: Math.round(hp === -Infinity ? 0 : hp), duration: (startTime && endTime) ? (endTime - startTime) : 0 },
        this.calculateSpeedStats(geojson)
      );
    }

    /**
     * Average and maximum speed from GPX timestamps, in m/s. Tuned for sailing
     * boats and loggers that record every few seconds up to ~30 s:
     *  - steps without time, with time going backwards or with gaps > 30 min are skipped
     *  - GPS jumps are dropped: steps faster than 3x the median step speed (and > 5 m/s)
     *  - average = distance / time while under way (>= 1 kn, as in GPS speedsailing
     *    rules), so time in harbour or at anchor does not count
     *  - maximum = fastest nautical mile (a standard sailing speed distance); tracks
     *    shorter than 1 M fall back to the fastest 5 minutes
     * Returns avgSpeed/maxSpeed = null when the track has no usable timestamps.
     */
    calculateSpeedStats(geojson) {
      const GAP_MS = 30 * 60 * 1000, MIN_MOVING = 1 / 1.943844, MAX_DIST = 1852, FALLBACK_MS = 5 * 60 * 1000;
      const runs = [];
      geojson.features.forEach(f => {
        const segs = (f.geometry.type === 'MultiLineString') ? f.geometry.coordinates : [f.geometry.coordinates];
        segs.forEach(seg => {
          let run = [];
          for (let i = 1; i < seg.length; i++) {
            const a = seg[i - 1], b = seg[i];
            const dt = (a[3] && b[3]) ? b[3] - a[3] : NaN;
            if (!(dt > 0) || dt > GAP_MS) { if (run.length) runs.push(run); run = []; continue; }
            run.push({ d: this._getDistance(a[1], a[0], b[1], b[0]), dt });
          }
          if (run.length) runs.push(run);
        });
      });
      const none = { avgSpeed: null, maxSpeed: null, maxBasis: null, movingDist: 0, movingTime: 0 };
      const all = runs.flat();
      if (!all.length) return none;

      const speeds = all.map(s => s.d / (s.dt / 1000)).sort((x, y) => x - y);
      const median = speeds[Math.floor(speeds.length / 2)];
      const spikeLimit = Math.max(3 * median, 5);

      // best average over a sliding window; `size` picks distance (m) or time (ms)
      const bestWindow = (pieces, key, limit) => {
        let best = null;
        pieces.forEach(p => {
          let j = 0, sumD = 0, sumT = 0;
          for (let i = 0; i < p.length; i++) {
            sumD += p[i].d; sumT += p[i].dt;
            const size = () => key === 'd' ? sumD : sumT;
            while (j < i && size() - p[j][key] >= limit) { sumD -= p[j].d; sumT -= p[j].dt; j++; }
            if (size() >= limit) { const v = sumD / (sumT / 1000); if (best === null || v > best) best = v; }
          }
        });
        return best;
      };

      let movingDist = 0, movingTime = 0;
      const clean = []; // pieces without GPS jumps, so no window spans a jump
      runs.forEach(run => {
        let piece = [];
        run.forEach(s => {
          const v = s.d / (s.dt / 1000);
          if (v > spikeLimit) { if (piece.length) clean.push(piece); piece = []; return; }
          piece.push(s);
          if (v >= MIN_MOVING) { movingDist += s.d; movingTime += s.dt; }
        });
        if (piece.length) clean.push(piece);
      });
      if (!(movingTime > 0)) return none;

      let maxSpeed = bestWindow(clean, 'd', MAX_DIST), maxBasis = '1 M';
      if (maxSpeed === null) { maxSpeed = bestWindow(clean, 'dt', FALLBACK_MS); maxBasis = '5 min'; }
      if (maxSpeed === null) maxBasis = null;
      const avgSpeed = movingDist / (movingTime / 1000);
      // a window that includes slow steps can come out below the under-way average
      // (very short tracks); the maximum is never shown below the average
      if (maxSpeed !== null && maxSpeed < avgSpeed) maxSpeed = avgSpeed;
      return { avgSpeed, maxSpeed, maxBasis, movingDist, movingTime };
    }

    _prepareElevationData() {
      let dataPoints = []; let totalDist = 0;
      const visibleIds = Array.from(this.routeData.keys()).sort((a, b) => a - b);
      visibleIds.forEach(id => {
        const layer = this.routeLayers.get(id);
        if (!this.map.hasLayer(layer)) return;
        const geojson = this.routeData.get(id).geojson;
        geojson.features.forEach(f => {
          const coords = (f.geometry.type === 'MultiLineString') ? f.geometry.coordinates.flat() : f.geometry.coordinates;
          for (let i = 0; i < coords.length; i++) {
            const [lon, lat, ele] = coords[i];
            if (i > 0) {
              const [prevLon, prevLat] = coords[i - 1];
              totalDist += this._getDistance(prevLat, prevLon, lat, lon);
            }
            dataPoints.push({ dist: totalDist / 1000, ele: ele || 0, lat: lat, lon: lon });
          }
        });
      });
      return dataPoints;
    }

    toggleElevation() {
      this.isElevationVisible = !this.isElevationVisible;
      this.updateElevationButton();
      if (this.isElevationVisible) this._drawElevationProfile();
      else { document.getElementById(`${this.mapId}-elevation`).style.display = 'none'; if (this.focusMarker) this.focusMarker.remove(); }
    }

    toggleFullscreen() {
      const el = document.getElementById(this.mapId);
      if (!el) { console.error("Map element not found", this.mapId); return; }
      const container = el.parentElement;
      if (!container) { console.error("Container not found"); return; }
      if (container.classList.contains('gpx-fullscreen-mode')) {
        container.classList.remove('gpx-fullscreen-mode');
        this.map.invalidateSize();
        if (this._escHandler) {
          document.removeEventListener('keydown', this._escHandler);
          this._escHandler = null;
        }
      } else {
        container.classList.add('gpx-fullscreen-mode');
        this.map.invalidateSize();
        this._escHandler = (e) => {
          if (e.key === 'Escape') this.toggleFullscreen();
        };
        document.addEventListener('keydown', this._escHandler);
      }
    }

    updateElevationButton() {
      const btn = document.getElementById(`${this.mapId}-btn-ele`);
      if (btn) {
        btn.style.backgroundColor = this.isElevationVisible ? '#5a6268' : '#6c757d';
        btn.style.boxShadow = this.isElevationVisible ? 'inset 0 2px 4px rgba(0,0,0,0.2)' : 'none';
      }
    }

    /**
     * Speed profile data (marine mode): one point per GPX point with speed over
     * ground smoothed over a centred 3-minute window, course over ground and time.
     * Points after a timestamp gap > 30 min start a new line piece (gap: true);
     * single GPS jumps (step in and out > 3x median speed) are dropped.
     */
    _prepareSpeedData() {
      const GAP_MS = 30 * 60 * 1000, HALF_WIN = 90 * 1000, MIN_SPAN = 60 * 1000;
      const out = []; let totalDist = 0;
      const ids = Array.from(this.routeData.keys()).sort((a, b) => a - b);
      ids.forEach(id => {
        if (!this.map.hasLayer(this.routeLayers.get(id))) return;
        this.routeData.get(id).geojson.features.forEach(f => {
          const segs = (f.geometry.type === 'MultiLineString') ? f.geometry.coordinates : [f.geometry.coordinates];
          segs.forEach(seg => {
            let pts = seg.filter(c => c[3]);
            if (pts.length < 2) return;
            // drop isolated GPS jumps
            const v = (a, b) => (b[3] > a[3]) ? this._getDistance(a[1], a[0], b[1], b[0]) / ((b[3] - a[3]) / 1000) : 0;
            const steps = []; for (let i = 1; i < pts.length; i++) steps.push(v(pts[i - 1], pts[i]));
            const sorted = steps.slice().sort((a, b) => a - b);
            const lim = Math.max(3 * sorted[Math.floor(sorted.length / 2)], 5);
            pts = pts.filter((p, i) => !((i === 0 || steps[i - 1] > lim) && (i === pts.length - 1 || steps[i] > lim)));
            // cumulative distance and runs split at time gaps; steps that are still
            // implausibly fast (multi-point jumps) add to the x axis but not to speed
            const P = []; let run = out.length ? 1 : 0;
            for (let i = 0; i < pts.length; i++) {
              const [lon, lat, , t] = pts[i];
              let cum = 0;
              if (i > 0) {
                const prev = P[i - 1];
                const d = this._getDistance(prev.lat, prev.lon, lat, lon);
                totalDist += d;
                if (!(t > prev.t) || t - prev.t > GAP_MS) run++;
                const fast = t > prev.t && d / ((t - prev.t) / 1000) > lim;
                cum = prev.cum + (fast ? 0 : d);
              }
              P.push({ lat, lon, t, cum, run, dist: totalDist / 1000 });
            }
            let j1 = 0, j2 = 0;
            for (let i = 0; i < P.length; i++) {
              const p = P[i];
              while (P[j1].run !== p.run || p.t - P[j1].t > HALF_WIN) j1++;
              if (j2 < i) j2 = i;
              while (j2 + 1 < P.length && P[j2 + 1].run === p.run && P[j2 + 1].t - p.t <= HALF_WIN) j2++;
              // sparse logging: always include at least one neighbour on each side
              let a1 = j1, a2 = j2;
              if (a1 === i && i > 0 && P[i - 1].run === p.run) a1 = i - 1;
              if (a2 === i && i + 1 < P.length && P[i + 1].run === p.run) a2 = i + 1;
              const span = P[a2].t - P[a1].t;
              const gapBefore = i > 0 && P[i - 1].run !== p.run;
              let speed = null, course = null;
              if (span >= MIN_SPAN) {
                speed = (P[a2].cum - P[a1].cum) / (span / 1000);
                const toRad = Math.PI / 180, a = P[a1], b = P[a2];
                const y = Math.sin((b.lon - a.lon) * toRad) * Math.cos(b.lat * toRad);
                const x = Math.cos(a.lat * toRad) * Math.sin(b.lat * toRad) - Math.sin(a.lat * toRad) * Math.cos(b.lat * toRad) * Math.cos((b.lon - a.lon) * toRad);
                course = (Math.atan2(y, x) / toRad + 360) % 360;
              }
              out.push({ dist: p.dist, lat: p.lat, lon: p.lon, t: p.t, speed, course, gap: gapBefore || (out.length > 0 && i === 0) });
            }
          });
        });
      });
      return out.some(d => d.speed !== null) ? out : [];
    }

    _drawSpeedProfile(container, tooltip) {
      const containerId = container.id;
      const data = this._prepareSpeedData();
      if (data.length === 0) return false;
      container.style.display = 'block';
      if (container.clientWidth <= 40 || container.clientHeight <= 30) {
        // No layout size yet (fullscreen or hidden container): retry after the layout pass
        this._eleRetries = (this._eleRetries || 0) + 1;
        if (this._eleRetries <= 20) setTimeout(() => this._drawElevationProfile(), 100);
        return true;
      }
      this._eleRetries = 0;
      d3.select("#" + containerId).selectAll("svg").remove();

      const conv = this.useNauticalMiles ? 1.943844 : 3.6, unit = this.speedUnit();
      const dx = d => this.useNauticalMiles ? d.dist * 0.539957 : d.dist;
      const sp = d => d.speed * conv;
      const margin = { top: 10, right: 5, bottom: 20, left: 35 };
      const width = container.clientWidth - margin.left - margin.right;
      const height = container.clientHeight - margin.top - margin.bottom;
      const color = this.config.speedColor || '#17a2b8';
      const svg = d3.select("#" + containerId).append("svg").attr("width", width + margin.left + margin.right).attr("height", height + margin.top + margin.bottom).append("g").attr("transform", `translate(${margin.left},${margin.top})`);

      // reference lines: average under way (visible routes) and optional hull speed
      let mDist = 0, mTime = 0;
      this.routeLayers.forEach((l, id) => { if (this.map.hasLayer(l)) { const s = this.routeStats.get(id); mDist += s.movingDist || 0; mTime += s.movingTime || 0; } });
      const avg = mTime > 0 ? mDist / (mTime / 1000) * conv : null;
      const hullKn = Number(this.config.hullSpeed) || 0;
      const hull = hullKn > 0 ? hullKn / 1.943844 * conv : null;

      const defined = data.filter(d => d.speed !== null);
      const yMax = Math.max(d3.max(defined, sp), hull || 0, avg || 0) * 1.1 || 1;
      const x = d3.scaleLinear().domain(d3.extent(data, dx)).range([0, width]);
      const y = d3.scaleLinear().domain([0, yMax]).range([height, 0]);

      // gaps (> 30 min without data) break the line and are shaded grey
      data.forEach((d, i) => { if (d.gap && i > 0) svg.append("rect").attr("x", x(dx(data[i - 1]))).attr("y", 0).attr("width", Math.max(1, x(dx(d)) - x(dx(data[i - 1])))).attr("height", height).style("fill", "#e9ecef"); });
      const isDef = (d, i) => d.speed !== null && !(d.gap);
      svg.append("path").datum(data).attr("fill", color).attr("fill-opacity", 0.2).attr("stroke", "none")
        .attr("d", d3.area().defined(isDef).x(d => x(dx(d))).y0(height).y1(d => y(sp(d))));
      svg.append("path").datum(data).attr("fill", "none").style("stroke", color, "important").attr("stroke-width", 2)
        .attr("d", d3.line().defined(isDef).x(d => x(dx(d))).y(d => y(sp(d))));

      const refLine = (val, col, label) => {
        if (val === null) return;
        svg.append("path").attr("d", `M0,${y(val)}H${width}`).style("stroke", col, "important").style("stroke-dasharray", "5,4").attr("stroke-width", 1.5).attr("fill", "none");
        svg.append("text").attr("x", width - 4).attr("y", y(val) - 3).attr("text-anchor", "end").text(`${label} ${val.toFixed(1)}`);
      };
      refLine(avg, '#28a745', 'Ø');
      refLine(hull, '#dc3545', this.config.txt.hullSpeed || 'Hull');

      svg.append("g").attr("transform", `translate(0,${height})`).call(d3.axisBottom(x).ticks(5).tickFormat(d => d.toFixed(1) + (this.useNauticalMiles ? " M" : " km")));
      svg.append("g").call(d3.axisLeft(y).ticks(5).tickFormat(d => d + " " + unit));

      const focusCircle = svg.append("circle").attr("class", "elevation-focus-circle").attr("r", 5).attr("fill", color).style("opacity", 0);
      const focusLine = svg.append("line").attr("class", "elevation-focus-line").style("opacity", 0).attr("y1", 0).attr("y2", height);
      if (!this.focusMarker) this.focusMarker = Leaflet.circleMarker([0, 0], { radius: 6, color: this.config.markerEndColor, fillColor: this.config.markerEndColor, fillOpacity: 1 });
      const fmtTime = t => new Date(t).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' });
      svg.append("rect").attr("width", width).attr("height", height).style("fill", "none").style("pointer-events", "all")
        .on("mouseover", () => { focusCircle.style("opacity", 1); focusLine.style("opacity", 1); tooltip.style.display = "block"; this.focusMarker.addTo(this.map); })
        .on("mouseout", () => { focusCircle.style("opacity", 0); focusLine.style("opacity", 0); tooltip.style.display = "none"; this.focusMarker.remove(); })
        .on("mousemove", (event) => {
          const xVal = x.invert(d3.pointer(event)[0]);
          const search = this.useNauticalMiles ? xVal / 0.539957 : xVal;
          const idx = d3.bisector(d => d.dist).left(defined, search, 1);
          const a = defined[idx - 1], b = defined[idx];
          const d = (!b || (a && search - a.dist < b.dist - search)) ? a : b;
          if (!d) return;
          focusCircle.attr("cx", x(dx(d))).attr("cy", y(sp(d)));
          focusLine.attr("x1", x(dx(d))).attr("x2", x(dx(d)));
          let left = x(dx(d)) + 10;
          if (left + 120 > width) left = x(dx(d)) - 130;
          tooltip.innerHTML = `<strong style="color:#000!important;font-weight:bold;">${sp(d).toFixed(1)} ${unit}</strong> · ${Math.round(d.course)}°<br><span style="color:#000!important;">${fmtTime(d.t)} · ${dx(d).toFixed(1)} ${this.useNauticalMiles ? "M" : "km"}</span>`;
          tooltip.style.left = left + "px"; tooltip.style.top = Math.max(0, y(sp(d)) - 40) + "px";
          this.focusMarker.setLatLng([d.lat, d.lon]);
        });
      return true;
    }

    _drawElevationProfile() {
      const L = getLeaflet();
      if (!L) return;
      const containerId = `${this.mapId}-elevation`;
      const container = document.getElementById(containerId);
      const tooltip = document.getElementById(`${this.mapId}-ele-tooltip`);
      if (!this.isElevationVisible) { container.style.display = 'none'; return; }
      // marine mode: speed profile only, never elevation; no chart without timestamps
      if (this.config.profile === 'speed') {
        if (!this._drawSpeedProfile(container, tooltip)) { container.style.display = 'none'; if (this.focusMarker) this.focusMarker.remove(); }
        return;
      }
      const data = this._prepareElevationData();
      if (data.length === 0) { container.style.display = 'none'; if (this.focusMarker) this.focusMarker.remove(); return; }
      container.style.display = 'block';

      const margin = { top: 10, right: 5, bottom: 20, left: 35 };
      const width = container.clientWidth - margin.left - margin.right;
      const height = container.clientHeight - margin.top - margin.bottom;
      if (width <= 0 || height <= 0) {
        // No layout size yet (fullscreen or hidden container): drawing would
        // produce negative SVG dimensions. Retry after the layout pass.
        this._eleRetries = (this._eleRetries || 0) + 1;
        if (this._eleRetries <= 20) setTimeout(() => this._drawElevationProfile(), 100);
        return;
      }
      this._eleRetries = 0;

      d3.select("#" + containerId).selectAll("svg").remove();

      const color = this.config.ele.color;
      const svg = d3.select("#" + containerId).append("svg").attr("width", width + margin.left + margin.right).attr("height", height + margin.top + margin.bottom).append("g").attr("transform", `translate(${margin.left},${margin.top})`);
      const x = d3.scaleLinear().domain(d3.extent(data, d => this.useNauticalMiles ? d.dist * 0.539957 : d.dist)).range([0, width]);
      const yExtent = d3.extent(data, d => d.ele);
      const yPadding = (yExtent[1] - yExtent[0]) * 0.1;
      const y = d3.scaleLinear().domain([yExtent[0] - yPadding, yExtent[1] + yPadding]).range([height, 0]);

      svg.append("path").datum(data).attr("fill", color).attr("fill-opacity", 0.2).attr("stroke", color).attr("stroke-width", 2).attr("d", d3.area().x(d => x(this.useNauticalMiles ? d.dist * 0.539957 : d.dist)).y0(height).y1(d => y(d.ele)));
      svg.append("g").attr("transform", `translate(0,${height})`).call(d3.axisBottom(x).ticks(5).tickFormat(d => d.toFixed(1) + (this.useNauticalMiles ? " M" : " km")));
      svg.append("g").call(d3.axisLeft(y).ticks(5));

      const focusCircle = svg.append("circle").attr("class", "elevation-focus-circle").attr("r", 5).attr("fill", this.config.markerEndColor).style("opacity", 0);
      const focusLine = svg.append("line").attr("class", "elevation-focus-line").style("opacity", 0).attr("y1", 0).attr("y2", height);
      if (!this.focusMarker) this.focusMarker = Leaflet.circleMarker([0, 0], { radius: 6, color: this.config.markerEndColor, fillColor: this.config.markerEndColor, fillOpacity: 1 });

      svg.append("rect").attr("width", width).attr("height", height).style("fill", "none").style("pointer-events", "all")
        .on("mouseover", () => { focusCircle.style("opacity", 1); focusLine.style("opacity", 1); tooltip.style.display = "block"; this.focusMarker.addTo(this.map); })
        .on("mouseout", () => { focusCircle.style("opacity", 0); focusLine.style("opacity", 0); tooltip.style.display = "none"; this.focusMarker.remove(); })
        .on("mousemove", (event) => {
          const xVal = x.invert(d3.pointer(event)[0]);
          const distSearch = this.useNauticalMiles ? xVal / 0.539957 : xVal;

          const bisect = d3.bisector(d => d.dist).left;
          const idx = bisect(data, distSearch, 1);
          const d = data[idx] || data[idx - 1];
          if (!d) return;

          const dispDist = this.useNauticalMiles ? d.dist * 0.539957 : d.dist;

          focusCircle.attr("cx", x(dispDist)).attr("cy", y(d.ele));
          focusLine.attr("x1", x(dispDist)).attr("x2", x(dispDist));
          let toolLeft = x(dispDist) + 10;
          if (toolLeft + 80 > width) toolLeft = x(dispDist) - 90;
          tooltip.innerHTML = `<strong style="color:#000!important;font-weight:bold;">${dispDist.toFixed(1)} ${this.useNauticalMiles ? "M" : "km"}</strong><br><span style="color:#000!important;">${Math.round(d.ele)} m</span>`;
          tooltip.style.left = toolLeft + "px"; tooltip.style.top = (y(d.ele) - 30) + "px";
          this.focusMarker.setLatLng([d.lat, d.lon]);
        });
    }

    formatTime(ms) {
      if (!ms || ms <= 0) return "--:--";
      const min = Math.floor(ms / 60000);
      return `${Math.floor(min / 60).toString().padStart(2, '0')}:${(min % 60).toString().padStart(2, '0')}h`;
    }

    createRouteSelector() {
      if (this.config.showRouteSelector === false || this.config.showRouteSelector === 'false') return;
      const list = document.getElementById(this.mapId + '-routes');
      const sel = document.getElementById(this.mapId + '-route-selector');
      if (!list) return;
      if (this.routeData.size > 0 && sel) sel.style.display = 'block';
      list.innerHTML = '';
      const sortedIds = Array.from(this.routeData.keys()).sort((a, b) => a - b);

      sortedIds.forEach(id => {
        const d = this.routeData.get(id);
        const s = this.routeStats.get(id);
        const visible = this.map.hasLayer(this.routeLayers.get(id));
        const div = document.createElement('div');
        div.className = 'gpx-item-style gpx-route-item';
        div.style.borderLeft = `5px solid ${visible ? d.color : '#ccc'}`;
        div.onmouseenter = () => this.highlightRoute(id, true);
        div.onmouseleave = () => this.highlightRoute(id, false);
        const timeStr = s.duration ? `<span class="route-stat-pill gpx-text-muted" title="${escapeHtml(this.config.txt.duration)}">⏱ ${this.formatTime(s.duration)}</span>` : '';
        const showEleInfo = String(this.config.ele.info) !== 'false';
        let elePills = '';
        if (showEleInfo) {
          elePills = `
                <span class="route-stat-pill" style="color:#28a745 !important">↗ ${s.elevationGain}m</span>
                <span class="route-stat-pill" style="color:#dc3545 !important">↘ ${s.elevationLoss}m</span>
             `;
        }

        div.innerHTML = `
            <input type="checkbox" class="gpx-route-checkbox" ${visible ? 'checked' : ''} data-id="${id}">
            <div class="gpx-route-content">
                <div class="gpx-route-title" title="${escapeHtml(d.name)}">${escapeHtml(d.name)}</div>
                <div class="route-details">
                    <span class="route-stat-pill gpx-text-muted">📏 ${this.formatDistance(s.distance)}</span>
                    ${elePills}
                    ${timeStr}
                    ${this._speedPills(s)}
                </div>
            </div>
            ${this.config.download !== false ? `<button class="gpx-download-btn" data-id="${id}" title="${escapeHtml(this.config.txt.download)}">📥</button>` : ''}
          `;

        const checkbox = div.querySelector('.gpx-route-checkbox');
        checkbox.addEventListener('change', () => this.toggleRoute(id));

        const downloadBtn = div.querySelector('.gpx-download-btn');
        if (downloadBtn) downloadBtn.addEventListener('click', (e) => { e.stopPropagation(); this.downloadGPX(id); });

        list.appendChild(div);
      });
    }

    highlightRoute(id, active) {
      const layer = this.routeLayers.get(id);
      if (layer && this.map.hasLayer(layer)) {
        layer.setStyle({ weight: active ? (this.config.style.weight + 3) : this.config.style.weight, opacity: active ? 1.0 : this.config.style.opacity });
        if (active) layer.bringToFront();
      }
    }

    toggleRoute(id) {
      const l = this.routeLayers.get(id); const m = this.markerLayers.get(id);
      if (!l) return;
      if (this.map.hasLayer(l)) { this.map.removeLayer(l); if (m) this.map.removeLayer(m); }
      else { this.map.addLayer(l); if (m) this.map.addLayer(m); }
      this.updateAllComponents();
    }

    showAllRoutes() { this.batchUpdateRoutes(true); }
    hideAllRoutes() { this.batchUpdateRoutes(false); }
    batchUpdateRoutes(show) {
      this.routeLayers.forEach((l, id) => {
        const m = this.markerLayers.get(id);
        if (show && !this.map.hasLayer(l)) { this.map.addLayer(l); if (m) this.map.addLayer(m); }
        if (!show && this.map.hasLayer(l)) { this.map.removeLayer(l); if (m) this.map.removeLayer(m); }
      });
      this.updateAllComponents();
      if (show) this.fitToRoutes();
    }

    updateAllComponents() { this.createRouteSelector(); if (this.config.showStats) this.calculateAndShowTotalStats(); this._drawElevationProfile(); }

    fitToRoutes() {
      const L = getLeaflet(); if (!L) return;
      const layers = []; this.routeLayers.forEach(l => { if (this.map.hasLayer(l)) layers.push(l); });
      if (layers.length) this.map.flyToBounds(Leaflet.featureGroup(layers).getBounds(), { padding: [20, 20], duration: 1.5 });
    }

    calculateAndShowTotalStats() {
      const el = document.getElementById(this.statsId);
      if (!el) return;
      let d = 0, eg = 0, eloss = 0, c = 0, time = 0, mDist = 0, mTime = 0, vMax = null, vMaxBasis = '';
      this.routeLayers.forEach((l, id) => {
        if (this.map.hasLayer(l)) {
          c++; const s = this.routeStats.get(id); d += s.distance; eg += s.elevationGain; eloss += s.elevationLoss; time += s.duration;
          mDist += s.movingDist || 0; mTime += s.movingTime || 0;
          if (s.maxSpeed && (vMax === null || s.maxSpeed > vMax)) { vMax = s.maxSpeed; vMaxBasis = s.maxBasis; }
        }
      });
      el.querySelector('[data-stat="distance"]').textContent = this.formatDistance(d).replace(/ [a-z]+$/i, '');

      const distLabel = el.querySelector('[data-stat="distance"]').nextElementSibling;
      if (distLabel) distLabel.textContent = `${this.config.txt.distance} (${this.useNauticalMiles ? 'M' : 'km'})`;

      const showEleInfo = String(this.config.ele.info) !== 'false';
      const eleStatItem = el.querySelector('[data-stat="elevation"]').closest('.stat-item');

      if (showEleInfo) {
        if (eleStatItem) eleStatItem.style.display = 'flex';
        el.querySelector('[data-stat="elevation"]').innerHTML = `
              <div style="display:flex; flex-direction:column; justify-content:center; align-items:center; line-height:1.2;">
                 <span style="color:#28a745 !important">↗ ${eg}m</span>
                 <span style="color:#dc3545 !important">↘ ${eloss}m</span>
              </div>
            `;
      } else {
        if (eleStatItem) eleStatItem.style.display = 'none';
      }

      el.querySelector('[data-stat="time"]').textContent = this.formatTime(time);

      const speedEl = el.querySelector('[data-stat="speed"]');
      if (speedEl) {
        const item = speedEl.closest('.stat-item');
        if (mTime > 0) {
          const avg = mDist / (mTime / 1000);
          speedEl.innerHTML = `Ø ${this.formatSpeed(avg, false)}` + (vMax ? `<div style="font-size:0.8rem;font-weight:normal;">max ${this.formatSpeed(vMax, false)} (${vMaxBasis})</div>` : '');
          if (speedEl.nextElementSibling) speedEl.nextElementSibling.textContent = `${this.config.txt.speed} (${this.speedUnit()})`;
          if (item) item.style.display = '';
        } else if (item) item.style.display = 'none';
      }
      el.querySelector('[data-stat="routeCount"]').textContent = c;
      el.style.display = c > 0 ? 'block' : 'none';
    }

    getFileName(f) { return f.split('/').pop().replace('.gpx', '').replace(/[-_]/g, ' '); }

    downloadGPX(id) {
      const path = this.routeData.get(id)?.originalFile; if (!path) return;
      fetch(path).then(r => r.text()).then(t => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([t], { type: 'application/gpx+xml' }));
        a.download = path.split('/').pop();
        a.click();
      });
    }

    setupResizeHandling() {
      const el = document.getElementById(this.mapId);
      const redraw = () => { if (this.map) { this.map.invalidateSize(); } this._drawElevationProfile(); };
      window.addEventListener('resize', redraw);
      if (el && typeof ResizeObserver !== 'undefined') new ResizeObserver(redraw).observe(el);
      setTimeout(redraw, 500);
    }
    fitToVisibleRoutes() { this.fitToRoutes(); }
  }

  global.GPXMapHandler = GPXMapHandler;

})(window);
