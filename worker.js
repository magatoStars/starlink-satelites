import { predictSightings } from './lib/predict.js';

self.onmessage = (e) => {
  const { trains, loc, days, minEl } = e.data;
  try {
    const sightings = predictSightings(trains, loc, {
      days, minEl,
      onProgress: (p) => self.postMessage({ type: 'progress', value: p }),
    });
    self.postMessage({ type: 'done', sightings });
  } catch (err) {
    self.postMessage({ type: 'error', message: String(err && err.message || err) });
  }
};
