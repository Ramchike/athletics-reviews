import assert from 'node:assert/strict';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket } from 'ws';
import { createTimerServer } from './server.mjs';

const { STVOR_URL, STVOR_CHROME, STVOR_PLAYWRIGHT = 'playwright', STVOR_CAMERA, STVOR_NEGATIVE } = process.env;
if (!STVOR_CAMERA) throw new Error('Set STVOR_CAMERA to a Y4M camera fixture.');
const { chromium } = await import(STVOR_PLAYWRIGHT);
const server = STVOR_URL ? null : createTimerServer({ diagnostics: { log() {} } }).listen(0, '127.0.0.1');
let browser;
let start;
try {
  if (server && !server.listening) await once(server, 'listening');
  const base = new URL(STVOR_URL || `http://127.0.0.1:${server.address().port}`).origin;
  start = new WebSocket(base.replace(/^http/, 'ws') + '/ws', { origin: base });
  const messages = [];
  start.on('message', data => messages.push(JSON.parse(data)));
  await once(start, 'open', { signal: AbortSignal.timeout(6000) });
  const send = message => start.send(JSON.stringify(message));
  async function get(type, match = () => true, timeout = 12_000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const index = messages.findIndex(message => message.type === type && match(message));
      if (index >= 0) return messages.splice(index, 1)[0];
      await delay(25);
    }
    assert.fail(`No ${type} message for this run`);
  }
  send({ type: 'create' });
  const { code, diagnosticId } = await get('session');
  browser = await chromium.launch({ executablePath: STVOR_CHROME, args: [
    '--no-sandbox', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
    `--use-file-for-fake-video-capture=${resolve(STVOR_CAMERA)}`,
  ] });
  const finish = await browser.newPage({
    viewport: { width: 320, height: 720 }, isMobile: true, hasTouch: true, permissions: ['camera'],
  });
  finish.setDefaultTimeout(15_000);
  await finish.addInitScript(() => {
    window.testSpeech = [];
    speechSynthesis.speak = speech => window.testSpeech.push(speech.text);
  });
  const telemetry = [];
  await finish.routeWebSocket('**/ws', socket => {
    const upstream = socket.connectToServer();
    socket.onMessage(raw => {
      const message = JSON.parse(raw);
      if (message.type === 'diagnostic') telemetry.push(message);
      upstream.send(raw);
    });
  });
  await finish.goto(`${base}/#finish=${code}`);
  await finish.locator('#join-form .primary').tap();
  await finish.waitForFunction(() => !document.querySelector('#ready').disabled);
  assert.ok(await finish.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const direction = STVOR_NEGATIVE ? '1' : '-1';
  await finish.locator('#line-options summary').tap();
  await finish.locator('#direction').selectOption(direction);
  await finish.locator('#check-finish').tap();
  if (STVOR_NEGATIVE) {
    await delay(6700);
    assert.equal(await finish.locator('#check-finish').textContent(), 'Отменить проверку');
    assert.ok(telemetry.some(item => item.event === 'frame_window' && item.data.check && item.data.frames > 20));
    assert.equal(telemetry.some(item => item.event === 'line_crossing' && item.data.check), false);
    await finish.locator('#check-finish').tap();
    console.log('PASS · real camera fixture, no crossing', diagnosticId);
  } else {
    await finish.getByText(/Проход пойман/).waitFor({ timeout: 23_000 });
    await finish.locator('#ready').tap();
    await get('status', message => message.ready);
    send({ type: 'prepare', distance: 60, mode: 'random', lead: 5 });
    const { run } = await get('prepare');
    await get('armed', message => message.id === run.id);
    send({ type: 'event', id: run.id, t: run.go, syncMs: 5, rttMs: 10, audio: 'output' });
    const result = await get('result', message => message.id === run.id, 36_000);
    await finish.locator('#result-time').waitFor();
    const displayed = Number((await finish.locator('#result-time').textContent()).replace(',', '.').replace(' с', ''));
    assert.equal(displayed, Number((result.duration / 1000).toFixed(2)));
    assert.equal(await finish.evaluate(() => window.testSpeech.length), 1);
    await finish.locator('#speak-result').tap();
    assert.equal(await finish.evaluate(() => window.testSpeech.length), 2);
    assert.ok(telemetry.some(item => item.event === 'line_crossing' && item.id === run.id));
    console.log('PASS · camera check, paired result and speech', diagnosticId);
  }
} finally {
  start?.terminate();
  await browser?.close();
  server?.close();
}
