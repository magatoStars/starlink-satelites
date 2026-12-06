// Agrupa los satélites Starlink por lanzamiento y detecta los "trenes":
// lanzamientos recientes cuyos satélites siguen en órbita baja y van agrupados
// uno detrás de otro, que es cuando se ven como una fila de puntos brillantes.

// Movimiento medio mínimo (vueltas/día) para considerar que un satélite está en
// órbita baja de inserción/elevación. 15.35 rev/día ≈ 410 km de altura.
export const MIN_MEAN_MOTION = 15.35;
// Cantidad mínima de satélites agrupados para llamarlo "tren".
export const MIN_SATS_IN_TRAIN = 6;
// Los satélites del tren deben estar dentro de este arco de la órbita (grados).
export const TRAIN_WINDOW_DEG = 40;
// Y ser al menos esta fracción de los satélites bajos del lanzamiento.
export const MIN_CLUSTER_SHARE = 0.4;
// Ignorar elementos orbitales con más de 10 días de antigüedad.
const MAX_EPOCH_AGE_MS = 10 * 86400e3;
// Máximo de satélites representativos por tren que se propagan en el navegador.
export const MAX_REPRESENTATIVES = 12;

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
 * @param {number} [refTime]  Instante de referencia (ms), por defecto ahora.
 * @returns {object[]} Trenes: { launch, total, low, spanDeg, altKm, sats: OMM[] }
 */
export function findTrains(omms, refTime = Date.now()) {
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
    const low = sats.filter((s) => Number(s.MEAN_MOTION) >= MIN_MEAN_MOTION
      && Math.abs(refTime - epochMs(s)) < MAX_EPOCH_AGE_MS);
    if (low.length < MIN_SATS_IN_TRAIN) continue;

    // Los lanzamientos antiguos ya están repartidos por todo el plano orbital;
    // un tren es un grupo apretado. Se busca el arco de la órbita más poblado.
    const pts = low.map((s) => ({ s, u: argLatAt(s, refTime) })).sort((a, b) => a.u - b.u);
    const ext = pts.concat(pts.map((p) => ({ s: p.s, u: p.u + 360 })));
    let best = { i: 0, n: 0 };
    for (let i = 0, j = 0; i < pts.length; i++) {
      if (j < i) j = i;
      while (j < i + pts.length && ext[j].u - ext[i].u <= TRAIN_WINDOW_DEG) j++;
      if (j - i > best.n) best = { i, n: j - i };
    }
    if (best.n < MIN_SATS_IN_TRAIN || best.n < low.length * MIN_CLUSTER_SHARE) continue;
    const cluster = ext.slice(best.i, best.i + best.n);
    const spanDeg = Math.round(cluster[cluster.length - 1].u - cluster[0].u);

    // Representantes repartidos a lo largo del tren.
    const step = Math.max(1, cluster.length / MAX_REPRESENTATIVES);
    const reps = [];
    for (let i = 0; i < cluster.length && reps.length < MAX_REPRESENTATIVES; i += step) {
      reps.push(cluster[Math.floor(i)].s);
    }
    const meanMM = cluster.reduce((acc, p) => acc + Number(p.s.MEAN_MOTION), 0) / cluster.length;
    trains.push({
      launch,
      total: sats.length,
      low: cluster.length,
      spanDeg,
      altKm: Math.round(altitudeKm(meanMM)),
      sats: reps,
    });
  }
  // Lanzamientos más recientes primero.
  trains.sort((a, b) => b.launch.localeCompare(a.launch));
  return trains;
}
