// Agrupa los satélites Starlink por lanzamiento y detecta los "trenes":
// lanzamientos recientes cuyos satélites siguen en órbita baja (antes de subir
// a su órbita operativa), que es cuando se ven como una fila de puntos brillantes.

// Movimiento medio mínimo (vueltas/día) para considerar que un satélite aún está
// en órbita baja de inserción/elevación. 15.35 rev/día ≈ 410 km de altura.
export const MIN_MEAN_MOTION = 15.35;
// Cantidad mínima de satélites bajos de un mismo lanzamiento para llamarlo "tren".
export const MIN_SATS_IN_TRAIN = 5;
// Máximo de satélites representativos por tren que se propagan en el navegador.
export const MAX_REPRESENTATIVES = 12;

const launchKey = (omm) => {
  const id = String(omm.OBJECT_ID || '');
  const m = /^(\d{4}-\d{3})/.exec(id);
  return m ? m[1] : null;
};

const argLat = (omm) =>
  (((Number(omm.MEAN_ANOMALY) + Number(omm.ARG_OF_PERICENTER)) % 360) + 360) % 360;

const altitudeKm = (meanMotion) => {
  const mu = 398600.4418;
  const n = (meanMotion * 2 * Math.PI) / 86400;
  return Math.cbrt(mu / (n * n)) - 6378.137;
};

/**
 * @param {object[]} omms  Lista de elementos OMM (JSON de CelesTrak).
 * @returns {object[]} Trenes: { launch, total, low, altKm, sats: OMM[] }
 */
export function findTrains(omms) {
  const groups = new Map();
  for (const o of omms) {
    if (!o || !o.EPOCH || !o.MEAN_MOTION) continue;
    const key = launchKey(o);
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(o);
  }

  const trains = [];
  for (const [launch, sats] of groups) {
    const low = sats.filter((s) => Number(s.MEAN_MOTION) >= MIN_MEAN_MOTION);
    if (low.length < MIN_SATS_IN_TRAIN) continue;

    // Elegir representantes repartidos a lo largo del tren (por argumento de latitud).
    low.sort((a, b) => argLat(a) - argLat(b));
    const step = Math.max(1, low.length / MAX_REPRESENTATIVES);
    const reps = [];
    for (let i = 0; i < low.length && reps.length < MAX_REPRESENTATIVES; i += step) {
      reps.push(low[Math.floor(i)]);
    }
    const meanMM = low.reduce((acc, s) => acc + Number(s.MEAN_MOTION), 0) / low.length;
    trains.push({
      launch,
      total: sats.length,
      low: low.length,
      altKm: Math.round(altitudeKm(meanMM)),
      sats: reps,
    });
  }
  // Lanzamientos más recientes primero.
  trains.sort((a, b) => b.launch.localeCompare(a.launch));
  return trains;
}
