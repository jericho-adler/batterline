// Runs the tracing pipeline off the main thread.
import './vendor/clipper.js';
import { buildPlan } from './core/plan.js';

self.onmessage = (e) => {
  const { id, raster, settings } = e.data;
  try {
    const plan = buildPlan(raster, settings);
    self.postMessage({ id, plan }, [plan.classMap.buffer]);
  } catch (err) {
    self.postMessage({ id, error: String((err && err.stack) || err) });
  }
};
