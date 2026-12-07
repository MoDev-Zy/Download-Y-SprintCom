/* map3d.js - real 3D map for Y-SprintCom.
   A thin Leaflet-compatible layer on top of MapLibre GL JS, so the rest of the app (markers, routes, trails, weather,
   ride tools) keeps working unchanged while the map itself becomes a true 3D vector map with tilt, rotation and 3D buildings.
   Lines (route, rider trails) are drawn INSIDE the map (GeoJSON layers), so they always stay glued to the road while the map
   rotates and tilts during navigation. Leaflet zoom = MapLibre zoom + 1 (256px vs 512px tiles); this layer converts for you. */
(function () {
  'use strict';
  if (typeof maplibregl === 'undefined') return;           // library did not load: the app keeps the classic Leaflet map
  try {                                                    // no WebGL on this phone/browser: keep the classic Leaflet map
    const cv = document.createElement('canvas');
    if (!(cv.getContext('webgl2') || cv.getContext('webgl'))) return;
  } catch (e) { return; }

  const ZO = 1;
  const LIGHT = 'https://tiles.openfreemap.org/styles/liberty';                          // free, no key, has 3D buildings
  const NIGHT_LIFT = { gamma: 0.7, scale: 0.96, base: 10 };                              // night map brightness: lower gamma = brighter, base = lifts the blackest areas
  const DARK = 'https://tiles.openfreemap.org/styles/dark';                              // free, no key (CARTO now needs an API key, so it is no longer used)
  const RASTER = {
    osm: { t: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', a: '© OpenStreetMap contributors' },
    esri: { t: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}', a: '© Esri, HERE, Garmin, OpenStreetMap contributors' },
    sat: { t: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', a: '© Esri, Maxar, Earthstar Geographics' },
    satlbl: { t: 'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}', a: '' }
  };
  const EMPTY = { version: 8, sources: {}, layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#e9edf5' } }] };

  /* ---- night map look: navy land, teal parks, near-black water, light labels (Google-Maps-dark style) ----
     Colours were sampled from the reference screenshot. Set NIGHT.on = false to go back to the old brightened OpenFreeMap dark. */
  const NIGHT = {
    on: true,
    land: '#1a2537', landUse: '#1c283b', park: '#163f43', wood: '#153b40', water: '#07080c',
    aero: '#1e2b40', bldg: '#1d2a40', bldg3d: '#2b3a57', boundary: '#3a4a66', rail: '#2f3f58', casing: '#141c2b',
    roadA: '#3f5369', roadB: '#33445d', roadC: '#25334b', roadD: '#1f2b40',          // motorway/trunk, primary/secondary, minor streets, paths/service
    txt: '#eef1f6', txtSub: '#c3cddc', txtRoad: '#a9b5c7', txtPoi: '#9fb0c6', txtPark: '#c4cfdc', txtWater: '#5c708f'
  };
  /* NIGHT-THEME:START  (pure function: takes style layers, returns the paint/layout changes to apply) */
  function nightOps(layers, P) {
    const ops = [];
    const roadClass = s => /motorway|trunk|expressway/.test(s) ? 'A' : /primary|secondary|major/.test(s) ? 'B' : /path|pedestrian|footway|cycleway|track|steps|service|pier|ferry/.test(s) ? 'D' : /tertiary|minor|street|residential|link|road|highway/.test(s) ? 'C' : null;
    const parkFade = ['interpolate', ['linear'], ['zoom'], 6, 0.5, 11, 1];
    layers.forEach(l => {
      const id = String(l.id).toLowerCase(), sl = String(l['source-layer'] || '').toLowerCase(), t = l.type;
      let flt = ''; try { flt = JSON.stringify(l.filter || '').toLowerCase(); } catch (e) { }
      const hasP = k => !!(l.paint && l.paint[k] != null);
      const paint = {}, layout = {};
      if (t === 'background') paint['background-color'] = P.land;
      else if (t === 'fill') {
        let c, fade = false;
        if (sl === 'water' || /^water/.test(id)) { c = P.water; paint['fill-opacity'] = 1; }
        else if (sl === 'building' || /building/.test(id)) c = P.bldg;
        else if (sl === 'aeroway' || /aero|airport|runway|apron/.test(id)) c = P.aero;
        else if (/wood|forest/.test(id)) { c = P.wood; fade = true; }
        else if (sl === 'park' || /park|garden|pitch|grass|golf|playground|cemetery|recreation|nature|meadow|farm|green|wetland|scrub|heath/.test(id)) { c = P.park; fade = true; }
        else if (sl === 'landcover') { c = /ice|glacier|sand|rock|bare/.test(id) ? P.land : P.park; fade = c === P.park; }
        else if (sl === 'landuse' || /landuse/.test(id)) c = P.landUse;
        else c = P.land;
        paint['fill-color'] = c;
        if (hasP('fill-outline-color')) paint['fill-outline-color'] = c;
        if (fade) paint['fill-opacity'] = parkFade;
      } else if (t === 'fill-extrusion') paint['fill-extrusion-color'] = P.bldg3d;
      else if (t === 'hillshade') { paint['hillshade-shadow-color'] = '#0a0f18'; paint['hillshade-highlight-color'] = '#27344c'; paint['hillshade-accent-color'] = '#0a0f18'; }
      else if (t === 'line') {
        if (sl === 'waterway' || /^waterway/.test(id)) paint['line-color'] = P.water;
        else if (sl === 'boundary' || /^boundary/.test(id)) paint['line-color'] = P.boundary;
        else if (sl === 'aeroway' || /runway|taxiway/.test(id)) paint['line-color'] = P.aero;
        else if (sl === 'transportation' || /road|highway|bridge|tunnel|rail|motorway|trunk|primary|secondary|tertiary|street|path|ferry|transit/.test(id)) {
          if (/casing|outline|border/.test(id)) paint['line-color'] = P.casing;
          else if (/rail|transit|subway|tram/.test(id) && !/road|highway/.test(id)) paint['line-color'] = P.rail;
          else paint['line-color'] = P['road' + (roadClass(id) || roadClass(flt) || 'C')];
        }
      } else if (t === 'symbol' && l.layout && l.layout['text-field'] != null && !/shield/.test(id)) {   // road shields keep their own colours
        let col, halo = P.land;
        if (sl === 'water_name' || /^water|waterway.*(label|name)|ocean|sea_|lake/.test(id)) { col = P.txtWater; halo = P.water; }
        else if (sl === 'transportation_name' || /highway-name|road.*(label|name)|street.*(label|name)|shield|oneway/.test(id)) col = P.txtRoad;
        else if (sl === 'poi' || sl === 'aerodrome_label' || /poi|airport|aerodrome|station/.test(id)) col = P.txtPoi;
        else if (sl === 'park' || /park/.test(id)) col = P.txtPark;
        else if (/suburb|neighbo|quarter|hamlet|island|islet|place_label_other|label_other/.test(id)) { col = P.txtSub; layout['text-transform'] = 'uppercase'; layout['text-letter-spacing'] = 0.12; }
        else col = P.txt;
        paint['text-color'] = col; paint['text-halo-color'] = halo;
        if (!hasP('text-halo-width')) paint['text-halo-width'] = 1.2;
      }
      if (Object.keys(paint).length || Object.keys(layout).length) ops.push({ id: l.id, paint, layout });
    });
    return ops;
  }
  /* NIGHT-THEME:END */

  const ll = a => Array.isArray(a) ? { lat: a[0], lng: a[1] } : (a && a.lat != null ? { lat: a.lat, lng: a.lng != null ? a.lng : a.lon } : a);
  const note = t => { try { if (typeof window.toast === 'function') window.toast(t); } catch (e) { } };

  /* ---------------- map ---------------- */
  class Map3D {
    constructor(id, opts) {
      const el = typeof id === 'string' ? document.getElementById(id) : id;
      this.el = el; this._h = {}; this._mlOn = {}; this._lines = new Set();
      this._ready = false; this._pending = false; this._mode = 'map'; this._night = false;
      this._styleUrl = null; this._vecFailed = false; this._vecIds = []; this._popup = null; this.defPitch = 0;
      this.ml = new maplibregl.Map({
        container: el, style: EMPTY, center: [120.9842, 14.5995], zoom: 12, pitch: 0, maxPitch: 70, maxZoom: 20,
        attributionControl: false, fadeDuration: 0, antialias: false, pixelRatio: Math.min(window.devicePixelRatio || 1, 2), dragRotate: false, pitchWithRotate: false, touchPitch: false,
        renderWorldCopies: false, refreshExpiredTiles: false, maxTileCacheSize: 160, cancelPendingTileRequestsWhileZooming: true
      });
      this.ml.touchZoomRotate.disableRotation(); this.ml.keyboard.disableRotation();   // rotation is driven by the app's own compass / two-finger code
      this._sz = [0, 0]; this._darkOK = true; this._lastEnd = 0;
      this._wrapStyle(el);
      this.ml.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right');
      this.ml.doubleClickZoom.enable(); this._initHandlers();
      const sync = () => {                      // markers read these CSS variables so the bike icons keep pointing the right way
        this._sp('--b', (-this.ml.getBearing()).toFixed(1) + 'deg');
        this._sp('--p', this.ml.getPitch().toFixed(1) + 'deg');
      };
      this.ml.on('rotate', sync); this.ml.on('pitch', sync); this.ml.on('load', sync); sync();
      this.ml.on('style.load', () => this._styleLoaded());
      this.ml.on('error', e => {                // style could not be downloaded (offline / blocked): fall back to the classic raster map
        if (e && e.error && e.error.url && e.error.url === this._styleUrl && this._pending && !this._vecFailed) {
          if (e.error.url === DARK && this._darkOK) { this._darkOK = false; this._styleUrl = null; this.setBase(this._mode, this._night); return; }   // no dark style: day map + night filter
          this._fallback();   // only when the style file itself fails
        }
      });
    }
    /* ---- events ---- */
    on(names, fn) {
      String(names).split(/\s+/).filter(Boolean).forEach(n => {
        (this._h[n] = this._h[n] || []).push(fn);
        if (!this._mlOn[n]) {
          this._mlOn[n] = 1;
          this.ml.on(n, e => {
            if (e && e.lngLat && !e.latlng) e.latlng = { lat: e.lngLat.lat, lng: e.lngLat.lng };
            if (n === 'click' && Date.now() - (this._lpFired || 0) < 900) return;   // finger lift after a long-press must not close the pin card
            this._fire(n, e);
          });
        }
        if (n === 'contextmenu') this._longPress();
      });
      return this;
    }
    _fire(n, e) { (this._h[n] || []).slice().forEach(f => { try { f(e || {}); } catch (err) { console.error(err); } }); }
    _longPress() {                              // touch screens: long-press = right click (drop a pin)
      if (this._lp) return; this._lp = 1;
      const c = this.ml.getCanvasContainer(); let t = null, sx = 0, sy = 0;
      const cancel = () => { clearTimeout(t); t = null; };
      c.addEventListener('pointerdown', e => {
        if (e.pointerType === 'mouse') return;
        if (!e.isPrimary) { cancel(); return; }
        if (e.target.closest && e.target.closest('.maplibregl-marker')) return;
        sx = e.clientX; sy = e.clientY; cancel();
        t = setTimeout(() => {
          t = null; const r = c.getBoundingClientRect(), p = this.ml.unproject([sx - r.left, sy - r.top]);
          this._lpFired = Date.now(); this._fire('contextmenu', { latlng: { lat: p.lat, lng: p.lng } });
          try { navigator.vibrate && navigator.vibrate(25); } catch (er) { }
        }, 550);
      });
      c.addEventListener('pointermove', e => { if (t && Math.hypot(e.clientX - sx, e.clientY - sy) > 10) cancel(); });
      ['pointerup', 'pointercancel'].forEach(ev => c.addEventListener(ev, cancel));
    }
    /* ---- camera ---- */
    setView(c, z, o) {
      c = ll(c); const opt = { center: [c.lng, c.lat] }; if (z != null) opt.zoom = z - ZO;
      if (o && o.animate === false) this.ml.jumpTo(opt); else this.ml.easeTo(Object.assign(opt, { duration: 650 }));
      return this;
    }
    panTo(c, o) {
      c = ll(c); const opt = { center: [c.lng, c.lat] };
      if (o && o.animate === false) this.ml.jumpTo(opt);
      else this.ml.easeTo(Object.assign(opt, { duration: o && o.duration ? o.duration * 1000 : 800, easing: t => t, essential: true }));
      return this;
    }
    getZoom() { return this.ml.getZoom() + ZO; }
    setZoom(z, o) { if (o && o.animate === false) this.ml.jumpTo({ zoom: z - ZO }); else this.ml.easeTo({ zoom: z - ZO, duration: 500 }); return this; }
    getCenter() { const c = this.ml.getCenter(); return { lat: c.lat, lng: c.lng }; }
    getSize() { const c = this.ml.getContainer(); return { x: c.clientWidth, y: c.clientHeight }; }
    getContainer() { return this.ml.getContainer(); }
    getBounds() {
      const b = this.ml.getBounds();
      return { getNorth: () => b.getNorth(), getSouth: () => b.getSouth(), getEast: () => b.getEast(), getWest: () => b.getWest() };
    }
    containerPointToLatLng(p) { p = Array.isArray(p) ? p : [p.x, p.y]; const r = this.ml.unproject(p); return { lat: r.lat, lng: r.lng }; }
    latLngToContainerPoint(a) { a = ll(a); const p = this.ml.project([a.lng, a.lat]); return { x: p.x, y: p.y }; }
    fitBounds(b, o) {
      o = o || {}; const pts = (b && b.pts) ? b.pts : (b || []);
      if (!pts.length) return this;
      let s = 90, w = 180, n = -90, e = -180;
      pts.forEach(p => { p = ll(p); s = Math.min(s, p.lat); n = Math.max(n, p.lat); w = Math.min(w, p.lng); e = Math.max(e, p.lng); });
      const sz = this.getSize(), pad = o.padding == null ? 0 : (Array.isArray(o.padding) ? o.padding : [o.padding, o.padding]);
      const px = Math.max(0, Math.min(pad[0], sz.x / 2 - 20)), py = Math.max(0, Math.min(pad[1], sz.y / 2 - 20));
      const opt = { padding: { left: px, right: px, top: py, bottom: py }, duration: 700, pitch: 0, bearing: 0, essential: true };
      if (o.maxZoom != null) opt.maxZoom = o.maxZoom - ZO;
      try { this.ml.fitBounds([[w, s], [e, n]], opt); } catch (er) { }
      return this;
    }
    tilt(on) { this.defPitch = on ? 50 : 0; this.ml.easeTo({ pitch: this.defPitch, bearing: on ? this.ml.getBearing() : 0, duration: 700 }); }
    restorePitch() { if (Math.abs(this.ml.getPitch() - this.defPitch) > 1) this.ml.easeTo({ pitch: this.defPitch, duration: 700 }); }
    invalidateSize() {
      const c = this.ml.getContainer(), w = c.clientWidth, h = c.clientHeight;
      if (w !== this._sz[0] || h !== this._sz[1]) { this._sz = [w, h]; this.ml.resize(); }
      return this;
    }
    removeLayer(l) { if (l && l.remove) l.remove(); return this; }
    hasLayer(l) { return !!(l && l._on); }
    closePopup() { if (this._popup) { try { this._popup.remove(); } catch (e) { } this._popup = null; } return this; }
    /* ---- Leaflet-compatible helpers used by the app's follow / rotate / 3D / navigation code ---- */
    _wrapStyle(el) {
      /* The old code turned the map by writing --b / --cb on #mapc (CSS rotation). Here those writes steer the real GL camera instead. */
      const st = el.style, sp = st.setProperty.bind(st), rp = st.removeProperty.bind(st), self = this;
      this._sp = sp;
      st.setProperty = function (k, v, pr) {
        if (k === '--b' || k === '--cb') { self._wantBearing(k, parseFloat(v) || 0); return; }
        return sp(k, v, pr);
      };
      st.removeProperty = function (k) {
        if (k === '--cb') { self._wantBearing(k, 0); return ''; }
        return rp(k);
      };
    }
    _wantBearing(k, d) {
      const nm = document.getElementById('map'), cl = nm ? nm.classList : null;
      if (k === '--cb' && !(cl && cl.contains('ranim'))) { this.ml.setBearing(d); return; }   // per-frame compass: follow exactly
      this.ml.rotateTo(d, { duration: k === '--cb' ? 350 : 700, essential: true });             // GPS heading / compass reset: ease
    }
    _pxZoom(z) { return 256 * Math.pow(2, z == null ? this.getZoom() : z); }
    project(a, z) {
      a = ll(a); const S = this._pxZoom(z), sin = Math.max(-0.9999, Math.min(0.9999, Math.sin(a.lat * Math.PI / 180)));
      return { x: (a.lng + 180) / 360 * S, y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * S };
    }
    unproject(p, z) {
      p = Array.isArray(p) ? { x: p[0], y: p[1] } : p; const S = this._pxZoom(z);
      const n = Math.PI - 2 * Math.PI * p.y / S;
      return { lat: 180 / Math.PI * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n))), lng: p.x / S * 360 - 180 };
    }
    _rawPanBy(p) {                              // move the camera by a delta in unrotated map pixels (used 60x/s by the follow camera)
      p = Array.isArray(p) ? { x: p[0], y: p[1] } : p;
      const z = this.getZoom(), c = this.project(this.getCenter(), z), r = this.unproject({ x: c.x + p.x, y: c.y + p.y }, z);
      this.ml.jumpTo({ center: [r.lng, r.lat] });
    }
    panBy(p) { this._rawPanBy(p); return this; }
    stop() { try { this.ml.stop(); } catch (e) { } return this; }
    fire(n, e) { this._fire(n, e || {}); return this; }
    mouseEventToContainerPoint(e) {
      const t = (e.touches && e.touches[0]) || (e.changedTouches && e.changedTouches[0]) || e, r = this.ml.getContainer().getBoundingClientRect();
      return { x: t.clientX - r.left, y: t.clientY - r.top };
    }
    getRenderer() { return null; }
    get _animatingZoom() { return false; }
    get _zooming() { try { return this.ml.isZooming(); } catch (e) { return false; } }
    get _panAnim() { return { _inProgress: false }; }
    zoomIn() { this.ml.zoomIn(); return this; }
    zoomOut() { this.ml.zoomOut(); return this; }
    _initHandlers() {
      const ml = this.ml, self = this;
      this.options = {};
      Object.defineProperty(this.options, 'touchZoom', { configurable: true, enumerable: true, get() { return true; }, set(v) {
        ml.touchZoomRotate.enable(v === 'center' ? { around: 'center' } : undefined); ml.touchZoomRotate.disableRotation();
      } });
      const h = (o) => ({ enable() { try { o.enable(); } catch (e) { } if (o === ml.touchZoomRotate) ml.touchZoomRotate.disableRotation(); return self; }, disable() { try { o.disable(); } catch (e) { } return self; } });
      this.dragging = h(ml.dragPan); this.touchZoom = h(ml.touchZoomRotate); this.doubleClickZoom = h(ml.doubleClickZoom); this.scrollWheelZoom = h(ml.scrollZoom);
      /* 3D follow view / navigation = real camera tilt */
      const mapEl = document.getElementById('map');
      if (mapEl && window.MutationObserver) {
        let last = '';
        const apply = () => {
          const c = mapEl.classList, want = c.contains('f3d') ? 58 : (c.contains('nav') && !c.contains('free') ? 52 : this.defPitch), k = String(want);
          if (k === last) return; last = k;
          ml.easeTo({ pitch: want, duration: 600, essential: true });
        };
        new MutationObserver(apply).observe(mapEl, { attributes: true, attributeFilter: ['class'] });
      }
    }
    /* ---- base map: 3D vector (day / night), satellite or classic ---- */
    setBase(mode, night) {
      this._mode = mode; this._night = !!night;
      let url = mode === 'map' ? (night && this._darkOK ? DARK : LIGHT) : (this._styleUrl && this._styleUrl !== DARK && this._styleUrl !== 'fallback' ? this._styleUrl : LIGHT);
      if (this._vecFailed) url = 'fallback';
      if (url !== this._styleUrl) {
        this._styleUrl = url; this._ready = false; this._pending = true;
        clearTimeout(this._ft);
        if (url !== 'fallback') this._ft = setTimeout(() => { if (!this._ready) this._fallback(); }, 15000);
        this.ml.setStyle(url === 'fallback' ? EMPTY : url, { diff: false });
      } else if (this._ready) this._applyBase();
    }
    _fallback() {
      if (this._vecFailed) return; this._vecFailed = true; clearTimeout(this._ft);
      note('3D map unavailable, using the classic map'); this._styleUrl = 'fallback'; this._ready = false; this._pending = true;
      this.ml.setStyle(EMPTY, { diff: false });
    }
    _styleLoaded() {
      clearTimeout(this._ft); this._ready = true; this._pending = false; this._lifted = false; this._themed = false;
      const ml = this.ml, st = ml.getStyle(); this._vecIds = st.layers.map(l => l.id);
      const first = this._vecIds[0], addR = (k, before) => {
        const r = RASTER[k]; if (ml.getSource('r-' + k)) return;
        ml.addSource('r-' + k, { type: 'raster', tiles: [r.t], tileSize: 256, maxzoom: 19, attribution: r.a });
        ml.addLayer({ id: 'r-' + k, type: 'raster', source: 'r-' + k, layout: { visibility: 'none' } }, before);
      };
      addR('osm', first); addR('esri', first); addR('sat', first); addR('satlbl');
      const vs = Object.entries(st.sources).find(x => x[1].type === 'vector');            // 3D buildings
      if (vs && !st.layers.some(l => l.type === 'fill-extrusion')) {
        const sym = st.layers.find(l => l.type === 'symbol');
        try {
          ml.addLayer({
            id: 'b3d', type: 'fill-extrusion', source: vs[0], 'source-layer': 'building', minzoom: 14,
            paint: {
              'fill-extrusion-color': '#dde1ea', 'fill-extrusion-opacity': 0.9, 'fill-extrusion-vertical-gradient': true,
              'fill-extrusion-height': ['interpolate', ['linear'], ['zoom'], 14, 0, 15.2, ['coalesce', ['get', 'render_height'], 6]],
              'fill-extrusion-base': ['interpolate', ['linear'], ['zoom'], 14, 0, 15.2, ['coalesce', ['get', 'render_min_height'], 0]]
            }
          }, sym && sym.id);
        } catch (e) { }
      }
      this._lines.forEach(l => l._attach());
      this._applyBase();
      this._fire('stylereload', {});
    }
    /* night map: recolour the dark style with the navy / teal palette above; anything it does not recognise falls back to the old brightness lift */
    _nightTheme() {
      if (this._themed) return; this._themed = true;
      const ml = this.ml; let ops = [];
      try { ops = nightOps(ml.getStyle().layers.filter(l => this._vecIds.includes(l.id) && l.id !== 'b3d'), NIGHT); } catch (e) { ops = []; }
      ops.forEach(o => {
        for (const p in o.paint) { try { ml.setPaintProperty(o.id, p, o.paint[p]); } catch (e) { } }
        for (const p in o.layout) { try { ml.setLayoutProperty(o.id, p, o.layout[p]); } catch (e) { } }
      });
      this._liftDark(new Set(ops.map(o => o.id)));
    }
    /* night map was too dark to read: lift every colour of the dark style once per style load (gamma curve; white text stays white) */
    _liftDark(skip) {
      if (this._lifted) return; this._lifted = true;
      const ml = this.ml, G = NIGHT_LIFT.gamma, K = NIGHT_LIFT.scale, B = NIGHT_LIFT.base;
      const f = c => Math.max(0, Math.min(255, Math.round(255 * Math.pow(c / 255, G) * K + B)));
      const hsl = (h, s, l) => { s /= 100; l /= 100; const a = s * Math.min(l, 1 - l), k = n => (n + h / 30) % 12, q = n => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1))); return [q(0) * 255, q(8) * 255, q(4) * 255]; };
      const lift = str => {
        let m = str.trim(), r, g, b, a = 1, x;
        if ((x = /^#([0-9a-f]{3,8})$/i.exec(m))) { let h = x[1]; if (h.length === 3 || h.length === 4) h = h.split('').map(c => c + c).join(''); if (h.length !== 6 && h.length !== 8) return null; r = parseInt(h.slice(0, 2), 16); g = parseInt(h.slice(2, 4), 16); b = parseInt(h.slice(4, 6), 16); if (h.length === 8) a = parseInt(h.slice(6), 16) / 255; }
        else if ((x = /^rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i.exec(m))) { r = +x[1]; g = +x[2]; b = +x[3]; if (x[4] != null) a = x[4].endsWith('%') ? parseFloat(x[4]) / 100 : +x[4]; }
        else if ((x = /^hsla?\(\s*([\d.]+)(?:deg)?[ ,]+([\d.]+)%[ ,]+([\d.]+)%(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i.exec(m))) { [r, g, b] = hsl(+x[1], +x[2], +x[3]); if (x[4] != null) a = x[4].endsWith('%') ? parseFloat(x[4]) / 100 : +x[4]; }
        else return null;
        return 'rgba(' + f(r) + ',' + f(g) + ',' + f(b) + ',' + +a.toFixed(3) + ')';
      };
      const walk = v => {
        if (typeof v === 'string') return lift(v) || v;
        if (Array.isArray(v)) return v[0] === 'literal' ? v : v.map(walk);
        if (v && typeof v === 'object' && Array.isArray(v.stops)) return Object.assign({}, v, { stops: v.stops.map(st => [st[0], walk(st[1])]) });
        return v;
      };
      const PROPS = { background: ['background-color'], fill: ['fill-color', 'fill-outline-color'], line: ['line-color'], symbol: ['text-color', 'text-halo-color', 'icon-color'], circle: ['circle-color'], hillshade: ['hillshade-shadow-color', 'hillshade-highlight-color', 'hillshade-accent-color'] };
      ml.getStyle().layers.forEach(l => {
        if (!this._vecIds.includes(l.id) || l.id === 'b3d' || (skip && skip.has(l.id))) return;
        (PROPS[l.type] || []).concat(l.type === 'fill-extrusion' ? ['fill-extrusion-color'] : []).forEach(p => {
          try { const v = ml.getPaintProperty(l.id, p); if (v != null) ml.setPaintProperty(l.id, p, walk(v)); } catch (e) { }
        });
      });
    }
    _applyBase() {
      const ml = this.ml; let mode = this._mode; if (this._vecFailed && mode === 'map') mode = 'osm';
      const vis = (id, v) => { try { if (ml.getLayer(id)) ml.setLayoutProperty(id, 'visibility', v ? 'visible' : 'none'); } catch (e) { } };
      this._vecIds.forEach(id => vis(id, mode === 'map'));
      vis('b3d', mode === 'map'); vis('r-osm', mode === 'osm'); vis('r-esri', mode === 'esri'); vis('r-sat', mode === 'sat'); vis('r-satlbl', mode === 'sat');
      const pp = (id, p, v) => { try { if (ml.getLayer(id)) ml.setPaintProperty(id, p, v); } catch (e) { } };
      pp('r-osm', 'raster-brightness-max', this._night ? 0.72 : 1); pp('r-esri', 'raster-brightness-max', this._night ? 0.78 : 1); ['r-osm', 'r-esri', 'r-sat'].forEach(i => pp(i, 'raster-fade-duration', 0)); pp('r-sat', 'raster-brightness-max', this._night ? 0.85 : 1);
      pp('b3d', 'fill-extrusion-color', this._night ? (NIGHT.on && this._styleUrl === DARK ? NIGHT.bldg3d : '#5b6a92') : '#dde1ea');
      if (mode === 'map' && this._night && this._darkOK && this._styleUrl === DARK) { if (NIGHT.on) this._nightTheme(); else this._liftDark(); }
      this.el.classList.toggle('m3d-vec', mode === 'map');
      this.el.classList.toggle('m3d-inv', mode === 'map' && this._night && !this._darkOK);   // no dark style available: night filter on the day map
    }
  }

  /* ---------------- lines (route / trails) ---------------- */
  let LN = 0;
  class Line {
    constructor(pts, o) {
      this.options = Object.assign({ color: '#3388ff', weight: 3, opacity: 1 }, o || {});
      this._pts = (pts || []).map(ll); this._id = 'ln' + (++LN); this._on = false; this._map = null;
    }
    _data() {
      const c = this._pts.map(p => [p.lng, p.lat]);
      return { type: 'FeatureCollection', features: c.length > 1 ? [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: c } }] : [] };
    }
    _dash() {
      const d = this.options.dashArray; if (!d) return null;
      const a = String(d).split(/[\s,]+/).map(Number).filter(x => x >= 0); if (a.length < 2) return null;
      const w = Math.max(1, this.options.weight || 1); return a.map(x => Math.max(0.05, x / w));
    }
    addTo(g) {
      if (g && g._isGroup) { g.addLayer(this); return this; }
      this._map = g; this._on = true; g._lines.add(this); if (g._ready) this._attach(); return this;
    }
    _attach() {
      if (!this._map) return; const ml = this._map.ml, id = this._id, o = this.options;
      try {
        if (ml.getSource(id)) ml.getSource(id).setData(this._data()); else ml.addSource(id, { type: 'geojson', data: this._data() });
        if (!ml.getLayer(id)) {
          const paint = { 'line-color': o.color, 'line-width': o.weight, 'line-opacity': o.opacity }, d = this._dash(); if (d) paint['line-dasharray'] = d;
          ml.addLayer({ id, type: 'line', source: id, layout: { 'line-cap': o.lineCap || 'round', 'line-join': 'round' }, paint });
        }
      } catch (e) { }
    }
    setLatLngs(pts) {
      this._pts = (pts || []).map(ll);
      if (this._on && this._map && this._map._ready) { try { const s = this._map.ml.getSource(this._id); if (s) s.setData(this._data()); else this._attach(); } catch (e) { } }
      return this;
    }
    setStyle(s) {
      Object.assign(this.options, s || {});
      if (this._on && this._map && this._map._ready) {
        const ml = this._map.ml, id = this._id, o = this.options;
        try {
          if (ml.getLayer(id)) {
            ml.setPaintProperty(id, 'line-color', o.color); ml.setPaintProperty(id, 'line-opacity', o.opacity); ml.setPaintProperty(id, 'line-width', o.weight);
            ml.setPaintProperty(id, 'line-dasharray', this._dash() || undefined);
          }
        } catch (e) { }
      }
      return this;
    }
    redraw() { return this; }
    getBounds() { return { pts: this._pts }; }
    bringToFront() { if (this._on && this._map && this._map._ready) { try { if (this._map.ml.getLayer(this._id)) this._map.ml.moveLayer(this._id); } catch (e) { } } return this; }
    remove() {
      this._on = false;
      if (this._map) {
        this._map._lines.delete(this); const ml = this._map.ml;
        try { if (ml.getLayer(this._id)) ml.removeLayer(this._id); if (ml.getSource(this._id)) ml.removeSource(this._id); } catch (e) { }
      }
      return this;
    }
  }

  /* accuracy circle (GPS) drawn inside the map */
  class Circle {
    constructor(p, o) { this.options = Object.assign({ radius: 10, color: '#3388ff', weight: 3, opacity: 1, fillColor: null, fillOpacity: 0.2 }, o || {}); this._c = ll(p); this._r = this.options.radius; this._id = 'cr' + (++LN); this._on = false; this._map = null; }
    _data() {
      const c = this._c, n = 40, pts = [], dy = this._r / 110540, dx = this._r / (111320 * Math.max(0.05, Math.cos(c.lat * Math.PI / 180)));
      for (let i = 0; i <= n; i++) { const a = i / n * 2 * Math.PI; pts.push([c.lng + Math.cos(a) * dx, c.lat + Math.sin(a) * dy]); }
      return { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [pts] } }] };
    }
    addTo(m) { this._map = m; this._on = true; m._lines.add(this); if (m._ready) this._attach(); return this; }
    _attach() {
      if (!this._map) return; const ml = this._map.ml, id = this._id, o = this.options;
      try {
        if (ml.getSource(id)) ml.getSource(id).setData(this._data()); else ml.addSource(id, { type: 'geojson', data: this._data() });
        if (!ml.getLayer(id)) {
          ml.addLayer({ id, type: 'fill', source: id, paint: { 'fill-color': o.fillColor || o.color, 'fill-opacity': o.fillOpacity } });
          ml.addLayer({ id: id + 'l', type: 'line', source: id, paint: { 'line-color': o.color, 'line-width': o.weight, 'line-opacity': o.opacity } });
        }
      } catch (e) { }
    }
    _push() { if (this._on && this._map && this._map._ready) { try { const s = this._map.ml.getSource(this._id); if (s) s.setData(this._data()); else this._attach(); } catch (e) { } } }
    setLatLng(p) { this._c = ll(p); this._push(); return this; }
    setRadius(r) { this._r = r; this._push(); return this; }
    setStyle() { return this; }
    redraw() { return this; }
    bringToFront() { return this; }
    remove() {
      this._on = false;
      if (this._map) { this._map._lines.delete(this); const ml = this._map.ml; try { [this._id + 'l', this._id].forEach(i => { if (ml.getLayer(i)) ml.removeLayer(i); }); if (ml.getSource(this._id)) ml.removeSource(this._id); } catch (e) { } }
      return this;
    }
  }

  class Group {
    constructor(ls) { this._isGroup = true; this._ls = (ls || []).slice(); this._map = null; this._on = false; }
    addTo(m) { this._map = m; this._on = true; this._ls.forEach(l => l.addTo(m)); return this; }
    addLayer(l) { this._ls.push(l); if (this._map) l.addTo(this._map); return this; }
    clearLayers() { this._ls.forEach(l => l.remove()); this._ls = []; return this; }
    eachLayer(f) { this._ls.slice().forEach(f); return this; }
    getBounds() { return { pts: [].concat(...this._ls.map(l => (l._pts || []))) }; }
    remove() { this._ls.forEach(l => l.remove()); this._on = false; this._map = null; return this; }
  }

  /* ---------------- markers (HTML elements that follow the map) ---------------- */
  class Marker {
    constructor(p, o) {
      o = o || {}; this._ll = ll(p); this.options = o; this._on = false; this._map = null; this._m = null;
      const ic = o.icon || {}, w = document.createElement('div'), sz = ic.iconSize || [0, 0];
      w.className = 'leaflet-marker-icon ' + (ic.className || '');
      w.style.width = sz[0] + 'px'; w.style.height = sz[1] + 'px';
      if (ic.html instanceof Node) w.appendChild(ic.html); else w.innerHTML = ic.html || '';
      if (o.interactive === false) w.style.pointerEvents = 'none';
      if (o.zIndexOffset != null) w.style.zIndex = String(1000 + o.zIndexOffset);
      this._icon = w;
    }
    addTo(t) {
      if (t && t._isGroup) { t.addLayer(this); return this; }
      this._map = t; this._on = true;
      if (!this._m) this._m = new maplibregl.Marker({ element: this._icon, anchor: 'center' });
      this._m.setLngLat([this._ll.lng, this._ll.lat]).addTo(t.ml); return this;
    }
    setLatLng(a) { this._ll = ll(a); if (this._m) this._m.setLngLat([this._ll.lng, this._ll.lat]); return this; }
    getLatLng() { return { lat: this._ll.lat, lng: this._ll.lng }; }
    on(ev, fn) { if (ev === 'click') this._icon.addEventListener('click', e => { e.stopPropagation(); fn(e); }); return this; }
    bindPopup(c, o) {
      this._pc = c; this._po = o || {};
      if (!this._pl) { this._pl = 1; this._icon.addEventListener('click', e => { e.stopPropagation(); this._toggle(); }); }
      return this;
    }
    _toggle() {
      const m = this._map; if (!m) return;
      if (m._popup && m._popup._owner === this) { m.closePopup(); return; }
      m.closePopup(); const o = this._po || {};
      const p = new maplibregl.Popup({ closeButton: o.closeButton !== false, offset: o.offset || 0, className: o.className || '', maxWidth: '260px', anchor: 'bottom' });
      if (this._pc instanceof Node) p.setDOMContent(this._pc); else p.setHTML(String(this._pc));
      p.setLngLat([this._ll.lng, this._ll.lat]).addTo(m.ml); p._owner = this; m._popup = p;
      p.on('close', () => { if (m._popup === p) m._popup = null; });
    }
    remove() {
      this._on = false; if (this._m) this._m.remove();
      if (this._map && this._map._popup && this._map._popup._owner === this) this._map.closePopup();
      this._map = null; return this;
    }
  }

  window.L = {
    map: (id, o) => new Map3D(id, o),
    marker: (p, o) => new Marker(p, o),
    divIcon: o => o || {},
    polyline: (p, o) => new Line(p, o),
    layerGroup: ls => new Group(ls),
    latLngBounds: pts => ({ pts: pts || [] }),
    point: (x, y) => ({ x, y }),
    canvas: () => ({}),
    circle: (p, o) => new Circle(p, o),
    latLng: (a, b) => (typeof a === 'number' ? { lat: a, lng: b } : ll(a)),
    control: { attribution: () => { const d = document.createElement('div'); const c = { addTo() { return c; }, getContainer: () => d, addAttribution() { return c; } }; return c; } },
    tileLayer: () => { const c = { on() { return c; }, once() { return c; }, addTo() { return c; }, remove() { return c; }, redraw() { return c; }, _noTilesToLoad: () => true }; return c; }
  };
  window.MAP3D = true;
})();
