# 🛰️ Satélites Starlink

Web que detecta tu ubicación y muestra los próximos avistamientos de los **trenes de satélites Starlink**: la hora en que aparecen, el ángulo sobre el horizonte y el azimut por donde empiezan a verse.

Funciona en Chrome para Android, Windows e iOS (y en cualquier navegador moderno). Se puede instalar como app desde el menú del navegador ("Agregar a pantalla de inicio").

La ubicación detectada se muestra en un mapa ([Leaflet](https://leafletjs.com) con teselas de OpenStreetMap/CARTO) para confirmar que la geolocalización es correcta; el punto se puede arrastrar para corregirla.

**Web:** https://magatostars.github.io/starlink-satelites/

## Cómo funciona

1. **Datos orbitales:** una GitHub Action (`.github/workflows/update-data.yml`) descarga cada 4 horas los elementos orbitales de Starlink desde [CelesTrak](https://celestrak.org) (GP y SupGP, formato OMM/JSON) y guarda en `data/trains.json` solo los trenes.
2. **Detección de trenes** (`lib/trains.js`): agrupa los satélites por lanzamiento (designador internacional `AAAA-NNN`) y considera tren a un lanzamiento con al menos 5 satélites que siguen en órbita baja (movimiento medio ≥ 15,35 vueltas/día, ~410 km o menos). Es el período en que se ven como una fila de puntos brillantes.
3. **Predicción** (`lib/predict.js`, en un Web Worker): propaga las órbitas con SGP4 (`satellite.js`) minuto a minuto durante los próximos días y marca un paso como visible cuando:
   - el satélite está a la altura mínima elegida o más (10° por defecto),
   - el Sol está a más de 6° bajo el horizonte para el observador (crepúsculo o noche),
   - el satélite está iluminado por el Sol (no está en la sombra de la Tierra).
   
   El inicio y el fin se refinan al segundo, y los pasos de los satélites del mismo tren se agrupan en un solo avistamiento.

Si `data/trains.json` tiene más de 36 h, la web intenta descargar directamente desde CelesTrak.

## Desarrollo local

```bash
python3 -m http.server 8000
# abrir http://localhost:8000 (la geolocalización funciona en localhost y en HTTPS)
node scripts/update-data.js   # actualizar data/trains.json a mano
```

`vendor/satellite.min.js` es un bundle de [satellite.js](https://github.com/shashwatak/satellite-js) v7.2 (MIT) con las funciones usadas.

## Limitaciones

- Las predicciones son aproximadas (±1–2 minutos), sobre todo en los primeros días tras un lanzamiento, cuando los satélites maniobran.
- El tren solo es visible de unos días a pocas semanas después de cada lanzamiento. Si no hay lanzamientos recientes, la web lo indica.
