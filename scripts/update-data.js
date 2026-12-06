// Descarga los elementos orbitales Starlink desde CelesTrak (GP + SupGP),
// detecta los trenes y guarda data/trains.json para la web.
import { writeFile } from 'node:fs/promises';
import { findTrains } from '../lib/trains.js';

const SOURCES = [
  { name: 'GP', url: 'https://celestrak.org/NORAD/elements/gp.php?GROUP=starlink&FORMAT=json' },
  { name: 'SupGP', url: 'https://celestrak.org/NORAD/elements/supplemental/sup-gp.php?FILE=starlink&FORMAT=json' },
];

async function get(src) {
  const res = await fetch(src.url, { headers: { 'User-Agent': 'starlink-trenes (GitHub Actions)' } });
  if (!res.ok) throw new Error(`${src.name}: HTTP ${res.status}`);
  const data = await res.json();
  if (!Array.isArray(data)) throw new Error(`${src.name}: respuesta inesperada`);
  console.log(`${src.name}: ${data.length} objetos`);
  return data;
}

const byId = new Map();
const used = [];
for (const src of SOURCES) {
  try {
    for (const o of await get(src)) {
      const id = String(o.NORAD_CAT_ID ?? o.OBJECT_NAME);
      const prev = byId.get(id);
      // Quedarse con la época más reciente de cada satélite.
      if (!prev || new Date(o.EPOCH) > new Date(prev.EPOCH)) byId.set(id, o);
    }
    used.push(src.name);
  } catch (e) {
    console.warn(`No se pudo leer ${src.name}: ${e.message}`);
  }
}

if (byId.size === 0) {
  console.error('Sin datos nuevos; se mantiene el archivo anterior.');
  process.exit(0);
}

// Fechas de lanzamiento desde el SATCAT de CelesTrak.
let launchDates = null;
try {
  const satcat = await get({ name: 'SATCAT', url: 'https://celestrak.org/satcat/records.php?GROUP=starlink&FORMAT=json' });
  launchDates = new Map();
  for (const r of satcat) {
    const key = String(r.OBJECT_ID || '').slice(0, 8);
    if (r.LAUNCH_DATE && !launchDates.has(key)) launchDates.set(key, r.LAUNCH_DATE);
  }
  used.push('SATCAT');
} catch (e) {
  console.warn(`No se pudo leer el SATCAT: ${e.message}`);
}

const trains = findTrains([...byId.values()], launchDates);
const out = { generated: new Date().toISOString(), sources: used, trains };
await writeFile(new URL('../data/trains.json', import.meta.url), JSON.stringify(out));
console.log(`Trenes detectados: ${trains.map((t) => `${t.launch} [${t.launchDate ?? '?'}] (${t.low}/${t.total} sats, ~${t.altKm} km)`).join(', ') || 'ninguno'}`);
