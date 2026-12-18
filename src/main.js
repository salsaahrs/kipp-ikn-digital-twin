import * as Cesium from 'cesium';
import 'cesium/Build/Cesium/Widgets/widgets.css';
import './style.css';

const ENV = import.meta.env;
const BASE = import.meta.env.BASE_URL; // '/' saat lokal, '/kipp-ikn-digital-twin/' di GitHub Pages
Cesium.Ion.defaultAccessToken = ENV.VITE_CESIUM_TOKEN;
const num = (k) => (ENV[k] ? Number(ENV[k]) : null);

/* =====================================================================
   KONFIGURASI (ubah di sini kalau perlu)
   ===================================================================== */
// titik stasiun virtual (cuaca, kualitas udara, lalu lintas)
const STATION = { lon: 116.71, lat: -0.9715 };
// batas area DTM (barat, selatan, timur, utara) dalam derajat
const AOI = Cesium.Rectangle.fromDegrees(116.6916, -0.9923, 116.723, -0.9561);
// gedung ikonik untuk "Lompat ke" dan "Tur"
const LANDMARKS = [
  'Istana Negara', 'Kantor Otorita Nusantara', 'Masjid Negara', 'Bank Indonesia',
  'Swissôtel Nusantara', 'Pasar Segar Nusantara', 'Gedung SMA', 'Gereja Santo Fransiskus Xaverius',
];
// model GLB (LOD3). File ada di public/models/. Sudah dinormalkan: satuan meter, alas di y=0, titik tengah di pusat bangunan.
// heading = putaran model dalam derajat (dipakai langsung oleh Cesium). Nilai awal sudah diselaraskan dengan sumbu footprint;
// kalau masih miring, coba ubah ±10, atau tambah 180 kalau modelnya terbalik.
// also = footprint lain yang ikut disembunyikan karena sudah diwakili model.
const MODELS = [
  { name: 'Kantor Otorita Nusantara', uri: BASE + 'models/kantor-otorita.glb', lon: 116.7098022, lat: -0.9745257, heading: 0 },
  { name: 'Swissôtel Nusantara', also: ['Gedung 57'], uri: BASE + 'models/swissotel.glb', lon: 116.7098125, lat: -0.9698292, heading: 46 },
  { name: 'Pasar Segar Nusantara', uri: BASE + 'models/pasar-segar.glb', lon: 116.6976089, lat: -0.9703556, heading: 18.5 },
];
const TZ = 'Asia/Makassar';
// DIAGNOSTIK: buka http://localhost:5173/?no=kontur,traffic,models,buildings untuk melewati bagian tertentu
const NO = (new URLSearchParams(location.search).get('no') || '').split(',').filter(Boolean);
const WEATHER_EVERY = 10 * 60 * 1000;
const TRAFFIC_EVERY = 5 * 60 * 1000;

/* =====================================================================
   UTILITAS
   ===================================================================== */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const fmt = (n, d = 1) => (n == null || isNaN(n) ? '–' : Number(n).toLocaleString('id-ID', { minimumFractionDigits: d, maximumFractionDigits: d }));
const norm = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const AQI_CATS = [
  [50, 'Baik', '#22c55e'], [100, 'Sedang', '#facc15'], [150, 'Tidak sehat (sensitif)', '#fb923c'],
  [200, 'Tidak sehat', '#ef4444'], [300, 'Sangat tidak sehat', '#a855f7'], [Infinity, 'Berbahaya', '#9f1239'],
];
const aqiCat = (v) => AQI_CATS.find((c) => v <= c[0]);
const DIRS = ['U', 'TL', 'T', 'TG', 'S', 'BD', 'B', 'BL'];
const dirName = (deg) => DIRS[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
const JENIS_COLOR = {
  Hunian: '#f59e0b', Kanopi: '#94a3b8', 'Fasilitas umum': '#22c55e', commercial: '#a855f7',
  Peribadatan: '#14b8a6', church: '#14b8a6', parking: '#64748b', Perkantoran: '#3b82f6', townhall: '#3b82f6',
  bank: '#3b82f6', service: '#06b6d4', restaurant: '#ec4899', marketplace: '#84cc16', 'Tidak diketahui': '#ef6b5b',
};
const jenisColor = (j) => JENIS_COLOR[j] || '#ef6b5b';
function heightColor(h) {
  const stops = [[0, '#60a5fa'], [20, '#fbbf24'], [60, '#ef4444']];
  const t = Math.max(0, Math.min(60, h));
  for (let i = 0; i < stops.length - 1; i++) {
    const [a, ca] = stops[i], [b, cb] = stops[i + 1];
    if (t <= b) return Cesium.Color.lerp(Cesium.Color.fromCssColorString(ca), Cesium.Color.fromCssColorString(cb), (t - a) / (b - a), new Cesium.Color());
  }
  return Cesium.Color.fromCssColorString(stops[2][1]);
}
function toast(msg, ms = 4000) {
  const t = $('#toast');
  t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.add('hidden'), ms);
}
function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
// luas poligon (m2) dengan pendekatan equirectangular
function ringArea(ring, lat0) {
  const kx = 111320 * Math.cos((lat0 * Math.PI) / 180), ky = 110574;
  let s = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const [x1, y1] = ring[i], [x2, y2] = ring[i + 1];
    s += x1 * kx * (y2 * ky) - x2 * kx * (y1 * ky);
  }
  return Math.abs(s) / 2;
}
function featureArea(geom) {
  const polys = geom.type === 'MultiPolygon' ? geom.coordinates : [geom.coordinates];
  let total = 0;
  for (const p of polys) {
    const lat0 = p[0][0][1];
    total += ringArea(p[0], lat0);
    for (let h = 1; h < p.length; h++) total -= ringArea(p[h], lat0);
  }
  return total;
}
function featureCentroid(geom) {
  const poly = geom.type === 'MultiPolygon' ? geom.coordinates[0] : geom.coordinates;
  const r = poly[0];
  let x = 0, y = 0;
  r.forEach((c) => { x += c[0]; y += c[1]; });
  return [x / r.length, y / r.length];
}

/* =====================================================================
   APLIKASI
   ===================================================================== */
async function main() {
  const viewer = new Cesium.Viewer('cesiumContainer', {
    baseLayer: false, baseLayerPicker: false, geocoder: false, homeButton: false, sceneModePicker: false,
    navigationHelpButton: false, animation: false, timeline: false, fullscreenButton: false,
    infoBox: false, selectionIndicator: false,
    contextOptions: { webgl: { preserveDrawingBuffer: true } },
  });
  const scene = viewer.scene;
  scene.globe.depthTestAgainstTerrain = true;
  viewer.clock.shouldAnimate = false;

  /* ---------- Terrain DTM ---------- */
  const flat = new Cesium.EllipsoidTerrainProvider();
  let dtm = null;
  if (num('VITE_DTM_ID')) {
    try { dtm = await Cesium.CesiumTerrainProvider.fromIonAssetId(num('VITE_DTM_ID')); }
    catch (e) { console.error('DTM', e); toast('Terrain DTM gagal dimuat. Cek token dan Asset ID.'); }
  }
  scene.terrainProvider = dtm || flat;

  const sampleH = async (lon, lat) => {
    try {
      const r = await Cesium.sampleTerrainMostDetailed(scene.terrainProvider, [Cesium.Cartographic.fromDegrees(lon, lat)]);
      return Number.isFinite(r[0].height) ? r[0].height : 0;
    } catch { return 0; }
  };

  /* ---------- Peta dasar ---------- */
  const base = {};
  base.sat = Cesium.ImageryLayer.fromWorldImagery();
  base.osm = new Cesium.ImageryLayer(new Cesium.UrlTemplateImageryProvider({
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', maximumLevel: 19, credit: '© OpenStreetMap',
  }), { show: false });
  base.dark = new Cesium.ImageryLayer(new Cesium.UrlTemplateImageryProvider({
    url: 'https://basemaps.cartocdn.com/dark_all/{z}/{x}/{y}.png', maximumLevel: 19, credit: '© CARTO © OpenStreetMap',
  }), { show: false });
  Object.values(base).forEach((l) => viewer.imageryLayers.add(l));
  $('#baseSeg').addEventListener('click', (e) => {
    const k = e.target.dataset.b; if (!k) return;
    Object.entries(base).forEach(([n, l]) => (l.show = n === k));
    $$('#baseSeg button').forEach((b) => b.classList.toggle('on', b === e.target));
  });

  /* ---------- Layer imagery dari Cesium ion ---------- */
  async function ionImagery(envKey, alpha, show) {
    const aid = num(envKey);
    if (!aid) return null;
    try {
      const p = await Cesium.IonImageryProvider.fromAssetId(aid);
      const l = new Cesium.ImageryLayer(p, { alpha, show });
      viewer.imageryLayers.add(l);
      return l;
    } catch (e) { console.warn(envKey, e); return null; }
  }
  const lyr = {
    ortho: await ionImagery('VITE_ORTHO_ID', 1, true),
    hill: await ionImagery('VITE_HILLSHADE_ID', 0.6, false),
    ndsm: await ionImagery('VITE_NDSM_ID', 0.7, false),
    slope: await ionImagery('VITE_SLOPE_ID', 0.65, false),
  };
  // kontur: imagery dari ion (disarankan). Kalau asset berupa vektor (GeoJSON), dimuat HANYA saat toggle dinyalakan,
  // karena data vektor yang berat bisa membuat render berhenti.
  let kontur = null;
  if (!NO.includes('kontur')) {
    const l = await ionImagery('VITE_KONTUR_ID', 0.95, false);
    if (l) kontur = { set: (on) => (l.show = on), layer: l };
    else {
      let ds = null, loading = false;
      kontur = {
        set: async (on) => {
          if (on && !ds && !loading) {
            loading = true;
            const opt = { clampToGround: true, stroke: Cesium.Color.YELLOW, strokeWidth: 1.5 };
            try {
              if (num('VITE_KONTUR_ID')) ds = await Cesium.GeoJsonDataSource.load(await Cesium.IonResource.fromAssetId(num('VITE_KONTUR_ID')), opt);
            } catch { /* coba lokal */ }
            if (!ds) { try { ds = await Cesium.GeoJsonDataSource.load(BASE + 'kontur.geojson', opt); } catch { /* tidak ada */ } }
            if (ds) viewer.dataSources.add(ds); else toast('Data kontur tidak bisa dimuat.');
            loading = false;
          }
          if (ds) ds.show = on;
        },
      };
    }
  }
  // urutan tumpukan: ortho < hillshade < ndsm < slope < kontur
  [lyr.ortho, lyr.hill, lyr.ndsm, lyr.slope, kontur && kontur.layer].filter(Boolean).forEach((l) => viewer.imageryLayers.raiseToTop(l));

  /* ---------- Batas AOI ---------- */
  const aoi = viewer.entities.add({
    polyline: {
      positions: Cesium.Cartesian3.fromRadiansArray([
        AOI.west, AOI.south, AOI.east, AOI.south, AOI.east, AOI.north, AOI.west, AOI.north, AOI.west, AOI.south]),
      width: 3, material: Cesium.Color.CYAN, clampToGround: true,
    },
  });

  /* ---------- Point cloud 3D Tiles (opsional) ---------- */
  let pcTiles = null;
  if (num('VITE_POINTCLOUD_ID')) {
    try {
      pcTiles = await Cesium.Cesium3DTileset.fromIonAssetId(num('VITE_POINTCLOUD_ID'));
      pcTiles.show = false; scene.primitives.add(pcTiles);
    } catch (e) { console.warn('Point cloud', e); }
  }

  /* =====================================================================
     BANGUNAN
     ===================================================================== */
  const B = new Map();      // idx -> data bangunan
  let bDS = null;
  const state = { colorMode: 'jenis', q: '', jenis: 'all', min: 0, sel: null };
  const baseColor = (b) => (state.colorMode === 'tinggi' ? heightColor(b.tinggi) : Cesium.Color.fromCssColorString(jenisColor(b.jenis)));
  const paint = (b, c) => b.entities.forEach((e) => (e.polygon.material = (c || baseColor(b)).withAlpha(0.92)));

  if (!NO.includes('buildings')) try {
    const gj = await fetch(BASE + 'buildings.geojson').then((r) => { if (!r.ok) throw new Error('buildings.geojson: HTTP ' + r.status); return r.json(); });
    gj.features.forEach((f, i) => {
      const p = f.properties || {};
      f.properties = { ...p, __i: i };
      const [lon, lat] = featureCentroid(f.geometry);
      B.set(i, {
        i, id: p.id ?? i, nama: p.Nama ?? p.nama ?? `Objek ${p.id ?? i}`, jenis: p.jenis ?? 'Tidak diketahui',
        tinggi: Number(p.Tinggi ?? p.tinggi ?? 0), area: featureArea(f.geometry), lon, lat, entities: [], model: false,
      });
    });
    bDS = await Cesium.GeoJsonDataSource.load(gj);
    viewer.dataSources.add(bDS);

    // ambil tinggi permukaan tanah (DTM) di beberapa titik tiap bangunan -> alas bangunan absolut
    const ents = bDS.entities.values.filter((e) => e.polygon && e.properties && B.get(e.properties.__i.getValue()));
    const pts = [], owner = [];
    ents.forEach((e, k) => {
      const ring = e.polygon.hierarchy.getValue().positions;
      const step = Math.max(1, Math.floor(ring.length / 6));
      for (let j = 0; j < ring.length; j += step) {
        const c = Cesium.Cartographic.fromCartesian(ring[j]);
        pts.push(new Cesium.Cartographic(c.longitude, c.latitude)); owner.push(k);
      }
    });
    const ground = new Array(ents.length).fill(Infinity);
    try {
      for (let s0 = 0; s0 < pts.length; s0 += 400) {
        const chunk = pts.slice(s0, s0 + 400);
        await Cesium.sampleTerrainMostDetailed(viewer.terrainProvider, chunk);
        chunk.forEach((c, j) => { if (Number.isFinite(c.height)) ground[owner[s0 + j]] = Math.min(ground[owner[s0 + j]], c.height); });
      }
    } catch (err) { console.warn('sample terrain gagal, alas bangunan = 0', err); }

    ents.forEach((e, k) => {
      const b = B.get(e.properties.__i.getValue());
      b.entities.push(e);
      e.name = b.nama;
      const base = Number.isFinite(ground[k]) ? ground[k] : 0;
      const pg = e.polygon;
      pg.height = base - 1;                                   // turun 1 m supaya tidak melayang di lereng
      pg.extrudedHeight = base + Math.max(b.tinggi, 1);
      pg.outline = false;
    });
    B.forEach((b) => paint(b));
  } catch (e) {
    console.error(e);
    toast('Bangunan gagal dimuat: ' + (e.message || e), 9000);
  }

  // model GLB (LOD3): sembunyikan footprint kotak yang diwakili model
  if (!NO.includes('models')) MODELS.forEach((m) => {
    const names = [m.name, ...(m.also || [])].map(norm);
    const hit = [...B.values()].filter((x) => names.includes(norm(x.nama)));
    hit.forEach((b) => { b.model = true; b.entities.forEach((e) => (e.show = false)); });
    const main = hit.find((b) => norm(b.nama) === norm(m.name));
    const pos = Cesium.Cartesian3.fromDegrees(m.lon, m.lat, 0);
    viewer.entities.add({
      name: m.name,
      position: pos,
      orientation: Cesium.Transforms.headingPitchRollQuaternion(pos, new Cesium.HeadingPitchRoll(Cesium.Math.toRadians(m.heading || 0), 0, 0)),
      model: { uri: m.uri, scale: m.scale || 1, heightReference: Cesium.HeightReference.CLAMP_TO_GROUND, shadows: Cesium.ShadowMode.ENABLED },
      properties: main ? { __i: main.i } : undefined,
    });
  });

  const passes = (b) =>
    !b.model &&
    b.tinggi >= state.min &&
    (state.jenis === 'all' || b.jenis === state.jenis) &&
    (!state.q || norm(b.nama).includes(norm(state.q)));

  function applyFilter() {
    const arr = [...B.values()];
    arr.forEach((b) => { const v = passes(b) || b.model; b.entities.forEach((e) => { if (!b.model) e.show = v; }); });
    renderList(); renderStats();
  }

  /* ---------- daftar & statistik ---------- */
  function renderList() {
    const arr = [...B.values()].filter(passes).sort((a, b) => b.tinggi - a.tinggi);
    $('#bCount').textContent = `${arr.length} dari ${B.size} bangunan (diurutkan dari tertinggi)`;
    $('#bList').innerHTML = arr.slice(0, 120).map((b) => `
      <div class="item ${state.sel === b.i ? 'sel' : ''}" data-i="${b.i}">
        <span class="sw2" style="background:${jenisColor(b.jenis)}"></span>
        <span class="nm">${b.nama}</span><span class="ht">${fmt(b.tinggi, 1)} m</span>
      </div>`).join('');
  }
  $('#bList').addEventListener('click', (e) => {
    const it = e.target.closest('.item'); if (!it) return;
    const b = B.get(Number(it.dataset.i)); select(b.i); flyToB(b);
  });

  function renderStats() {
    const arr = [...B.values()].filter(passes);
    if (!arr.length) { $('#stats').innerHTML = '<div class="note">Tidak ada bangunan.</div>'; $('#jenisBars').innerHTML = ''; return; }
    const hs = arr.map((b) => b.tinggi);
    const mean = hs.reduce((a, b) => a + b, 0) / hs.length;
    const top = arr.reduce((a, b) => (b.tinggi > a.tinggi ? b : a));
    const area = arr.reduce((a, b) => a + b.area, 0);
    $('#stats').innerHTML = `
      <div class="card"><small>Jumlah</small><b>${arr.length}</b></div>
      <div class="card"><small>Tinggi rata-rata</small><b>${fmt(mean, 1)} m</b></div>
      <div class="card"><small>Tertinggi</small><b>${fmt(top.tinggi, 1)} m</b><small>${top.nama}</small></div>
      <div class="card"><small>Luas footprint</small><b>${fmt(area / 10000, 2)} ha</b></div>`;
    const cnt = {};
    arr.forEach((b) => (cnt[b.jenis] = (cnt[b.jenis] || 0) + 1));
    const mx = Math.max(...Object.values(cnt));
    $('#jenisBars').innerHTML = Object.entries(cnt).sort((a, b) => b[1] - a[1]).map(([j, c]) => `
      <div class="bar"><span class="lb">${j}</span><span class="tr"><i style="width:${(c / mx) * 100}%;background:${jenisColor(j)}"></i></span><span>${c}</span></div>`).join('');
  }

  // kontrol tab Bangunan
  const jenisSet = [...new Set([...B.values()].map((b) => b.jenis))].sort();
  $('#bJenis').innerHTML = '<option value="all">Semua jenis</option>' + jenisSet.map((j) => `<option>${j}</option>`).join('');
  $('#bSearch').addEventListener('input', (e) => { state.q = e.target.value; applyFilter(); });
  $('#bJenis').addEventListener('change', (e) => { state.jenis = e.target.value; applyFilter(); });
  $('#bMin').addEventListener('input', (e) => { state.min = Number(e.target.value); $('#bMinV').textContent = e.target.value; applyFilter(); });
  $('#colorSeg').addEventListener('click', (e) => {
    const c = e.target.dataset.c; if (!c) return;
    state.colorMode = c;
    $$('#colorSeg button').forEach((b) => b.classList.toggle('on', b === e.target));
    B.forEach((b) => paint(b, state.sel === b.i ? Cesium.Color.CYAN : null));
  });
  applyFilter();

  /* ---------- pilih & detail ---------- */
  function select(i) {
    if (state.sel != null && B.get(state.sel)) paint(B.get(state.sel));
    state.sel = i;
    renderList();
    if (i == null) { $('#detail').innerHTML = 'Klik sebuah bangunan di peta untuk melihat atributnya.'; return; }
    const b = B.get(i);
    paint(b, Cesium.Color.CYAN);
    $('#right').classList.remove('collapsed');
    $('#detail').className = '';
    $('#detail').innerHTML = `
      <h3 style="margin:2px 0 2px">${b.nama}</h3>
      <div class="muted">${b.model ? 'LOD2/3 (model GLB)' : 'LOD1 (extrude footprint)'}</div>
      <div class="kv">
        <span>ID</span><span>${b.id}</span>
        <span>Jenis</span><span>${b.jenis}</span>
        <span>Tinggi</span><span>${fmt(b.tinggi, 2)} m</span>
        <span>Perkiraan lantai</span><span>≈ ${Math.max(1, Math.round(b.tinggi / 3.5))}</span>
        <span>Luas footprint</span><span>${fmt(b.area, 0)} m²</span>
        <span>Koordinat</span><span>${fmt(b.lat, 5)}, ${fmt(b.lon, 5)}</span>
        <span>Elevasi tanah</span><span id="dElev">memuat…</span>
      </div>
      <button class="pill wide" id="dFly">Terbang ke objek</button>`;
    $('#dFly').onclick = () => flyToB(b);
    sampleH(b.lon, b.lat).then((h) => { const el = $('#dElev'); if (el) el.textContent = `${fmt(h, 1)} m (DTM)`; });
  }

  async function flyToB(b) {
    const h = await sampleH(b.lon, b.lat);
    const r = Math.max(40, Math.sqrt(b.area) * 0.9);
    viewer.camera.flyToBoundingSphere(
      new Cesium.BoundingSphere(Cesium.Cartesian3.fromDegrees(b.lon, b.lat, h + b.tinggi / 2), r),
      { duration: 2.2, offset: new Cesium.HeadingPitchRange(viewer.camera.heading, Cesium.Math.toRadians(-35), r * 3.2 + b.tinggi) });
  }

  /* =====================================================================
     INTERAKSI MOUSE (pilih objek, alat ukur)
     ===================================================================== */
  let tool = null, mPts = [], mEnts = [];
  const handler = new Cesium.ScreenSpaceEventHandler(viewer.canvas);
  const pickPos = (pos) => scene.pickPosition(pos) || viewer.camera.pickEllipsoid(pos, scene.globe.ellipsoid);
  function clearMeasure() { mEnts.forEach((e) => viewer.entities.remove(e)); mEnts = []; mPts = []; }
  function setTool(t) {
    tool = tool === t ? null : t;
    clearMeasure();
    $('#toolDist').classList.toggle('on', tool === 'dist');
    $('#toolElev').classList.toggle('on', tool === 'elev');
    viewer.canvas.style.cursor = tool ? 'crosshair' : 'default';
    $('#measureOut').textContent = tool === 'dist' ? 'Klik dua titik di peta.' : tool === 'elev' ? 'Klik sebuah titik untuk membaca elevasinya.' : 'Pilih alat lalu klik di peta.';
  }
  $('#toolDist').onclick = () => setTool('dist');
  $('#toolElev').onclick = () => setTool('elev');
  $('#toolReset').onclick = () => { clearMeasure(); if (tool) $('#measureOut').textContent = 'Klik titik di peta.'; };

  handler.setInputAction((click) => {
    if (tool) {
      const pos = pickPos(click.position); if (!pos) return;
      const c = Cesium.Cartographic.fromCartesian(pos);
      const dot = viewer.entities.add({ position: pos, point: { pixelSize: 9, color: Cesium.Color.YELLOW, disableDepthTestDistance: Infinity } });
      if (tool === 'elev') {
        clearMeasure(); mEnts.push(viewer.entities.add({ position: pos, point: { pixelSize: 10, color: Cesium.Color.YELLOW, disableDepthTestDistance: Infinity } }));
        viewer.entities.remove(dot);
        $('#measureOut').innerHTML = `Elevasi: <b>${fmt(c.height, 2)} m</b><br>Koordinat: ${fmt(Cesium.Math.toDegrees(c.latitude), 5)}, ${fmt(Cesium.Math.toDegrees(c.longitude), 5)}`;
        return;
      }
      if (mPts.length >= 2) clearMeasure();
      mPts.push(pos); mEnts.push(dot);
      if (mPts.length === 2) {
        mEnts.push(viewer.entities.add({ polyline: { positions: [...mPts], width: 3, material: Cesium.Color.YELLOW, depthFailMaterial: Cesium.Color.YELLOW } }));
        const c1 = Cesium.Cartographic.fromCartesian(mPts[0]), c2 = Cesium.Cartographic.fromCartesian(mPts[1]);
        const hor = new Cesium.EllipsoidGeodesic(c1, c2).surfaceDistance;
        const d3 = Cesium.Cartesian3.distance(mPts[0], mPts[1]);
        $('#measureOut').innerHTML = `Jarak datar: <b>${fmt(hor, 1)} m</b><br>Jarak 3D: <b>${fmt(d3, 1)} m</b><br>Beda tinggi: <b>${fmt(c2.height - c1.height, 1)} m</b>`;
      }
      return;
    }
    const pk = scene.pick(click.position);
    const pr = Cesium.defined(pk) && pk.id && pk.id.properties;
    const idx = pr && pr.__i ? pr.__i.getValue() : null;
    select(idx != null && B.has(idx) ? idx : null);
  }, Cesium.ScreenSpaceEventType.LEFT_CLICK);

  handler.setInputAction((m) => {
    if (tool) return;
    const pk = scene.pick(m.endPosition);
    viewer.canvas.style.cursor = Cesium.defined(pk) && pk.id && pk.id.properties ? 'pointer' : 'default';
  }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);

  /* =====================================================================
     DATA DINAMIS: stasiun virtual, panah angin, kubah AQI, lalu lintas
     ===================================================================== */
  const stH = await sampleH(STATION.lon, STATION.lat);
  const stPos = Cesium.Cartesian3.fromDegrees(STATION.lon, STATION.lat, stH);
  const stPoint = viewer.entities.add({
    position: stPos,
    point: { pixelSize: 16, color: Cesium.Color.GRAY, outlineColor: Cesium.Color.WHITE, outlineWidth: 2, disableDepthTestDistance: Infinity },
  });
  const stLabel = viewer.entities.add({
    position: Cesium.Cartesian3.fromDegrees(STATION.lon, STATION.lat, stH + 120),
    label: {
      text: 'Memuat data…', font: '600 13px Segoe UI, sans-serif', showBackground: true,
      backgroundColor: Cesium.Color.fromCssColorString('#0e1421').withAlpha(0.85), backgroundPadding: new Cesium.Cartesian2(12, 9),
      fillColor: Cesium.Color.WHITE, horizontalOrigin: Cesium.HorizontalOrigin.CENTER, verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
      disableDepthTestDistance: Infinity, style: Cesium.LabelStyle.FILL,
    },
    polyline: { positions: [stPos, Cesium.Cartesian3.fromDegrees(STATION.lon, STATION.lat, stH + 120)], width: 1.5, material: Cesium.Color.WHITE.withAlpha(0.6) },
  });
  const arrow = viewer.entities.add({
    polyline: { positions: [stPos, stPos], width: 16, material: new Cesium.PolylineArrowMaterialProperty(Cesium.Color.fromCssColorString('#38bdf8')) },
  });
  const dome = viewer.entities.add({
    position: stPos,
    ellipsoid: { radii: new Cesium.Cartesian3(380, 380, 170), material: Cesium.Color.GREEN.withAlpha(0.2), outline: false },
  });
  dome.show = false;

  // lalu lintas TomTom
  let trafficTiles = null;
  if (ENV.VITE_TOMTOM_KEY && !NO.includes('traffic')) {
    trafficTiles = new Cesium.ImageryLayer(new Cesium.UrlTemplateImageryProvider({
      url: `https://api.tomtom.com/traffic/map/4/tile/flow/relative/{z}/{x}/{y}.png?key=${ENV.VITE_TOMTOM_KEY}`,
      maximumLevel: 22, credit: '© TomTom',
    }), { alpha: 0.9 });
    viewer.imageryLayers.add(trafficTiles);
    viewer.imageryLayers.raiseToTop(trafficTiles);
  }
  const segment = NO.includes('traffic') ? { show: false, polyline: {} } : viewer.entities.add({ polyline: { positions: [], width: 7, material: Cesium.Color.GREEN, clampToGround: true } });

  /* ---------- data & timeline ---------- */
  let tl = null, win = [], nowIdx = 0, cur = null, selIdx = 0, traffic = null;
  const status = { weather: { ok: null, at: null }, traffic: { ok: null, at: null } };
  let lastEnv = 0, lastTraffic = 0;

  const vals = (i) => {
    if (i === nowIdx && cur) return cur;
    return { temp: tl.temp[i], rh: tl.rh[i], pr: tl.pr[i], ws: tl.ws[i], wd: tl.wd[i], pm: tl.pm[i], aqi: tl.aqi[i], time: tl.t[i].replace('T', ' ') };
  };

  async function loadEnv() {
    const q = `latitude=${STATION.lat}&longitude=${STATION.lon}&timezone=${encodeURIComponent(TZ)}&past_days=1&forecast_days=3`;
    try {
      const [w, a] = await Promise.all([
        fetch(`https://api.open-meteo.com/v1/forecast?${q}&wind_speed_unit=ms&current=temperature_2m,relative_humidity_2m,precipitation,wind_speed_10m,wind_direction_10m&hourly=temperature_2m,relative_humidity_2m,precipitation,wind_speed_10m,wind_direction_10m`).then((r) => r.json()),
        fetch(`https://air-quality-api.open-meteo.com/v1/air-quality?${q}&current=pm2_5,pm10,ozone,us_aqi&hourly=pm2_5,pm10,us_aqi`).then((r) => r.json()),
      ]);
      if (w.error || a.error) throw new Error(w.reason || a.reason || 'API error');
      const aIdx = new Map(a.hourly.time.map((t, i) => [t, i]));
      const pick = (arr, t) => (aIdx.has(t) ? arr[aIdx.get(t)] : null);
      tl = {
        t: w.hourly.time, temp: w.hourly.temperature_2m, rh: w.hourly.relative_humidity_2m, pr: w.hourly.precipitation,
        ws: w.hourly.wind_speed_10m, wd: w.hourly.wind_direction_10m,
        pm: w.hourly.time.map((t) => pick(a.hourly.pm2_5, t)), pm10: w.hourly.time.map((t) => pick(a.hourly.pm10, t)),
        aqi: w.hourly.time.map((t) => pick(a.hourly.us_aqi, t)),
      };
      const nowIso = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 13) + ':00';
      nowIdx = tl.t.indexOf(nowIso);
      if (nowIdx < 0) nowIdx = Math.max(0, tl.t.findIndex((t) => t >= nowIso));
      const start = Math.max(0, nowIdx - 24), end = Math.min(tl.t.length - 1, nowIdx + 48);
      win = []; for (let i = start; i <= end; i++) win.push(i);
      cur = {
        temp: w.current.temperature_2m, rh: w.current.relative_humidity_2m, pr: w.current.precipitation,
        ws: w.current.wind_speed_10m, wd: w.current.wind_direction_10m,
        pm: a.current.pm2_5, pm10: a.current.pm10, o3: a.current.ozone, aqi: a.current.us_aqi,
        time: w.current.time.replace('T', ' '),
      };
      const sl = $('#tlSlider');
      const wasLive = selIdx === nowIdx || selIdx === 0;
      sl.max = win.length - 1;
      if (wasLive) { selIdx = nowIdx; sl.value = nowIdx - start; }
      status.weather = { ok: true, at: new Date() };
      lastEnv = Date.now();
      showAt(selIdx);
    } catch (e) {
      console.error('Open-Meteo', e);
      status.weather = { ok: false, at: new Date() };
      toast('Gagal memuat data Open-Meteo. Cek koneksi internet.');
    }
    renderApi(); updateAlerts();
  }

  function showAt(i) {
    if (!tl) return;
    selIdx = i;
    const v = vals(i);
    const cat = aqiCat(v.aqi ?? 0);
    // label 3D
    stLabel.label.text =
      `${fmt(v.temp, 1)}°C · RH ${fmt(v.rh, 0)}% · ${fmt(v.pr, 1)} mm\n` +
      `Angin ${fmt(v.ws, 1)} m/s ${dirName(v.wd)} · AQI ${v.aqi ?? '–'} ${v.aqi != null ? cat[1].split(' (')[0] : ''}\n${v.time} WITA`;
    stPoint.point.color = Cesium.Color.fromCssColorString(v.aqi != null ? cat[2] : '#888');
    dome.ellipsoid.material = Cesium.Color.fromCssColorString(v.aqi != null ? cat[2] : '#888').withAlpha(0.22);
    // panah angin (arah menuju = arah asal + 180)
    const brg = Cesium.Math.toRadians((v.wd + 180) % 360);
    const len = Math.min(420, 90 + v.ws * 45);
    const lat2 = STATION.lat + (len * Math.cos(brg)) / 110574;
    const lon2 = STATION.lon + (len * Math.sin(brg)) / (111320 * Math.cos((STATION.lat * Math.PI) / 180));
    arrow.polyline.positions = [Cesium.Cartesian3.fromDegrees(STATION.lon, STATION.lat, stH + 25), Cesium.Cartesian3.fromDegrees(lon2, lat2, stH + 25)];
    // header
    const live = i === nowIdx;
    $('#liveTxt').textContent = live ? 'LIVE' : i > nowIdx ? 'PRAKIRAAN' : 'RIWAYAT';
    $('#liveTxt').style.color = live ? '' : 'var(--warn)';
    $('#liveDot').classList.toggle('sim', !live);
    $('#tlTime').textContent = `${v.time} WITA · ${live ? 'terkini' : i > nowIdx ? 'prakiraan' : 'lampau'}`;
    drawChart();
  }

  function drawChart() {
    const cv = $('#chart'); const dpr = window.devicePixelRatio || 1;
    const W = cv.clientWidth, H = cv.clientHeight;
    cv.width = W * dpr; cv.height = H * dpr;
    const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
    if (!tl || !win.length) { g.fillStyle = '#8fa0bd'; g.fillText('Memuat grafik…', 12, 20); return; }
    const padL = 34, padR = 34, padT = 8, padB = 18, cw = W - padL - padR, ch = H - padT - padB, n = win.length;
    const X = (k) => padL + (cw * k) / (n - 1);
    const T = win.map((i) => tl.temp[i]), P = win.map((i) => tl.pr[i]), M = win.map((i) => tl.pm[i]);
    const tmin = Math.floor(Math.min(...T) - 1), tmax = Math.ceil(Math.max(...T) + 1);
    const pmax = Math.max(10, ...M.filter((x) => x != null)), rmax = Math.max(2, ...P);
    const Yt = (v) => padT + ch * (1 - (v - tmin) / (tmax - tmin || 1));
    const Yp = (v) => padT + ch * (1 - v / pmax);
    // hujan
    g.fillStyle = 'rgba(56,189,248,.55)';
    P.forEach((v, k) => { const h = (ch * 0.5 * v) / rmax; g.fillRect(X(k) - 2, padT + ch - h, 4, h); });
    const line = (arr, Y, color, w) => {
      g.beginPath(); g.strokeStyle = color; g.lineWidth = w; let pen = false;
      arr.forEach((v, k) => { if (v == null) { pen = false; return; } if (!pen) { g.moveTo(X(k), Y(v)); pen = true; } else g.lineTo(X(k), Y(v)); });
      g.stroke();
    };
    // area suhu
    const grad = g.createLinearGradient(0, padT, 0, padT + ch); grad.addColorStop(0, 'rgba(251,146,60,.35)'); grad.addColorStop(1, 'rgba(251,146,60,0)');
    g.beginPath(); T.forEach((v, k) => (k ? g.lineTo(X(k), Yt(v)) : g.moveTo(X(k), Yt(v)))); g.lineTo(X(n - 1), padT + ch); g.lineTo(X(0), padT + ch); g.closePath(); g.fillStyle = grad; g.fill();
    line(T, Yt, '#fb923c', 2); line(M, Yp, '#c084fc', 2);
    // sumbu
    g.font = '11px Segoe UI, sans-serif'; g.textAlign = 'left';
    g.fillStyle = '#fb923c'; g.fillText(tmax + '°', 4, padT + 10); g.fillText(tmin + '°', 4, padT + ch);
    g.textAlign = 'right'; g.fillStyle = '#c084fc'; g.fillText(String(Math.round(pmax)), W - 4, padT + 10);
    g.textAlign = 'center'; g.fillStyle = '#8fa0bd';
    win.forEach((i, k) => { if (tl.t[i].endsWith('T00:00')) g.fillText(tl.t[i].slice(5, 10), X(k), H - 4); });
    // penanda terpilih
    const k = win.indexOf(selIdx);
    if (k >= 0) {
      g.strokeStyle = '#fde68a'; g.lineWidth = 1.5; g.beginPath(); g.moveTo(X(k), padT); g.lineTo(X(k), padT + ch); g.stroke();
      g.fillStyle = '#fde68a'; g.textAlign = k > n * 0.85 ? 'right' : 'center'; g.fillText(selIdx === nowIdx ? 'sekarang' : tl.t[selIdx].slice(11), X(k), padT + 10);
    }
  }
  $('#tlSlider').addEventListener('input', (e) => showAt(win[Number(e.target.value)]));
  $('#chart').addEventListener('click', (e) => {
    if (!win.length) return;
    const r = e.target.getBoundingClientRect(); const k = Math.round(((e.clientX - r.left - 34) / (r.width - 68)) * (win.length - 1));
    const kk = Math.max(0, Math.min(win.length - 1, k)); $('#tlSlider').value = kk; showAt(win[kk]);
  });
  $('#tlNow').onclick = () => { if (!win.length) return; $('#tlSlider').value = win.indexOf(nowIdx); showAt(nowIdx); };
  let playT = null;
  $('#tlPlay').onclick = () => {
    if (playT) { clearInterval(playT); playT = null; $('#tlPlay').textContent = '▶'; return; }
    $('#tlPlay').textContent = '⏸';
    playT = setInterval(() => {
      const sl = $('#tlSlider'); let v = Number(sl.value) + 1; if (v > Number(sl.max)) v = 0;
      sl.value = v; showAt(win[v]);
    }, 350);
  };
  window.addEventListener('resize', drawChart);

  /* ---------- lalu lintas ---------- */
  let trafficPt = null, trafficSearched = false;
  async function fetchFlow(lat, lon) {
    const url = `https://api.tomtom.com/traffic/services/4/flowSegmentData/absolute/15/json?point=${lat},${lon}&unit=KMPH&key=${ENV.VITE_TOMTOM_KEY}`;
    const r = await fetch(url);
    if (!r.ok) { const e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
    return (await r.json()).flowSegmentData;
  }
  async function loadTraffic() {
    if (NO.includes('traffic') || !ENV.VITE_TOMTOM_KEY) { status.traffic = { ok: false, at: new Date(), msg: NO.includes('traffic') ? 'dimatikan (diagnostik)' : 'VITE_TOMTOM_KEY belum diisi' }; renderApi(); return; }
    // titik yang sudah berhasil dipakai terus; kalau belum ada, cari sekali saja
    let cands = [[STATION.lat, STATION.lon]];
    if (trafficPt) cands = [trafficPt];
    else if (!trafficSearched) {
      trafficSearched = true;
      cands = [...cands, ...landmarks.map((b) => [b.lat, b.lon]), ...[...B.values()].slice(0, 12).map((b) => [b.lat, b.lon])];
    }
    let f = null, lastErr = null;
    for (const [lat, lon] of cands) {
      try { f = await fetchFlow(lat, lon); trafficPt = [lat, lon]; break; }
      catch (e) { lastErr = e; if (e.status && e.status !== 400) break; }
    }
    if (!f) {
      console.error('TomTom', lastErr);
      status.traffic = { ok: false, at: new Date(), msg: String((lastErr && lastErr.message) || lastErr) + ' (tidak ada ruas jalan di dekat titik)' };
      renderApi(); updateAlerts(); return;
    }
    const ratio = f.currentSpeed / f.freeFlowSpeed;
    traffic = { cur: f.currentSpeed, free: f.freeFlowSpeed, conf: f.confidence, ratio, label: ratio > 0.8 ? 'Lancar' : ratio > 0.5 ? 'Padat' : 'Macet' };
    const co = ((f.coordinates && f.coordinates.coordinate) || []).filter((c) => Number.isFinite(c.longitude) && Number.isFinite(c.latitude) && Math.abs(c.latitude - STATION.lat) < 0.05 && Math.abs(c.longitude - STATION.lon) < 0.05).slice(0, 300);
    if (co.length > 1) {
      segment.polyline.positions = Cesium.Cartesian3.fromDegreesArray(co.flatMap((c) => [c.longitude, c.latitude]));
      segment.polyline.material = Cesium.Color.fromCssColorString(ratio > 0.8 ? '#22c55e' : ratio > 0.5 ? '#facc15' : '#ef4444');
    }
    status.traffic = { ok: true, at: new Date() };
    lastTraffic = Date.now();
    renderApi(); updateAlerts();
  }

  /* ---------- tab Data & peringatan ---------- */
  const clockStr = (d) => (d ? d.toLocaleTimeString('id-ID', { timeZone: TZ }) : '–');
  function renderApi() {
    const tag = (s) => (s.ok == null ? '<span class="tag">…</span>' : s.ok ? '<span class="tag">OK</span>' : '<span class="tag err">GAGAL</span>');
    const c = cur;
    $('#apiCards').innerHTML = `
      <div class="api"><h4>Open-Meteo · Cuaca ${tag(status.weather)}</h4>
        ${c ? `Suhu ${fmt(c.temp, 1)}°C · RH ${fmt(c.rh, 0)}% · Hujan ${fmt(c.pr, 1)} mm<br>Angin ${fmt(c.ws, 1)} m/s dari ${dirName(c.wd)} (${fmt(c.wd, 0)}°)` : 'Belum ada data'}
        <br><span class="muted">Diperbarui ${clockStr(status.weather.at)} · tiap 10 menit</span></div>
      <div class="api"><h4>Open-Meteo · Kualitas udara ${tag(status.weather)}</h4>
        ${c ? `PM2,5 ${fmt(c.pm, 1)} · PM10 ${fmt(c.pm10, 1)} · O₃ ${fmt(c.o3, 0)} µg/m³<br>US AQI ${c.aqi} (${aqiCat(c.aqi)[1]})` : 'Belum ada data'}
        <br><span class="muted">Diperbarui ${clockStr(status.weather.at)} · tiap 10 menit</span></div>
      <div class="api"><h4>TomTom · Lalu lintas ${tag(status.traffic)}</h4>
        ${traffic ? `Kecepatan ${fmt(traffic.cur, 0)} km/j (normal ${fmt(traffic.free, 0)} km/j)<br>Status ${traffic.label} · keyakinan ${fmt(traffic.conf * 100, 0)}%` : (status.traffic.msg || 'Belum ada data')}
        <br><span class="muted">Diperbarui ${clockStr(status.traffic.at)} · tiap 5 menit</span></div>`;
  }
  function updateAlerts() {
    const A = [];
    if (cur) {
      if (cur.aqi >= 101) A.push(`Kualitas udara ${aqiCat(cur.aqi)[1].toLowerCase()} (AQI ${cur.aqi})`);
      if (cur.temp >= 35) A.push(`Suhu tinggi ${fmt(cur.temp, 1)}°C`);
      if (cur.pr >= 5) A.push(`Hujan lebat ${fmt(cur.pr, 1)} mm/jam`);
      if (cur.ws >= 10) A.push(`Angin kencang ${fmt(cur.ws, 1)} m/s`);
    }
    if (traffic && traffic.ratio < 0.5) A.push(`Lalu lintas ${traffic.label.toLowerCase()} (${fmt(traffic.cur, 0)} km/j)`);
    $('#alertN').textContent = A.length;
    $('#btnAlert').className = 'pill ' + (A.length ? 'warn' : 'ok');
    $('#alertList').innerHTML = A.length ? A.map((a) => `<div class="alert">⚠ ${a}</div>`).join('') : '<div class="alert ok">✓ Semua parameter dalam batas normal.</div>';
  }
  $('#btnRefresh').onclick = () => { loadEnv(); loadTraffic(); toast('Memperbarui data…', 1500); };
  $('#btnAlert').onclick = () => { $('#left').classList.remove('collapsed'); openTab('data'); };

  /* =====================================================================
     TOGGLE LAYER
     ===================================================================== */
  function addToggle(group, label, on, apply, { badge, disabled } = {}) {
    const row = document.createElement('label');
    row.className = 'toggle' + (disabled ? ' disabled' : '');
    row.innerHTML = `<span class="sw"><input type="checkbox" ${disabled ? 'disabled' : ''}><i></i></span><span class="tl">${label}</span>${badge ? `<span class="badge">${badge}</span>` : ''}`;
    const cb = $('input', row);
    cb.checked = on && !disabled;
    cb.onchange = () => apply(cb.checked);
    $(group).appendChild(row);
    if (!disabled) apply(cb.checked);
  }
  const P = '#grpProc', D = '#grpDyn';
  addToggle(P, 'Orthophoto', true, (v) => lyr.ortho && (lyr.ortho.show = v), { disabled: !lyr.ortho });
  addToggle(P, 'Hillshade DTM', false, (v) => (lyr.hill.show = v), { disabled: !lyr.hill });
  addToggle(P, 'Terrain 3D (DTM)', !!dtm, (v) => (scene.terrainProvider = v && dtm ? dtm : flat), { disabled: !dtm });
  addToggle(P, 'Bangunan 3D (LOD1/LOD2)', true, (v) => bDS && (bDS.show = v), { badge: B.size || '', disabled: !bDS });
  addToggle(P, 'Kontur', false, (v) => kontur.set(v), { disabled: !kontur });
  addToggle(P, 'nDSM (tinggi objek)', false, (v) => (lyr.ndsm.show = v), { disabled: !lyr.ndsm });
  if (pcTiles) addToggle(P, 'Point cloud 3D', false, (v) => (pcTiles.show = v));
  addToggle(P, 'Lereng curam (slope)', false, (v) => (lyr.slope.show = v), { disabled: !lyr.slope });
  addToggle(P, 'Batas AOI', true, (v) => (aoi.show = v));
  addToggle(D, 'Stasiun virtual &amp; panah angin', true, (v) => { stPoint.show = v; stLabel.show = v; arrow.show = v; });
  addToggle(D, 'Kubah kualitas udara', false, (v) => (dome.show = v));
  addToggle(D, 'Lalu lintas (TomTom)', true, (v) => { segment.show = v; if (trafficTiles) trafficTiles.show = v; });

  /* =====================================================================
     SIMULASI BAYANGAN
     ===================================================================== */
  function setSunHour(h) {
    const d = new Date(Date.now() + 8 * 3600e3);
    const utc = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) + (h - 8) * 3600e3;
    viewer.clock.currentTime = Cesium.JulianDate.fromDate(new Date(utc));
    const hh = Math.floor(h), mm = Math.round((h - hh) * 60);
    $('#shadowHv').textContent = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
  }
  $('#shadowOn').onchange = (e) => {
    const on = e.target.checked;
    viewer.shadows = on; scene.globe.enableLighting = on; scene.globe.shadows = on ? Cesium.ShadowMode.RECEIVE_ONLY : Cesium.ShadowMode.DISABLED;
    if (on) { viewer.shadowMap.maximumDistance = 4000; viewer.shadowMap.softShadows = true; setSunHour(Number($('#shadowH').value)); }
    else viewer.clock.currentTime = Cesium.JulianDate.now();
  };
  $('#shadowH').oninput = (e) => { if ($('#shadowOn').checked) setSunHour(Number(e.target.value)); else $('#shadowHv').textContent = e.target.value; };

  /* =====================================================================
     NAVIGASI: area KIPP, lompat ke, tur
     ===================================================================== */
  const flyToKIPP = (dur = 2.5) => viewer.camera.flyToBoundingSphere(Cesium.BoundingSphere.fromRectangle3D(AOI), {
    duration: dur, offset: new Cesium.HeadingPitchRange(0, Cesium.Math.toRadians(-40), 5500),
  });
  $('#btnHome').onclick = flyToKIPP;

  const landmarks = LANDMARKS.map((n) => [...B.values()].find((b) => norm(b.nama) === norm(n))).filter(Boolean);
  const tallest = [...B.values()].filter((b) => !landmarks.includes(b)).sort((a, b) => b.tinggi - a.tinggi).slice(0, 6);
  const jumpList = [...landmarks, ...tallest];
  $('#jumpMenu').innerHTML = jumpList.map((b) => `<button data-i="${b.i}">${b.nama} <span class="muted">· ${fmt(b.tinggi, 0)} m</span></button>`).join('') || '<div class="note" style="padding:8px">Belum ada bangunan.</div>';
  $('#btnJump').onclick = (e) => { e.stopPropagation(); $('#jumpMenu').classList.toggle('hidden'); };
  document.addEventListener('click', () => $('#jumpMenu').classList.add('hidden'));
  $('#jumpMenu').addEventListener('click', (e) => {
    const bt = e.target.closest('button'); if (!bt) return;
    const b = B.get(Number(bt.dataset.i)); select(b.i); flyToB(b);
  });

  let touring = false;
  async function tour() {
    if (touring) { touring = false; viewer.camera.cancelFlight(); $('#btnTour').textContent = '▶ Tur'; return; }
    const stops = landmarks.length ? landmarks : tallest;
    if (!stops.length) { toast('Belum ada bangunan untuk tur.'); return; }
    touring = true; $('#btnTour').textContent = '⏹ Stop';
    flyToKIPP(2); await new Promise((r) => setTimeout(r, 2300));
    for (const b of stops) {
      if (!touring) break;
      select(b.i);
      const h = await sampleH(b.lon, b.lat);
      const r = Math.max(40, Math.sqrt(b.area) * 0.9);
      await new Promise((res) => viewer.camera.flyToBoundingSphere(
        new Cesium.BoundingSphere(Cesium.Cartesian3.fromDegrees(b.lon, b.lat, h + b.tinggi / 2), r),
        { duration: 3, offset: new Cesium.HeadingPitchRange(Cesium.Math.toRadians(Math.random() * 360), Cesium.Math.toRadians(-30), r * 3.5 + b.tinggi), complete: res, cancel: res }));
      if (!touring) break;
      await new Promise((r2) => setTimeout(r2, 2500));
    }
    if (touring) { touring = false; $('#btnTour').textContent = '▶ Tur'; flyToKIPP(2.5); }
  }
  $('#btnTour').onclick = tour;

  /* =====================================================================
     SCREENSHOT & REKAM VIDEO (hanya area peta)
     ===================================================================== */
  $('#btnShot').onclick = () => {
    viewer.render();
    viewer.canvas.toBlob((b) => { download(b, `kipp-ikn-${Date.now()}.png`); toast('Screenshot disimpan.', 2000); });
  };
  let rec = null, chunks = [];
  $('#btnRec').onclick = () => {
    if (rec && rec.state === 'recording') { rec.stop(); return; }
    if (!window.MediaRecorder) { toast('Browser tidak mendukung perekaman.'); return; }
    const stream = viewer.canvas.captureStream(30);
    const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9') ? 'video/webm;codecs=vp9' : 'video/webm';
    rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 8e6 });
    chunks = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    rec.onstop = () => { download(new Blob(chunks, { type: 'video/webm' }), `demo-kipp-${Date.now()}.webm`); $('#btnRec').classList.remove('rec'); $('#btnRec').textContent = '🎬 Video'; };
    rec.start(); $('#btnRec').classList.add('rec'); $('#btnRec').textContent = '⏺ Berhenti';
    toast('Merekam peta. Klik "Berhenti" untuk menyimpan. Untuk merekam seluruh layar termasuk panel, gunakan Win+Alt+R atau OBS.', 6000);
  };

  /* =====================================================================
     UI UMUM
     ===================================================================== */
  function openTab(t) {
    $$('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
    $$('.pane').forEach((p) => p.classList.toggle('hidden', p.id !== 'pane-' + t));
  }
  $('#tabs').addEventListener('click', (e) => { if (e.target.dataset.tab) openTab(e.target.dataset.tab); });
  $('#colL').onclick = () => { const l = $('#left'); l.classList.toggle('collapsed'); $('#colL').textContent = l.classList.contains('collapsed') ? '›' : '‹'; };
  $('#colR').onclick = () => { const r = $('#right'); r.classList.toggle('collapsed'); $('#colR').textContent = r.classList.contains('collapsed') ? '‹' : '›'; };
  $('#btnHelp').onclick = () => $('#help').classList.remove('hidden');
  $('#helpClose').onclick = () => $('#help').classList.add('hidden');

  setInterval(() => {
    $('#clock').textContent = new Date().toLocaleTimeString('id-ID', { timeZone: TZ });
    const left = Math.max(0, Math.round((lastEnv + WEATHER_EVERY - Date.now()) / 1000));
    if (lastEnv) $('#nextRefresh').textContent = `Pembaruan cuaca berikutnya dalam ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
  }, 1000);

  /* ---------- mulai ---------- */
  flyToKIPP(2.5);
  await Promise.all([loadEnv(), loadTraffic()]);
  setInterval(loadEnv, WEATHER_EVERY);
  setInterval(loadTraffic, TRAFFIC_EVERY);
}

main().catch((e) => { console.error(e); toast('Terjadi error saat memulai aplikasi. Buka Console (F12).', 9000); });