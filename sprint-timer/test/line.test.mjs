import assert from 'node:assert/strict';
import { test } from 'node:test';
import { crossing } from '../public/timing.mjs';
import { suggestFinishLine } from '../public/line.mjs';

test('interpolates the crossing of an inclined line with different torso heights', () => {
  const a = { t: 100, x: 0.5, y: 0.8 };
  const b = { t: 130, x: 0.56, y: 0.6 };
  assert.equal(crossing(a, b, 0.5, 1), null);
  assert.ok(Math.abs(crossing(a, b, 0.5, 1, 0.2) - 118) < 1e-9);
  assert.equal(crossing(a, b, 0.5, -1, 0.2), null);
});

test('suggests an inclined bright stripe and declines a flat frame', () => {
  const width = 200;
  const height = 112;
  const data = new Uint8ClampedArray(width * height * 4).fill(60);
  assert.equal(suggestFinishLine({ data, width, height }, 0.5), null);
  for (let y = 0; y < height; y++) {
    const edge = Math.round((0.55 + 0.08 * (y / height - 0.5)) * width);
    for (let x = edge - 1; x <= edge + 1; x++) data.fill(245, (y * width + x) * 4, (y * width + x + 1) * 4);
  }
  const suggestion = suggestFinishLine({ data, width, height }, 0.5);
  assert.ok(Math.abs(suggestion.line - 0.55) <= 0.02);
  assert.ok(Math.abs(suggestion.slope - 0.08) <= 0.061);
  assert.ok(suggestFinishLine({ data, width, height }, 0.5, -1).line > suggestion.line);
});
