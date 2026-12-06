// Cálculo de avistamientos visibles de los trenes Starlink para un observador.
import {
  json2satrec, propagate, gstime, eciToEcf, ecfToLookAngles, sunPos, shadowFraction, jday,
} from '../vendor/satellite.min.js';

const DEG = 180 / Math.PI;
const RAD = Math.PI / 180;
const AU_KM = 149597870.7;
const STEP_S = 60;              // paso de búsqueda gruesa
const SUN_MAX_ALT = -6;         // el observador debe estar al menos en crepúsculo civil
const MERGE_GAP_MS = 6 * 60e3;  // satélites del mismo tren separados < 6 min = un solo avistamiento
const MAX_SIGHTING_MS = 20 * 60e3; // pero cada avistamiento abarca como máximo 20 min

function sunAt(date, observer, gmst) {
  const { rsun } = sunPos(jday(date));
  const sunEciKm = { x: rsun.x * AU_KM, y: rsun.y * AU_KM, z: rsun.z * AU_KM };
  const alt = ecfToLookAngles(observer, eciToEcf(sunEciKm, gmst)).elevation * DEG;
  return { rsun, alt };
}

/** Estado de un satélite en un instante, o null si no se puede propagar. */
function stateAt(satrec, date, observer, minEl, sunCache) {
  const gmst = gstime(date);
  // Primero el Sol: si es de día para el observador, no hace falta propagar.
  const key = date.getTime();
  let sun = sunCache && sunCache.get(key);
  if (!sun) {
    sun = sunAt(date, observer, gmst);
    if (sunCache) sunCache.set(key, sun);
  }
  if (sun.alt > SUN_MAX_ALT) return { visible: false, daylight: true };
  const pv = propagate(satrec, date);
  if (!pv || !pv.position || Number.isNaN(pv.position.x)) return null;
  const look = ecfToLookAngles(observer, eciToEcf(pv.position, gmst));
  const el = look.elevation * DEG;
  const az = ((look.azimuth * DEG) % 360 + 360) % 360;
  if (el < minEl) return { el, az, visible: false };
  const lit = shadowFraction(sun.rsun, pv.position) < 0.5;
  return { el, az, visible: lit, sunAlt: sun.alt };
}

/** Busca por bisección el instante (±1 s) en que cambia la visibilidad entre t0 y t1. */
function refine(satrec, t0, t1, wantVisibleAtT1, observer, minEl) {
  let a = t0, b = t1;
  while (b - a > 1000) {
    const m = Math.round((a + b) / 2);
    const s = stateAt(satrec, new Date(m), observer, minEl, null);
    const vis = !!(s && s.visible);
    if (vis === wantVisibleAtT1) b = m; else a = m;
  }
  return b;
}

function satPasses(satrec, observer, startMs, endMs, minEl, sunCache) {
  const passes = [];
  let cur = null;
  let prevT = startMs;
  let prevVis = false;
  for (let t = startMs; t <= endMs; t += STEP_S * 1000) {
    const s = stateAt(satrec, new Date(t), observer, minEl, sunCache);
    const vis = !!(s && s.visible);
    if (vis && !prevVis) {
      const t0 = t === startMs ? t : refine(satrec, prevT, t, true, observer, minEl);
      const s0 = stateAt(satrec, new Date(t0), observer, minEl, null) || s;
      cur = { start: t0, startAz: s0.az, startEl: s0.el, maxEl: s0.el, maxAz: s0.az, maxTime: t0, path: [[s0.az, s0.el]] };
    }
    if (vis && cur) {
      cur.path.push([s.az, s.el]);
      if (s.el > cur.maxEl) { cur.maxEl = s.el; cur.maxAz = s.az; cur.maxTime = t; }
    }
    if (!vis && prevVis && cur) {
      const t1 = refine(satrec, prevT, t, false, observer, minEl);
      const s1 = stateAt(satrec, new Date(t1 - 1000), observer, minEl, null);
      cur.end = t1;
      if (s1) {
        cur.endAz = s1.az; cur.endEl = s1.el; cur.path.push([s1.az, s1.el]);
        // Si el satélite seguía subiendo al entrar en la sombra, el punto más alto visible es donde se apaga.
        if (s1.el >= cur.maxEl) { cur.maxEl = s1.el; cur.maxAz = s1.az; cur.maxTime = t1; }
      }
      passes.push(cur);
      cur = null;
    }
    prevVis = vis;
    prevT = t;
  }
  if (cur) {
    const last = cur.path[cur.path.length - 1];
    cur.end = prevT; cur.endAz = last[0]; cur.endEl = last[1];
    passes.push(cur);
  }
  return passes;
}

/**
 * @param {object[]} trains  Salida de findTrains().
 * @param {{lat:number, lon:number, heightM?:number}} loc  Ubicación en grados.
 * @param {{days?:number, minEl?:number, now?:number, onProgress?:Function}} opts
 * @returns {object[]} Avistamientos ordenados por hora de inicio.
 */
export function predictSightings(trains, loc, opts = {}) {
  const days = opts.days ?? 7;
  const minEl = opts.minEl ?? 10;
  const startMs = Math.floor((opts.now ?? Date.now()) / 60000) * 60000;
  const endMs = startMs + days * 86400e3;
  const observer = { latitude: loc.lat * RAD, longitude: loc.lon * RAD, height: (loc.heightM || 0) / 1000 };
  const sunCache = new Map();
  const sightings = [];
  const totalSats = trains.reduce((n, tr) => n + tr.sats.length, 0) || 1;
  let done = 0;

  for (const train of trains) {
    const all = [];
    for (const omm of train.sats) {
      let satrec;
      try { satrec = json2satrec(omm); } catch { done++; continue; }
      for (const p of satPasses(satrec, observer, startMs, endMs, minEl, sunCache)) {
        all.push({ ...p, name: omm.OBJECT_NAME });
      }
      done++;
      if (opts.onProgress) opts.onProgress(done / totalSats);
    }
    all.sort((a, b) => a.start - b.start);

    // Agrupar los pasos de los satélites del mismo tren en un solo avistamiento.
    let group = null;
    const flush = () => {
      if (!group) return;
      const first = group.passes[0];
      const best = group.passes.reduce((a, b) => (b.maxEl > a.maxEl ? b : a));
      const lastEnd = group.passes.reduce((a, b) => (b.end > a.end ? b : a));
      const share = new Set(group.passes.map((p) => p.name)).size / train.sats.length;
      sightings.push({
        launch: train.launchDate ? `${train.launch} del ${train.launchDate.split('-').reverse().join('-')}` : train.launch,
        trainSize: train.low,
        altKm: train.altKm,
        visibleSats: Math.min(train.low, Math.max(1, Math.round(share * train.low))),
        start: first.start,
        startAz: first.startAz,
        startEl: first.startEl,
        maxTime: best.maxTime,
        maxEl: best.maxEl,
        maxAz: best.maxAz,
        // Dónde queda el punto más alto: al aparecer, al desaparecer o entre medio.
        maxAt: best === first && best.maxTime === first.start ? 'start'
          : best === lastEnd && best.maxTime === lastEnd.end ? 'end' : 'mid',
        end: lastEnd.end,
        endAz: lastEnd.endAz,
        endEl: lastEnd.endEl,
        // Tramo visible de cada satélite del grupo: juntos muestran la zona del cielo que recorre el tren.
        paths: group.passes.map((p) => p.path),
        endPath: lastEnd.path,
        path: first.path,
      });
      group = null;
    };
    for (const p of all) {
      if (group && p.start <= group.end + MERGE_GAP_MS && p.start - group.start <= MAX_SIGHTING_MS) {
        group.passes.push(p);
        group.end = Math.max(group.end, p.end);
      } else {
        flush();
        group = { passes: [p], start: p.start, end: p.end };
      }
    }
    flush();
  }
  sightings.sort((a, b) => a.start - b.start);
  return sightings;
}
