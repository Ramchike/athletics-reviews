import assert from 'node:assert/strict';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { createTimerServer } from './server.mjs';

const { STVOR_URL, STVOR_CAMERA, STVOR_CHROME, STVOR_PLAYWRIGHT = 'playwright',
  STVOR_PROFILE = 'field', STVOR_STALE_AUDIO, STVOR_DELAY_FINISH, STVOR_SYNTHETIC_EVENT } = process.env;
const profiles = {
  native_path: [[0, 0], [0, 0]],
  field: [[42, 73], [85, 86]],
  // Field log has RTT only. These directions are chosen to approximate the recorded 198/159 ms pair.
  miss_0915: [[72, 122], [78, 78]],
  congested: [[70, 65], [95, 110]],
};
if (!STVOR_CAMERA || !Object.hasOwn(profiles, STVOR_PROFILE)) throw new Error('Set a camera fixture and a valid profile.');
const { chromium } = await import(STVOR_PLAYWRIGHT);
const entries = [];
const server = STVOR_URL ? null : createTimerServer({ diagnostics: { log: entry => entries.push(entry) } });
if (server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
}
const base = STVOR_URL || `http://127.0.0.1:${server.address().port}`;
let browser;
const scheduled = new Set();
try {
  browser = await chromium.launch({ executablePath: STVOR_CHROME, args: [
    '--no-sandbox', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
    `--use-file-for-fake-video-capture=${resolve(STVOR_CAMERA)}`,
    '--disable-backgrounding-occluded-windows', '--disable-background-timer-throttling',
  ] });
  const settings = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, permissions: ['camera'] };
  const start = await browser.newPage(settings);
  const finish = await browser.newPage(settings);
  const messages = [];
  for (const [index, page] of [start, finish].entries()) {
    page.setDefaultTimeout(15_000);
    const role = index === 0 ? 'start' : 'finish';
    const [up, down] = profiles[STVOR_PROFILE][index];
    await page.routeWebSocket('**/ws', socket => {
      const peer = socket.connectToServer();
      let probe = 0;
      const skew = new Map();
      function forward(target, raw, ms) {
        const timer = setTimeout(() => {
          scheduled.delete(timer);
          target.send(raw);
        }, ms);
        scheduled.add(timer);
      }
      socket.onMessage(raw => {
        const msg = JSON.parse(raw);
        if (msg.type === 'diagnostic') messages.push({ role, ...msg });
        const jitter = STVOR_PROFILE === 'congested' || (STVOR_PROFILE === 'miss_0915' && role === 'start');
        const variance = msg.type === 'sync' && jitter ? (probe++ % 2 ? 13 : -13) : 0;
        if (msg.type === 'sync') skew.set(msg.t0, variance);
        const extra = role === 'finish' && msg.type === 'event' ? Number(STVOR_DELAY_FINISH ?? 0) : 0;
        forward(peer, raw, up + variance + extra);
      });
      peer.onMessage(raw => {
        const msg = JSON.parse(raw);
        if (msg.type === 'result' && role === 'start') messages.push({ role, ...msg });
        const variance = skew.get(msg.t0) ?? 0;
        skew.delete(msg.t0);
        forward(socket, raw, down - variance);
      });
    });
    await page.addInitScript(() => {
      window.spoken = [];
      speechSynthesis.speak = speech => window.spoken.push(speech.text);
    });
  }
  if (STVOR_STALE_AUDIO) {
    await start.addInitScript(() => {
      AudioContext.prototype.getOutputTimestamp = function () {
        return { performanceTime: Math.max(1, performance.now() - 3000), contextTime: this.currentTime };
      };
    });
  }
  if (STVOR_SYNTHETIC_EVENT) {
    // Keep the real camera pipeline active. Inject only a known finish event for transport tests.
    await finish.route('**/finish.mjs', route => route.fulfill({ contentType: 'text/javascript', body: `
      import { watchFinish as watchCamera } from '/finish.mjs?field-test-camera=1';
      export async function watchFinish(video, handlers) {
        const camera = await watchCamera(video, { ...handlers, crossed: () => {} });
        let issued;
        const timer = setInterval(() => {
          const config = handlers.config();
          if (config.runId && config.runId !== issued && Number.isFinite(config.go)
            && performance.now() >= config.go + 1200) {
            issued = config.runId;
            handlers.crossed({ t: config.go + 1200, camera: 'capture', frameMs: 17, photos: [] });
          }
        }, 20);
        return { ...camera, stop() { clearInterval(timer); camera.stop(); } };
      }
    ` }));
  }
  await start.goto(base);
  await start.locator('#onboarding-skip').tap();
  await start.locator('#create').tap();
  await start.locator('#room-code').waitFor();
  const code = await start.locator('#room-code').textContent();
  await finish.goto(`${base}/#finish=${code}`);
  await finish.locator('#join-form .primary').tap();
  await finish.locator('#line-options summary').tap();
  await finish.locator('#direction').selectOption('-1');
  await finish.locator('#ready').tap();
  if (STVOR_STALE_AUDIO) await start.waitForFunction(() => performance.now() >= 3100);
  await start.locator('#start-run').tap();
  try {
    await finish.locator('#result-time').waitFor({ timeout: 38_000 + Number(STVOR_DELAY_FINISH ?? 0) });
  } catch (error) {
    console.error(JSON.stringify({
      profile: STVOR_PROFILE,
      notices: await Promise.all([start, finish].map(page => page.locator('#notice').textContent())),
      browser: messages.filter(message => ['prepare_clock', 'audio_schedule', 'event_send'].includes(message.event))
        .map(({ role, event, data }) => ({ role, event, data })),
      server: entries.filter(entry => /^(run_|event_)/.test(entry.event))
        .map(({ role, event, data }) => ({ role, event, data })),
    }, null, 2));
    throw error;
  }
  await start.locator('#result-time').waitFor();
  const shown = await start.locator('#result-time').textContent();
  assert.equal(await finish.locator('#result-time').textContent(), shown);
  assert.equal(await finish.evaluate(() => window.spoken.length), 1);
  const result = messages.find(message => message.type === 'result');
  const audio = messages.find(message => message.event === 'audio_schedule' && message.data?.marginMs > 0)?.data;
  assert.ok(result && audio);
  assert.ok(Number.isFinite(result.startSyncMs) && Number.isFinite(result.finishSyncMs));
  assert.equal(result.syncMs, result.startSyncMs + result.finishSyncMs);
  for (const page of [start, finish]) {
    assert.match(await page.locator('#result-sync').textContent(), /старт ±\d+, финиш ±\d+ мс/);
  }
  if (STVOR_SYNTHETIC_EVENT) assert.ok(Math.abs(result.duration - 1200) < 50);
  if (STVOR_STALE_AUDIO) {
    assert.equal(audio.audio, 'estimated');
    assert.ok(audio.stampAgeMs > 2900);
    assert.ok(Math.abs(audio.expectedMarginMs - audio.marginMs) < 2);
  }
  const network = messages.filter(message => ['prepare_clock', 'result_received'].includes(message.event))
    .map(({ role, event, data }) => ({ role, event, ...data, offsetMs: undefined }));
  console.log(JSON.stringify({ profile: STVOR_PROFILE, syntheticEvent: Boolean(STVOR_SYNTHETIC_EVENT), shown, audio, network,
    duration: result.duration, finishToServerMs: result.finishToServerMs, frameMs: result.frameMs,
    startSyncMs: result.startSyncMs, finishSyncMs: result.finishSyncMs,
    resultLogged: Boolean(STVOR_URL || entries.some(entry => entry.event === 'run_result')) }, null, 2));
} finally {
  for (const timer of scheduled) clearTimeout(timer);
  await browser?.close();
  server?.close();
}
