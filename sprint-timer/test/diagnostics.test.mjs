import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { clientDiagnostics, createDiagnostics, pruneDiagnostics } from '../diagnostics.mjs';
import { browserDiagnostics } from '../public/diagnostics.mjs';

test('writes NDJSON and prunes only older owned date files', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'stvor-'));
  t.after(() => rm(dir, { recursive: true }));
  await writeFile(join(dir, '2000-01-01.ndjson'), 'old');
  await writeFile(join(dir, 'keep.txt'), 'keep');
  const log = createDiagnostics(dir);
  try {
    log.log({ source: 'server', event: 'test' });
    await log.flush();
    const today = new Date().toISOString().slice(0, 10) + '.ndjson';
    assert.deepEqual((await readdir(dir)).sort(), [today, 'keep.txt']);
    assert.equal(JSON.parse(await readFile(join(dir, today), 'utf8')).event, 'test');
    const day = Date.parse('2026-02-15T12:00:00Z');
    await writeFile(join(dir, '2026-02-08.ndjson'), 'old');
    await writeFile(join(dir, '2026-02-09.ndjson'), 'retained');
    await pruneDiagnostics(dir, day);
    assert.ok(!(await readdir(dir)).includes('2026-02-08.ndjson'));
    assert.ok((await readdir(dir)).includes('2026-02-09.ndjson'));
  } finally {
    await log.close();
  }
});

test('accepts only known diagnostics and discards arbitrary client fields and strings', () => {
  assert.equal(clientDiagnostics({ event: 'constructor' }), undefined);
  assert.deepEqual(clientDiagnostics({ event: 'line_crossing', data: {
    camera: 'capture', frameMs: 17, check: false, beforeX: Infinity,
    token: 'secret', afterX: 'arbitrary', line: 0.5, direction: 1,
  } }), { event: 'line_crossing', data: { camera: 'capture', frameMs: 17, line: 0.5, direction: 1, check: false } });
});

test('buffers diagnostics until the same room reconnects and clears them on room change', () => {
  const sent = [];
  const log = browserDiagnostics(message => Boolean(sent.push(message)));
  log.bind('room-a');
  log.disconnect();
  log.log('frame_window', { frames: 60 }, 'run-id');
  assert.equal(sent.length, 0);
  log.bind('room-a');
  assert.equal(sent[0].id, 'run-id');
  log.disconnect();
  log.log('camera_stopped');
  log.bind('room-b');
  assert.equal(sent.length, 1);
});

test('keeps bounded torso traces with frame timestamps and drops invalid rows', () => {
  const traceId = '14a6b5ed-1221-4ee1-a560-34bb2ec6bf85';
  const { data } = clientDiagnostics({ event: 'frame_window', data: {
    traceId, frameT: 10240, check: true,
    trace: [[0, null, null, 0], [17, 450, 625, 1], [33, 'photo', 625, 1], [NaN, 520, 620, 1]],
  } });
  assert.deepEqual(data, { traceId, frameT: 10240, check: true, trace: [[0, null, null, 0], [17, 450, 625, 1]] });
  const batch = Array.from({ length: 180 }, (_, i) => [i * 17, 450, 625, 1]);
  assert.equal(clientDiagnostics({ event: 'frame_window', data: { trace: batch } }).data.trace.length, 120);
});
