import { projectX } from './line.mjs';

export const clockDriftPerMs = 0.0002;

export function clockSample(t0, t1, t2, t3) {
  return { offset: ((t1 - t0) + (t2 - t3)) / 2, rtt: (t3 - t0) - (t2 - t1) };
}

export function estimateClock(samples, now) {
  if (samples.length < 4) return null;
  let lower = -Infinity;
  let upper = Infinity;
  let best;
  for (const sample of samples) {
    // Allow for timer rounding and a small amount of drift since the probe.
    const radius = sample.rtt / 2 + 2 + Math.max(0, now - sample.at) * clockDriftPerMs;
    lower = Math.max(lower, sample.offset - radius);
    upper = Math.min(upper, sample.offset + radius);
    if (!best || sample.rtt < best.rtt) best = { ...sample, uncertainty: radius };
  }
  if (lower > upper) {
    return { ...best, uncertainty: Math.max(best.uncertainty, best.offset - upper, lower - best.offset) };
  }
  return { rtt: best.rtt, offset: (lower + upper) / 2, uncertainty: (upper - lower) / 2 };
}

export const stableClock = clock => clock && clock.uncertainty <= 100;

export function cropAroundLine(width, line, fraction) {
  const cropWidth = Math.max(1, Math.round(width * fraction));
  const left = Math.max(0, Math.min(width - cropWidth, Math.round(width * line - cropWidth / 2)));
  return { left, width: cropWidth };
}

export function crossing(before, after, line, direction, slope = 0) {
  if (!before || after.t <= before.t || after.t - before.t > 85) return null;
  const start = slope ? projectX(before, slope) : before.x;
  const end = slope ? projectX(after, slope) : after.x;
  if ((start - line) * direction >= 0 || (end - line) * direction < 0) return null;
  return before.t + (after.t - before.t) * (line - start) / (end - start);
}

export function torsoPoint(landmarks, direction, slope = 0) {
  const torso = [11, 12, 23, 24].map(index => landmarks[index]);
  if (torso.some(point => !point || point.visibility < 0.45
    || !Number.isFinite(point.x) || !Number.isFinite(point.y))) return null;
  return torso.reduce((edge, point) => (projectX(point, slope) - projectX(edge, slope)) * direction > 0 ? point : edge);
}

export function elapsedMs(start, finish) {
  const duration = finish - start;
  return Number.isFinite(duration) && duration >= 0 && duration <= 60_000 ? duration : null;
}
