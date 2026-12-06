import { findTrains } from './lib/trains.js';

const $ = (id) => document.getElementById(id);
const els = {
  locText: $('loc-text'), btnLocate: $('btn-locate'), manual: $('manual'), manualForm: $('manual-form'),
  inLat: $('in-lat'), inLon: $('in-lon'), selDays: $('sel-days'), selMinEl: $('sel-minel'), selQuality: $('sel-quality'),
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
function quality(maxEl) {
  if (maxEl >= 40) return '<span class="tag good">Excelente</span>';
  if (maxEl >= 25) return '<span class="tag ok">Buena</span>';
  return '<span class="tag low">Baja</span>';
}

function maxText(s) {
  if (s.maxAt === 'end') return `${el(s.maxEl)} al desaparecer (sigue subiendo, pero entra en la sombra)`;
  if (s.maxAt === 'start') return `${el(s.maxEl)} al aparecer (desde ahí va bajando)`;
  return `${el(s.maxEl)} hacia el ${az(s.maxAz)} · ${fmtTime(s.maxTime, true)}`;
}

function skySvg(s) {
  const R = 64, C = 75;
  const pt = (a, e) => {
    const r = R * (90 - Math.max(0, e)) / 90;
    const rad = (a * Math.PI) / 180;
    return [C + r * Math.sin(rad), C - r * Math.cos(rad)];
  };
  const line = (path) => path.map(([a, e], i) => `${i ? 'L' : 'M'}${pt(a, e).map((v) => v.toFixed(1)).join(',')}`).join(' ');
  // Un tramo por satélite: cada uno se ve solo un rato (luego entra en la sombra de la Tierra),
  // pero juntos muestran por dónde pasa el tren completo.
  const paths = (s.paths && s.paths.length ? s.paths : [s.path]).filter((p) => p && p.length);
  const tracks = paths.map((p) => `<path d="${line(p)}" fill="none" stroke="#7cc4ff" stroke-opacity=".75" stroke-width="2.5" stroke-linecap="round" stroke-dasharray="1 5"/>`).join('');
  const [sx, sy] = pt(s.startAz, s.startEl);
  const [mx, my] = pt(s.maxAz, s.maxEl);
  const [ex, ey] = pt(s.endAz, s.endEl);
  // Flecha en el punto donde desaparece el último satélite, orientada según su movimiento.
  const endPath = s.endPath && s.endPath.length > 1 ? s.endPath : null;
  let arrow = `<circle cx="${ex.toFixed(1)}" cy="${ey.toFixed(1)}" r="3.5" fill="#ff9b7a"/>`;
  if (endPath) {
    const [px, py] = pt(...endPath[endPath.length - 2]);
    const ang = Math.atan2(ey - py, ex - px);
    const tip = (dx, dy) => `${(ex + dx * Math.cos(ang) - dy * Math.sin(ang)).toFixed(1)},${(ey + dx * Math.sin(ang) + dy * Math.cos(ang)).toFixed(1)}`;
    arrow = `<polygon points="${tip(4, 0)} ${tip(-6, -4.5)} ${tip(-6, 4.5)}" fill="#ff9b7a"/>`;
  }
  return `<figure class="sky-fig">
  <svg class="sky" viewBox="0 0 150 150" role="img" aria-label="Mapa del cielo: aparece por el ${DIR_NAMES[cardinal(s.startAz)] || cardinal(s.startAz)} y se va por el ${DIR_NAMES[cardinal(s.endAz)] || cardinal(s.endAz)}">
    <circle cx="${C}" cy="${C}" r="${R}" fill="#0b1230" stroke="rgba(140,165,255,.45)"/>
    <circle cx="${C}" cy="${C}" r="${R * 2 / 3}" fill="none" stroke="rgba(140,165,255,.18)" stroke-dasharray="2 3"/>
    <circle cx="${C}" cy="${C}" r="${R / 3}" fill="none" stroke="rgba(140,165,255,.18)" stroke-dasharray="2 3"/>
    <line x1="${C}" y1="${C - R}" x2="${C}" y2="${C + R}" stroke="rgba(140,165,255,.12)"/>
    <line x1="${C - R}" y1="${C}" x2="${C + R}" y2="${C}" stroke="rgba(140,165,255,.12)"/>
    <text class="ring" x="${C + 2}" y="${C - R * 2 / 3 + 9}">30°</text>
    <text class="ring" x="${C + 2}" y="${C - R / 3 + 9}">60°</text>
    <text class="ring" x="${C + 3}" y="${C - 2}">90°</text>
    <text x="${C}" y="8" text-anchor="middle">N</text><text x="${C}" y="149" text-anchor="middle">S</text>
    <text x="146" y="${C + 4}" text-anchor="end">E</text><text x="3" y="${C + 4}">O</text>
    ${tracks}
    ${s.maxAt === 'mid' || !s.maxAt ? `<circle cx="${mx.toFixed(1)}" cy="${my.toFixed(1)}" r="3.5" fill="#ffd36e"/>` : ''}
    <circle cx="${sx.toFixed(1)}" cy="${sy.toFixed(1)}" r="5" fill="#6fe3a5"/>
    ${arrow}
    ${s.maxAt === 'start' || s.maxAt === 'end' ? `<circle cx="${mx.toFixed(1)}" cy="${my.toFixed(1)}" r="7" fill="none" stroke="#ffd36e" stroke-width="1.5"/>` : ''}
  </svg>
  <figcaption><span class="dot g"></span>aparece <span class="dot y"></span>más alto <span class="dot r"></span>se va</figcaption>
</figure>`;
}

// Aviso cuando cada satélite se ve solo un momento (entra pronto en la sombra de la Tierra).
function shortNote(s) {
  const paths = (s.paths || []).filter((p) => p && p.length);
  if (!paths.length) return '';
  const avgMin = paths.reduce((acc, p) => acc + Math.max(1, p.length - 1), 0) / paths.length;
  if (avgMin > 3) return '';
  const each = avgMin < 1.5 ? 'cerca de 1 minuto' : `unos ${Math.round(avgMin)} minutos`;
  return `<div class="note-short">ℹ️ Cada satélite brilla solo ${each} y se apaga al entrar en la sombra de la Tierra, por eso el dibujo es corto. Durante los ${fmtDur(s.end - s.start)} irán apareciendo uno tras otro por la misma zona del cielo.</div>`;
}

function renderEmpty(msg) {
  els.results.innerHTML = `<div class="panel empty">${escapeHtml(msg)}</div>`;
}

const QUALITY_LABEL = { 25: 'bueno o excelente', 40: 'excelente' };

function render(all) {
  const days = els.selDays.value;
  if (!all.length) {
    setStatus('');
    renderEmpty(`No hay pasos visibles de trenes Starlink desde tu ubicación en los próximos ${days} días. Prueba con más días o una altura mínima menor.`);
    return;
  }
  const minQ = Number(els.selQuality.value) || 0;
  const sightings = minQ ? all.filter((s) => s.maxEl >= minQ) : all;
  if (!sightings.length) {
    setStatus(`${all.length} avistamiento${all.length > 1 ? 's' : ''} en los próximos ${days} días, pero ninguno ${QUALITY_LABEL[minQ]}.`);
    renderEmpty(`Ningún paso ${QUALITY_LABEL[minQ]} en los próximos ${days} días. Cambia el filtro de calidad a “Todas” para ver los ${all.length} disponibles.`);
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
const savedQ = store.get('minQuality');
if (savedQ != null && [...els.selQuality.options].some((o) => o.value === String(savedQ))) els.selQuality.value = String(savedQ);
els.selQuality.addEventListener('change', () => {
  store.set('minQuality', els.selQuality.value);
  if (lastSightings) render(lastSightings);
});

locate();
