// Agrupa los satélites Starlink por lanzamiento y detecta los "trenes":
// lanzamientos recientes cuyos satélites siguen en órbita baja, avanzando uno
// detrás de otro por la misma órbita antes de subir a su posición final.

// Movimiento medio mínimo (vueltas/día) para considerar que un satélite sigue en
// órbita baja de inserción/elevación. 15.35 rev/día ≈ 410 km de altura.
export const MIN_MEAN_MOTION = 15.35;
// Cantidad mínima de satélites bajos de un mismo lanzamiento para llamarlo "tren".
export const MIN_SATS_IN_TRAIN = 5;
// Solo lanzamientos de los últimos N días (con fecha conocida por el SATCAT).
export const MAX_LAUNCH_AGE_DAYS = 45;
// Sin fecha de lanzamiento, quedarse con los N lanzamientos más recientes.
const FALLBACK_LAUNCHES = 4;
// Ignorar elementos orbitales con más de 10 días de antigüedad.
const MAX_EPOCH_AGE_MS = 10 * 86400e3;
// Máximo de satélites por tren que se propagan en el navegador.
export const MAX_REPRESENTATIVES = 30;

const launchKey = (omm) => {
  const id = String(omm.OBJECT_ID || '');
  const m = /^(\d{4}-\d{3})/.exec(id);
  return m ? m[1] : null;
};

const epochMs = (omm) => {
  const e = String(omm.EPOCH);
  return new Date(e.endsWith('Z') ? e : `${e}Z`).getTime();
};

// Argumento de latitud (posición dentro de la órbita) llevado a un instante común.
const argLatAt = (omm, t) => {
  const days = (t - epochMs(omm)) / 86400e3;
  const u = Number(omm.MEAN_ANOMALY) + Number(omm.ARG_OF_PERICENTER) + Number(omm.MEAN_MOTION) * 360 * days;
  return ((u % 360) + 360) % 360;
};

const altitudeKm = (meanMotion) => {
  const mu = 398600.4418;
  const n = (meanMotion * 2 * Math.PI) / 86400;
  return Math.cbrt(mu / (n * n)) - 6378.137;
};

/**
 * @param {object[]} omms  Lista de elementos OMM (JSON de CelesTrak).
 * @param {Map<string,string>} [launchDates]  Lanzamiento ('AAAA-NNN') -> fecha 'AAAA-MM-DD' (SATCAT).
 * @param {number} [refTime]  Instante de referencia (ms), por defecto ahora.
 * @returns {object[]} Trenes: { launch, launchDate, total, low, altKm, sats: OMM[] }
 */
export function findTrains(omms, launchDates = null, refTime = Date.now()) {
  const groups = new Map();
  for (const o of omms) {
    if (!o || !o.EPOCH || !o.MEAN_MOTION) continue;
    const key = launchKey(o);
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(o);
  }

  let candidates = [];
  for (const [launch, sats] of groups) {
    const low = sats.filter((s) => Number(s.MEAN_MOTION) >= MIN_MEAN_MOTION
      && Math.abs(refTime - epochMs(s)) < MAX_EPOCH_AGE_MS);
    if (low.length < MIN_SATS_IN_TRAIN) continue;
    const launchDate = launchDates ? launchDates.get(launch) || null : null;
    if (launchDates && launchDate) {
      const ageDays = (refTime - new Date(`${launchDate}T00:00:00Z`).getTime()) / 86400e3;
      if (ageDays > MAX_LAUNCH_AGE_DAYS) continue;
    } else if (launchDates && !launchDate && !launch.startsWith(String(new Date(refTime).getUTCFullYear()))) {
      continue; // sin fecha y de otro año: no es reciente
    }
    candidates.push({ launch, launchDate, sats, low });
  }
  candidates.sort((a, b) => b.launch.localeCompare(a.launch));
  if (!launchDates) candidates = candidates.slice(0, FALLBACK_LAUNCHES);

  return candidates.map(({ launch, launchDate, sats, low }) => {
    // Ordenar a lo largo de la órbita y tomar representantes repartidos.
    const ordered = low.map((s) => ({ s, u: argLatAt(s, refTime) })).sort((a, b) => a.u - b.u).map((p) => p.s);
    const step = Math.max(1, ordered.length / MAX_REPRESENTATIVES);
    const reps = [];
    for (let i = 0; i < ordered.length && reps.length < MAX_REPRESENTATIVES; i += step) {
      reps.push(ordered[Math.floor(i)]);
    }
    const meanMM = low.reduce((acc, s) => acc + Number(s.MEAN_MOTION), 0) / low.length;
    return {
      launch,
      launchDate,
      total: sats.length,
      low: low.length,
      altKm: Math.round(altitudeKm(meanMM)),
      sats: reps,
    };
  });
}
