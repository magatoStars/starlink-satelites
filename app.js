import { findTrains } from './lib/trains.js';

const $ = (id) => document.getElementById(id);
const els = {
  locText: $('loc-text'), btnLocate: $('btn-locate'), manual: $('manual'), manualForm: $('manual-form'),
  inLat: $('in-lat'), inLon: $('in-lon'), selDays: $('sel-days'), selMinEl: $('sel-minel'), qualityBox: $('quality-filter'),
  status: $('status'), progress: $('progress'), results: $('results'), dataInfo: $('data-info'),
};

const CELESTRAK_GP = 'https://celestrak.org/NORAD/elements/gp.php?GROUP=starlink&FORMAT=json';
const STALE_MS = 36 * 3600e3;
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* sin almacenamiento */ } },
};

let trains = null;
let lastSightings = null;

// Guía: abierta la primera vez, luego se recuerda si el usuario la cerró.
const guide = document.getElementById('guide');
if (guide) {
  guide.open = store.get('guideClosed') !== true;
  guide.addEventListener('toggle', () => store.set('guideClosed', !guide.open));
}
let loc = null;
let worker = null;

// ---------- utilidades de formato ----------
const DIRS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSO', 'SO', 'OSO', 'O', 'ONO', 'NO', 'NNO'];
const DIR_NAMES = { N: 'Norte', S: 'Sur', E: 'Este', O: 'Oeste' };
const cardinal = (az) => DIRS[Math.round(az / 22.5) % 16];
const az = (deg) => `${Math.round(deg)}° ${cardinal(deg)}`;
const el = (deg) => `${Math.round(deg)}°`;
const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
const fmtTime = (ms, sec = false) => new Date(ms).toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', ...(sec ? { second: '2-digit' } : {}) });
const dayKey = (ms) => new Date(ms).toLocaleDateString('en-CA');
function dayLabel(ms) {
  const k = dayKey(ms);
  const today = dayKey(Date.now());
  const tomorrow = dayKey(Date.now() + 86400e3);
  const long = new Date(ms).toLocaleDateString('es-CL', { weekday: 'long', day: 'numeric', month: 'long' });
  if (k === today) return `Hoy · ${long}`;
  if (k === tomorrow) return `Mañana · ${long}`;
  return long;
}
const fmtDur = (ms) => {
  const s = Math.round(ms / 1000);
  return s >= 60 ? `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s` : `${s} s`;
};
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function setStatus(msg, isError = false) {
  els.status.textContent = msg;
  els.status.classList.toggle('error', isError);
}

// ---------- datos orbitales ----------
async function loadTrains() {
  let data = null;
  try {
    const res = await fetch(`data/trains.json?t=${Math.floor(Date.now() / 600000)}`, { cache: 'no-store' });
    if (res.ok) data = await res.json();
  } catch { /* se intenta la fuente directa */ }

  const fresh = data && data.generated && Date.now() - new Date(data.generated).getTime() < STALE_MS;
  if (!fresh) {
    try {
      const res = await fetch(CELESTRAK_GP);
      if (res.ok) {
        const omms = await res.json();
        data = { generated: new Date().toISOString(), sources: ['CelesTrak GP (directo)'], trains: findTrains(omms) };
      }
    } catch { /* se usa lo que haya */ }
  }
  if (!data || !Array.isArray(data.trains)) throw new Error('No se pudieron obtener los datos orbitales. Intenta más tarde.');

  const when = data.generated ? new Date(data.generated).toLocaleString('es-CL') : 'desconocida';
  const list = data.trains.map((t) => `${t.launch} (${t.low} satélites a ~${t.altKm} km)`).join(', ');
  els.dataInfo.textContent = `Órbitas actualizadas: ${when}. Satélites en seguimiento: ${list || 'ninguno por ahora'}.`;
  return data.trains;
}

// ---------- ubicación ----------
function showLoc(l, origin) {
  const acc = l.accuracy ? ` (±${l.accuracy >= 1000 ? `${(l.accuracy / 1000).toFixed(1)} km` : `${Math.round(l.accuracy)} m`})` : '';
  els.locText.textContent = `${l.lat.toFixed(4)}°, ${l.lon.toFixed(4)}°${acc}${origin ? ` · ${origin}` : ''}`;
  updateMap(l);
}

// ---------- mapa (Leaflet + OpenStreetMap) ----------
let map = null;
let marker = null;
let accCircle = null;

function updateMap(l) {
  if (typeof L === 'undefined') return; // sin conexión al CDN del mapa: se omite
  const box = document.getElementById('map');
  box.hidden = false;
  document.getElementById('map-hint').hidden = false;
  const ll = [l.lat, l.lon];
  if (!map) {
    map = L.map(box, { scrollWheelZoom: false }).setView(ll, 13);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(map);
    marker = L.marker(ll, { draggable: true, title: 'Tu ubicación' }).addTo(map);
    const moveTo = (p) => {
      loc = { lat: p.lat, lon: ((p.lng + 540) % 360) - 180, heightM: 0 };
      store.set('loc', loc);
      showLoc(loc, 'ajustada en el mapa');
      run();
    };
    marker.on('dragend', () => moveTo(marker.getLatLng()));
    map.on('click', (e) => moveTo(e.latlng));
  } else {
    marker.setLatLng(ll);
    map.setView(ll, map.getZoom());
  }
  if (accCircle) { accCircle.remove(); accCircle = null; }
  if (l.accuracy) {
    accCircle = L.circle(ll, { radius: l.accuracy, color: '#3a7bff', weight: 1, fillOpacity: 0.12 }).addTo(map);
    if (l.accuracy > 500) map.fitBounds(accCircle.getBounds(), { maxZoom: 15 });
  }
  setTimeout(() => map.invalidateSize(), 0);
}

function locate() {
  if (!('geolocation' in navigator)) {
    setStatus('Tu navegador no permite obtener la ubicación. Ingresa las coordenadas a mano.', true);
    els.manual.open = true;
    return;
  }
  els.locText.textContent = 'Detectando…';
  setStatus('Pidiendo permiso de ubicación…');
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      loc = { lat: pos.coords.latitude, lon: pos.coords.longitude, heightM: pos.coords.altitude || 0, accuracy: pos.coords.accuracy };
      store.set('loc', loc);
      showLoc(loc, 'GPS');
      run();
    },
    (err) => {
      const saved = store.get('loc');
      const why = err.code === 1
        ? 'No diste permiso de ubicación. Actívalo en la configuración del navegador o ingresa las coordenadas a mano.'
        : 'No se pudo obtener tu ubicación. Ingresa las coordenadas a mano.';
      if (saved) {
        loc = saved;
        showLoc(loc, 'última usada');
        setStatus(`${why} Usando tu última ubicación.`, true);
        run();
      } else {
        els.locText.textContent = 'Sin ubicación';
        setStatus(why, true);
        els.manual.open = true;
      }
    },
    { enableHighAccuracy: false, timeout: 15000, maximumAge: 10 * 60e3 },
  );
}

// ---------- cálculo ----------
async function run() {
  if (!loc) return;
  try {
    if (!trains) {
      setStatus('Descargando órbitas de Starlink…');
      trains = await loadTrains();
    }
  } catch (e) {
    setStatus(e.message, true);
    return;
  }
  if (trains.length === 0) {
    renderEmpty('Ahora mismo no hay trenes Starlink recién lanzados en órbita baja. Vuelve a revisar después del próximo lanzamiento: el tren se ve mejor los primeros días.');
    setStatus('');
    return;
  }

  if (worker) worker.terminate();
  worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  els.progress.hidden = false;
  els.progress.firstElementChild.style.width = '0%';
  setStatus('Calculando pasos visibles…');
  worker.onmessage = (e) => {
    const m = e.data;
    if (m.type === 'progress') els.progress.firstElementChild.style.width = `${Math.round(m.value * 100)}%`;
    if (m.type === 'done') {
      els.progress.hidden = true;
      lastSightings = m.sightings;
      render(m.sightings);
      worker.terminate(); worker = null;
    }
    if (m.type === 'error') {
      els.progress.hidden = true;
      setStatus(`Error en el cálculo: ${m.message}`, true);
    }
  };
  worker.onerror = (e) => {
    els.progress.hidden = true;
    setStatus(`Error en el cálculo: ${e.message || 'el navegador no soportó el cálculo en segundo plano'}`, true);
  };
  worker.postMessage({ trains, loc, days: Number(els.selDays.value), minEl: Number(els.selMinEl.value) });
}

// ---------- vista ----------
const QUALITY_NAMES = { good: 'Excelente', ok: 'Buena', low: 'Baja' };
const qualityLevel = (maxEl) => (maxEl >= 40 ? 'good' : maxEl >= 25 ? 'ok' : 'low');
function quality(maxEl) {
  const q = qualityLevel(maxEl);
  return `<span class="tag ${q}">${QUALITY_NAMES[q]}</span>`;
}

function maxText(s) {
  if (s.maxAt === 'end') return `${el(s.maxEl)} al desaparecer (sigue subiendo, pero entra en la sombra)`;
  if (s.maxAt === 'start') return `${el(s.maxEl)} al aparecer (desde ahí va bajando)`;
  return `${el(s.maxEl)} hacia el ${az(s.maxAz)} · ${fmtTime(s.maxTime, true)}`;
}

// Vista de frente: lo que verías parado mirando hacia esa parte del cielo.
// Abajo el suelo con las direcciones, la línea donde empieza el cielo es el horizonte,
// y la altura se marca en grados sobre el horizonte.
const DIR8 = ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'];
const DIR8_NAMES = ['Norte', 'Noreste', 'Este', 'Sureste', 'Sur', 'Suroeste', 'Oeste', 'Noroeste'];
const dir8Name = (a) => DIR8_NAMES[Math.round((((a % 360) + 360) % 360) / 45) % 8];
const wrap180 = (d) => ((d % 360) + 540) % 360 - 180;

// Arco más corto de azimut que cubre todos los puntos del paso.
function azWindow(points) {
  const azs = points.map(([a]) => ((a % 360) + 360) % 360).sort((x, y) => x - y);
  if (!azs.length) return { center: 180, span: 0 };
  let gap = 360 - azs[azs.length - 1] + azs[0], from = azs[0];
  for (let i = 1; i < azs.length; i++) {
    if (azs[i] - azs[i - 1] > gap) { gap = azs[i] - azs[i - 1]; from = azs[i]; }
  }
  const span = 360 - gap;
  return { center: (from + span / 2) % 360, span };
}

// Trayectoria promedio del tren: cada tramo se reparte en N puntos a lo largo de su recorrido
// y se promedian como direcciones en el cielo (así no hay problemas al cruzar el Norte o pasar sobre la cabeza).
const RAD = Math.PI / 180;
const toVec = ([a, e]) => [Math.cos(e * RAD) * Math.sin(a * RAD), Math.cos(e * RAD) * Math.cos(a * RAD), Math.sin(e * RAD)];
const toAzEl = ([x, y, z]) => {
  const n = Math.hypot(x, y, z) || 1;
  return [((Math.atan2(x, y) / RAD) + 360) % 360, Math.asin(Math.max(-1, Math.min(1, z / n))) / RAD];
};
function resample(path, N) {
  const v = path.map(toVec);
  const cum = [0];
  for (let i = 1; i < v.length; i++) {
    const dot = v[i - 1][0] * v[i][0] + v[i - 1][1] * v[i][1] + v[i - 1][2] * v[i][2];
    cum.push(cum[i - 1] + Math.acos(Math.max(-1, Math.min(1, dot))));
  }
  const total = cum[cum.length - 1];
  const out = [];
  for (let k = 0; k < N; k++) {
    const t = (total * k) / (N - 1);
    let i = 1;
    while (i < cum.length - 1 && cum[i] < t) i++;
    const span = cum[i] - cum[i - 1] || 1;
    const u = Math.max(0, Math.min(1, (t - cum[i - 1]) / span));
    out.push([0, 1, 2].map((j) => v[i - 1][j] + (v[i][j] - v[i - 1][j]) * u));
  }
  return out;
}
function meanTrack(s, N = 30) {
  let paths = (s.paths && s.paths.length ? s.paths : [s.path]).filter((p) => p && p.length > 1);
  if (!paths.length) paths = [[[s.startAz, s.startEl], [s.maxAz, s.maxEl], [s.endAz, s.endEl]]];
  const rs = paths.map((p) => resample(p, N));
  return Array.from({ length: N }, (_, k) => toAzEl([0, 1, 2].map((j) => rs.reduce((acc, r) => acc + r[k][j], 0) / rs.length)));
}

function skySvg(s) {
  const W = 320, SKY_TOP = 14, HOR = 150, H = 196;
  // Una sola línea: el recorrido promedio de los satélites del tren.
  const track = meanTrack(s);
  const first = track[0], last = track[track.length - 1];
  let hi = 0;
  track.forEach(([, e], i) => { if (e > track[hi][1]) hi = i; });
  const top = track[hi];
  const pts = track;
  // Los puntos casi sobre la cabeza cambian mucho de azimut sin moverse en el cielo: no ensanchan la vista.
  let win = azWindow(pts.filter(([, e]) => e < 75));
  let field = win.span + 60 >= 300 ? 360 : Math.max(140, win.span + 60);
  // Paso alto que cruza el cielo: se muestra la mitad hacia donde aparece y se avisa hacia dónde darse vuelta.
  // Solo si el arco completo no cabe sin dar la vuelta entera.
  const overhead = top[1] >= 60 && win.span + 60 >= 300;
  if (overhead) { win = { center: first[0], span: 180 }; field = 180; }
  const topEl = top[1] >= 60 ? 90 : Math.max(40, Math.ceil((top[1] + 12) / 10) * 10);
  const inView = (a) => field === 360 || Math.abs(wrap180(a - win.center)) <= field / 2 - 6;
  const X = (a) => W / 2 + (wrap180(a - win.center) / field) * W;
  // Cerca de la cabeza (≥75°) el azimut gira rápido: se mantiene el punto dentro del dibujo.
  const XE = (a, e) => (e >= 75 && !overhead ? Math.max(6, Math.min(W - 6, X(a))) : X(a));
  const Y = (e) => HOR - (Math.max(0, Math.min(topEl, e)) / topEl) * (HOR - SKY_TOP);
  const f = (v) => v.toFixed(1);

  // Recorrido (se corta la línea si da la vuelta por el borde en la vista de 360°).
  let d = '', prev = null;
  for (const [az, e] of track) {
    const x = XE(az, e), y = Y(e);
    d += `${prev === null || Math.abs(x - prev) > W / 2 ? 'M' : 'L'}${f(x)},${f(y)} `;
    prev = x;
  }
  const tracks = `<path d="${d}" fill="none" stroke="#9fd4ff" stroke-width="3.4" stroke-linecap="round" stroke-dasharray="0.1 7"/>`;

  // Líneas de altura en grados.
  const step = topEl <= 50 ? 10 : 20;
  let grid = '';
  for (let e = step; e < topEl; e += step) {
    grid += `<line x1="0" x2="${W}" y1="${f(Y(e))}" y2="${f(Y(e))}" class="pv-grid"/>`
      + `<text x="4" y="${f(Y(e) - 3)}" class="pv-lab">${e}°</text>`;
  }
  if (topEl === 90) grid += `<text x="${W / 2}" y="${SKY_TOP + 10}" text-anchor="middle" class="pv-lab">↑ 90° · sobre tu cabeza ↑</text>`;

  // Direcciones sobre el horizonte.
  let dirs = '';
  for (let i = 0; i < 8; i++) {
    const a = i * 45;
    if (field < 360 && Math.abs(wrap180(a - win.center)) > field / 2 - 4) continue;
    const x = X(a);
    if (x < 8 || x > W - 8) continue;
    dirs += `<line x1="${f(x)}" x2="${f(x)}" y1="${HOR}" y2="${HOR + 6}" class="pv-tick"/>`
      + `<text x="${f(x)}" y="${HOR + 20}" text-anchor="middle" class="pv-dir${i % 2 ? '' : ' main'}">${DIR8[i]}</text>`;
  }

  // Suelo con lomas y algunos árboles (siempre igual para que no distraiga).
  let ground = `M0,${H} L0,${HOR}`;
  for (let x = 0; x <= W; x += 8) ground += ` L${x},${f(HOR + 2 + 2.2 * Math.sin(x / 23) + 1.4 * Math.sin(x / 9 + 1))}`;
  ground += ` L${W},${H} Z`;
  const trees = [18, 61, 247, 296].map((x, i) => {
    const h = 9 + (i % 2) * 4;
    return `<path d="M${x - 4},${HOR + 3} L${x},${HOR + 3 - h} L${x + 4},${HOR + 3} Z" class="pv-tree"/>`;
  }).join('');

  // Marcadores sobre la línea promedio: inicio, punto más alto y final (flecha según el sentido del movimiento).
  const sx = XE(...first), sy = Y(first[1]), mx = XE(...top), my = Y(top[1]), ex = XE(...last), ey = Y(last[1]);
  const [pa, pe] = track[track.length - 3];
  let px = XE(pa, pe);
  if (Math.abs(px - ex) > W / 2) px = ex - Math.sign(ex - px);
  const ang = Math.atan2(ey - Y(pe), ex - px);
  const tip = (dx, dy) => `${f(ex + dx * Math.cos(ang) - dy * Math.sin(ang))},${f(ey + dx * Math.sin(ang) + dy * Math.cos(ang))}`;
  const arrow = inView(last[0]) ? `<polygon points="${tip(6, 0)} ${tip(-6, -5)} ${tip(-6, 5)}" fill="#ff9b7a" stroke="#0b1230" stroke-width=".8"/>` : '';
  const atEdge = hi === 0 || hi === track.length - 1;
  const maxMark = !inView(top[0]) ? '' : atEdge
    ? `<circle cx="${f(mx)}" cy="${f(my)}" r="9" fill="none" stroke="#ffd36e" stroke-width="1.8"/>`
    : `<circle cx="${f(mx)}" cy="${f(my)}" r="4.5" fill="#ffd36e" stroke="#0b1230" stroke-width=".8"/>`;

  const facing = dir8Name(win.center);
  const id = `g${Math.round(s.start / 1000) % 1e7}`;
  return `<figure class="sky-fig">
  <div class="pv-title">👀 Así lo verías mirando hacia el <b>${facing}</b></div>
  <svg class="sky" viewBox="0 0 ${W} ${H}" role="img" aria-label="Vista del cielo mirando hacia el ${facing}: aparece por el ${dir8Name(first[0])} a ${el(first[1])} de altura y se va por el ${dir8Name(last[0])}">
    <defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#070d26"/><stop offset=".75" stop-color="#14204a"/><stop offset="1" stop-color="#2a3a6e"/>
    </linearGradient></defs>
    <rect x="0" y="0" width="${W}" height="${HOR + 4}" fill="url(#${id})"/>
    <clipPath id="${id}c"><rect x="0" y="0" width="${W}" height="${HOR}"/></clipPath>
    ${grid}
    <g clip-path="url(#${id}c)">${tracks}</g>
    <path d="${ground}" class="pv-ground"/>${trees}
    <line x1="0" x2="${W}" y1="${HOR}" y2="${HOR}" class="pv-horizon"/>
    <text x="${W - 4}" y="${H - 6}" text-anchor="end" class="pv-lab">línea clara = horizonte</text>
    ${dirs}
    ${maxMark}
    <circle cx="${f(sx)}" cy="${f(sy)}" r="5.5" fill="#6fe3a5" stroke="#0b1230" stroke-width=".8"/>
    ${arrow}
  </svg>
  <figcaption><span><span class="dot g"></span>aparece ${fmtTime(s.start)}</span> ${maxMark ? '<span><span class="dot y"></span>más alto</span> ' : ''}${arrow ? `<span><span class="dot r"></span>se va ${fmtTime(s.end)}</span>` : ''}</figcaption>
  ${overhead && !arrow ? `<div class="pv-note">↪️ Sube hasta pasar casi sobre tu cabeza${top[1] >= 80 ? '' : ` (${el(top[1])})`}. Luego date vuelta: se va hacia el <b>${dir8Name(last[0])}</b>, a ${el(last[1])} de altura.</div>` : ''}
</figure>`;
}

// Ejemplo de la guía, dibujado con la misma función que los resultados.
function renderGuideExample() {
  const box = document.getElementById('guide-sky');
  if (!box) return;
  const t0 = new Date(); t0.setHours(21, 40, 0, 0);
  const ex = {
    start: t0.getTime(), end: t0.getTime() + 4 * 60e3, maxAt: 'mid',
    startAz: 228, startEl: 10, maxAz: 165, maxEl: 42, endAz: 112, endEl: 24,
    paths: [[[230, 10], [212, 25], [188, 38], [160, 42]], [[226, 14], [206, 29], [180, 40], [150, 41], [128, 33]], [[220, 19], [198, 34], [170, 42], [140, 39], [115, 27]]],
  };
  box.innerHTML = skySvg(ex);
}
renderGuideExample();

// Aviso cuando cada satélite se ve solo un momento (entra pronto en la sombra de la Tierra).
function shortNote(s) {
  const paths = (s.paths || []).filter((p) => p && p.length);
  if (!paths.length) return '';
  const avgMin = paths.reduce((acc, p) => acc + Math.max(1, p.length - 1), 0) / paths.length;
  if (avgMin > 3) return '';
  const each = avgMin < 1.5 ? 'cerca de 1 minuto' : `unos ${Math.round(avgMin)} minutos`;
  return `<div class="note-short">ℹ️ Cada satélite brilla solo ${each} y se apaga al entrar en la sombra de la Tierra. La línea muestra el recorrido promedio: durante los ${fmtDur(s.end - s.start)} irán pasando uno tras otro por esa misma zona del cielo.</div>`;
}

function renderEmpty(msg) {
  els.results.innerHTML = `<div class="panel empty">${escapeHtml(msg)}</div>`;
}

// Calidades marcadas en el filtro (Baja, Buena, Excelente).
const selectedQualities = () => [...els.qualityBox.querySelectorAll('input:checked')].map((i) => i.value);

function render(all) {
  const days = els.selDays.value;
  if (!all.length) {
    setStatus('');
    renderEmpty(`No hay pasos visibles de trenes Starlink desde tu ubicación en los próximos ${days} días. Prueba con más días o una altura mínima menor.`);
    return;
  }
  const chosen = selectedQualities();
  const sightings = all.filter((s) => chosen.includes(qualityLevel(s.maxEl)));
  if (!sightings.length) {
    const names = chosen.map((q) => QUALITY_NAMES[q].toLowerCase());
    const which = names.length > 1 ? `${names.slice(0, -1).join(', ')} o ${names[names.length - 1]}` : names[0];
    setStatus(`${all.length} avistamiento${all.length > 1 ? 's' : ''} en los próximos ${days} días, pero ninguno con la calidad elegida.`);
    renderEmpty(chosen.length
      ? `Ningún paso de calidad ${which} en los próximos ${days} días. Marca otra calidad en el filtro para ver los ${all.length} disponibles.`
      : `No hay ninguna calidad marcada. Marca Baja, Buena o Excelente en el filtro para ver los ${all.length} pasos disponibles.`);
    return;
  }
  const hidden = all.length - sightings.length;
  setStatus(`${sightings.length} avistamiento${sightings.length > 1 ? 's' : ''} en los próximos ${days} días${hidden ? ` (${hidden} oculto${hidden > 1 ? 's' : ''} por el filtro de calidad)` : ''} · horas en ${tz}.`);
  let html = '';
  let lastDay = '';
  for (const s of sightings) {
    const k = dayKey(s.start);
    if (k !== lastDay) { html += `<h3 class="day">${escapeHtml(dayLabel(s.start))}</h3>`; lastDay = k; }
    html += `<article class="card">
      <div>
        <div class="time">${fmtTime(s.start)} <small>hrs</small>${quality(s.maxEl)}</div>
        <ul class="facts">
          <li><span class="k">🟢 Aparece</span><span class="v">${fmtTime(s.start, true)} · mira al ${az(s.startAz)}, a ${el(s.startEl)} de altura</span></li>
          <li><span class="k">⬆️ Punto más alto</span><span class="v">${maxText(s)}</span></li>
          <li><span class="k">🔴 Desaparece</span><span class="v">${fmtTime(s.end, true)} · ${az(s.endAz)}, a ${el(s.endEl)}</span></li>
          <li><span class="k">⏱️ Duración</span><span class="v">${fmtDur(s.end - s.start)}</span></li>
        </ul>
        ${shortNote(s)}
        <div class="meta">Lanzamiento ${escapeHtml(s.launch)} · ~${s.visibleSats} de ${s.trainSize} satélites en fila · órbita ~${s.altKm} km</div>
      </div>
      ${skySvg(s)}
    </article>`;
  }
  els.results.innerHTML = html;
}

// ---------- eventos ----------
els.btnLocate.addEventListener('click', locate);
els.manualForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const lat = Number(els.inLat.value), lon = Number(els.inLon.value);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    setStatus('Coordenadas inválidas.', true);
    return;
  }
  loc = { lat, lon, heightM: 0 };
  store.set('loc', loc);
  showLoc(loc, 'manual');
  run();
});
els.selDays.addEventListener('change', run);
els.selMinEl.addEventListener('change', run);
// El filtro de calidad no recalcula: solo vuelve a mostrar lo ya calculado.
let savedQ = store.get('qualities');
if (!Array.isArray(savedQ)) {
  // Compatibilidad con el selector anterior (altura mínima de calidad).
  const old = Number(store.get('minQuality'));
  savedQ = old >= 40 ? ['good'] : old >= 25 ? ['ok', 'good'] : null;
}
if (savedQ) els.qualityBox.querySelectorAll('input').forEach((i) => { i.checked = savedQ.includes(i.value); });
els.qualityBox.addEventListener('change', () => {
  store.set('qualities', selectedQualities());
  if (lastSightings) render(lastSightings);
});

locate();
