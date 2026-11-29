import assert from 'node:assert/strict';
import { test } from 'node:test';
import { audioClock } from '../public/start-audio.mjs';

test('ignores the stale output clock that would schedule the first cue far into the future', () => {
  const now = 100_000;
  const target = now + 9_000;
  const stale = audioClock({ currentTime: 12, getOutputTimestamp: () => ({
    performanceTime: now - 107_000 + 10_000, contextTime: 22,
  }) }, now);
  assert.equal(stale.observed, false);
  assert.equal(stale.toAudio(target), 21);
  assert.equal(stale.toLocal(21), target);
});

test('uses a fresh audio output clock and falls back on inconsistent context times', () => {
  const now = 100_000;
  const fresh = audioClock({ currentTime: 12, getOutputTimestamp: () => ({
    performanceTime: 99_995, contextTime: 11.97,
  }) }, now);
  assert.equal(fresh.observed, true);
  assert.ok(Math.abs(fresh.toAudio(now) - 11.975) < 1e-9);
  const inconsistent = audioClock({ currentTime: 12, getOutputTimestamp: () => ({
    performanceTime: 99_995, contextTime: 90,
  }) }, now);
  assert.equal(inconsistent.observed, false);
});
