// Punto de entrada para generar vendor/satellite.min.js (solo las funciones usadas).
export { json2satrec } from '../node_modules/satellite.js/dist/io.js';
export { propagate, gstime } from '../node_modules/satellite.js/dist/propagation.js';
export { eciToEcf, ecfToLookAngles, eciToGeodetic } from '../node_modules/satellite.js/dist/transforms.js';
export { sunPos } from '../node_modules/satellite.js/dist/sun.js';
export { shadowFraction } from '../node_modules/satellite.js/dist/shadow.js';
export { jday } from '../node_modules/satellite.js/dist/ext.js';
