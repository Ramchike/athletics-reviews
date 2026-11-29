import { createServer } from 'node:http';
import { createServer as createSecureServer } from 'node:https';
import { createReadStream, readFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import QRCode from 'qrcode';
import { elapsedMs } from './public/timing.mjs';
import { setDelayMs } from './public/start-audio.mjs';
import { poseVersion } from './public/pose-model.mjs';
import { clientDiagnostics, createDiagnostics } from './diagnostics.mjs';

const ROOT = new URL('./', import.meta.url);
const files = new Map([
  ['/', ['public/index.html', 'text/html; charset=utf-8']],
  ['/scanner.mjs', ['public/scanner.mjs', 'text/javascript']],
  ['/vendor/jsQR.js', ['node_modules/jsqr/dist/jsQR.js', 'text/javascript']],
  ['/style.css', ['public/style.css', 'text/css']],
  ['/diagnostics.mjs', ['public/diagnostics.mjs', 'text/javascript']],
  ['/app.mjs', ['public/app.mjs', 'text/javascript']],
  ['/capture.mjs', ['public/capture.mjs', 'text/javascript']],
  ...['start', 'connect', 'finish'].map(name => [`/photos/${name}.webp`, [`public/photos/${name}.webp`, 'image/webp']]),
  ['/sound-trigger.mjs', ['public/sound-trigger.mjs', 'text/javascript']],
  ['/start-audio.mjs', ['public/start-audio.mjs', 'text/javascript']],
  ...['marks', 'set', 'shot'].map(name => [`/audio/${name}.wav`, [`public/audio/${name}.wav`, 'audio/wav']]),
  ['/finish.mjs', ['public/finish.mjs', 'text/javascript']],
  ['/line.mjs', ['public/line.mjs', 'text/javascript']],
  ['/timing.mjs', ['public/timing.mjs', 'text/javascript']],
  ['/pose.task', ['public/pose.task', 'application/octet-stream']],
  ['/vendor/vision_bundle.mjs', ['node_modules/@mediapipe/tasks-vision/vision_bundle.mjs', 'text/javascript']],
]);
for (const variant of ['internal', 'nosimd_internal']) {
  for (const ext of ['js', 'wasm']) {
    const file = `vision_wasm_${variant}.${ext}`;
    files.set(`/vendor/wasm/${file}`, [`node_modules/@mediapipe/tasks-vision/wasm/${file}`,
      ext === 'js' ? 'text/javascript' : 'application/wasm']);
  }
}

const id = () => randomBytes(16).toString('hex');
const now = () => performance.now();
const open = socket => socket?.readyState === WebSocket.OPEN;
const send = (socket, message) => {
  if (open(socket)) socket.send(JSON.stringify(message));
};

const cancelReasons = {
  clock: 'Часы {role} слишком неточны. Дождись готовности обоих телефонов.',
  screen: 'Створ был скрыт {role}. Открой экран таймера и повтори.',
  camera: 'Камера {role} остановилась. Проверь её и повтори.',
  readiness: 'Финиш ещё не готов. Нажми «Финиш готов» на втором телефоне.',
  audio: 'Звук старта прервался. Проверь его кнопкой «Проверить звук».',
  late: 'Подтверждение финиша пришло поздно. Повтори с большей паузой.',
  manual: 'Попытка отменена.',
};

export function createTimerServer({ origin, tls, diagnostics } = {}) {
  const boot = id().slice(0, 12);
  function log(event, room, role, runId, data, source = 'server') {
    diagnostics?.log({ boot, source, event, roomId: room?.diagnosticId, role, runId, data });
  }
  const rooms = new Map();
  const handleRequest = async (req, res) => {
    if (req.url === '/healthz') return res.writeHead(200).end('ok');
    if (req.url === '/readyz') {
      try {
        await Promise.all([...files.values()].map(async ([path]) => {
          const info = await stat(new URL(path, ROOT));
          if (!info.isFile() || !info.size) throw new Error('Missing asset');
        }));
        return res.writeHead(200, { 'Cache-Control': 'no-store' }).end('ready');
      } catch {
        return res.writeHead(503, { 'Cache-Control': 'no-store' }).end('assets unavailable');
      }
    }
    const file = files.get(req.url?.split('?')[0]);
    if (!file || !['GET', 'HEAD'].includes(req.method)) return res.writeHead(404).end();
    const path = fileURLToPath(new URL(file[0], ROOT));
    try {
      const { size } = await stat(path);
      res.writeHead(200, {
        'Content-Type': file[1], 'Content-Length': size, 'X-Content-Type-Options': 'nosniff',
        'Cache-Control': req.url.startsWith('/vendor/') || req.url === '/pose.task' ? 'public, max-age=3600' : 'no-cache',
      });
      if (req.method === 'HEAD') return res.end();
      createReadStream(path).on('error', () => res.destroy()).pipe(res);
    } catch {
      res.writeHead(404).end();
    }
  };
  const server = tls ? createSecureServer(tls, handleRequest) : createServer(handleRequest);

  const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
  server.on('upgrade', (req, socket, head) => {
    if (req.url !== '/ws' || (origin && req.headers.origin !== origin) || wss.clients.size >= 200) {
      return socket.destroy();
    }
    wss.handleUpgrade(req, socket, head, ws => {
      ws.inviteOrigin = origin ?? req.headers.origin;
      wss.emit('connection', ws);
    });
  });

  function broadcast(room, message) {
    send(room.start?.socket, message);
    send(room.finish?.socket, message);
  }

  function status(room) {
    broadcast(room, { type: 'status', paired: open(room.start.socket) && open(room.finish?.socket),
      ready: open(room.finish?.socket) && Boolean(room.finish?.ready) });
  }

  function bind(room, role, socket, token) {
    const member = room[role] ?? { token };
    const old = member.socket;
    room[role] = member;
    member.socket = socket;
    if (role === 'finish') member.ready = false;
    socket.session = { room, role };
    log(old || member.bound ? 'session_resumed' : 'session_bound', room, role, room.run?.id);
    member.bound = true;
    old?.close(4001, 'Session resumed');
    send(socket, { type: 'session', code: room.code, role, token: member.token, diagnosticId: diagnostics ? room.diagnosticId : undefined, run: room.run, result: room.result });
    const invite = role === 'start' && URL.parse(socket.inviteOrigin ?? '');
    if (invite && ['https:', 'http:'].includes(invite.protocol)) {
      const link = new URL('/', invite.origin);
      link.hash = new URLSearchParams({ finish: room.code });
      QRCode.toDataURL(link.href, { margin: 4, scale: 6 })
        .then(src => send(socket, { type: 'invite-qr', code: room.code, src }))
        .catch(() => {}); // The code and invitation link are still available.
    }
    status(room);
  }

  function attach(socket, message) {
    if (message.type === 'create' && rooms.size < 100) {
      let code;
      do { code = randomBytes(4).toString('hex').toUpperCase(); } while (rooms.has(code));
      const room = { code, diagnosticId: id().slice(0, 12), touched: now() };
      rooms.set(code, room);
      return bind(room, 'start', socket, id());
    }
    const room = rooms.get(message.code);
    if (message.type === 'join') {
      if (room && !room.finish) return bind(room, 'finish', socket, id());
      if (room?.finish && !room.run && !open(room.finish.socket)) {
        room.finish = null;
        return bind(room, 'finish', socket, id());
      }
      return send(socket, { type: 'error', code: 'join', text: room
        ? 'Финиш уже подключён. Вернись на подключённый телефон или закрой ту вкладку и повтори после окончания попытки.'
        : 'Такой комнаты нет. Сверь код с первым телефоном. Если там тоже главный экран, нажми на нём «Создать старт».' });
    }
    if (message.type === 'resume' && room && ['start', 'finish'].includes(message.role)
      && typeof message.token === 'string' && room[message.role]?.token === message.token) {
      return bind(room, message.role, socket, message.token);
    }
    send(socket, { type: 'error', code: 'session', text: 'Комната закрыта. Создай новую комнату на стартовом телефоне.' });
  }

  function finishRun(room) {
    const run = room.run;
    if (!run.startEvent || !run.finishEvent) return;
    const duration = elapsedMs(run.startEvent.t, run.finishEvent.t);
    room.run = null;
    if (duration === null) {
      log('run_invalid_interval', room, undefined, run.id, { startT: run.startEvent.t, finishT: run.finishEvent.t });
      return broadcast(room, { type: 'cancelled', id: run.id, text: 'События не попали в интервал попытки.' });
    }
    room.result = { type: 'result', id: run.id, distance: run.distance, athlete: run.athlete,
      mode: run.mode, series: run.series, duration, syncMs: run.startEvent.syncMs + run.finishEvent.syncMs,
      startSyncMs: run.startEvent.syncMs, finishSyncMs: run.finishEvent.syncMs,
      startRttMs: run.startEvent.rttMs, finishRttMs: run.finishEvent.rttMs,
      finishAt: run.finishEvent.t, finishToServerMs: run.finishEvent.receivedAt - run.finishEvent.t,
      startFrameMs: run.startEvent.frameMs, startCamera: run.startEvent.camera,
      frameMs: run.finishEvent.frameMs, audio: run.startEvent.audio, camera: run.finishEvent.camera,
      date: new Date().toISOString() };
    broadcast(room, room.result);
    const { syncMs, startRttMs, finishRttMs, finishToServerMs, startFrameMs, startCamera, frameMs, audio, camera } = room.result;
    log('run_result', room, undefined, run.id, {
      duration, syncMs, startRttMs, finishRttMs, finishToServerMs, startFrameMs, startCamera, frameMs, audio, camera,
      startSyncMs: room.result.startSyncMs, finishSyncMs: room.result.finishSyncMs,
      startConnected: open(room.start.socket), finishConnected: open(room.finish.socket),
    });
  }

  function onRunMessage(room, role, socket, message) {
    if (message.type === 'prepare' && role === 'start') {
      if (room.run || !open(room.finish?.socket) || !room.finish.ready
        || ![60, 100].includes(message.distance) || !['countdown', 'random', 'touch', 'sound', 'flying'].includes(message.mode)) {
        log('prepare_rejected', room, role, room.run?.id, {
          active: Boolean(room.run), finishConnected: Boolean(open(room.finish?.socket)), ready: Boolean(room.finish?.ready),
        });
        return send(socket, { type: 'error', text: 'Финиш ещё не готов или попытка уже идёт.' });
      }
      const cue = now() + ([5, 10, 20].includes(message.lead) ? message.lead * 1000 : 1800);
      const go = ['touch', 'sound', 'flying'].includes(message.mode) ? null
        : cue + (message.mode === 'countdown' ? 3000 : setDelayMs + 1300 + Math.random() * 1100);
      room.run = { id: id(), cue, go, mode: message.mode, distance: message.distance, armed: false,
        athlete: typeof message.athlete === 'string' ? message.athlete.trim().slice(0, 40) : '' };
      const series = message.series;
      if (series && typeof series.id === 'string' && /^[0-9a-f-]{36}$/.test(series.id)
        && Number.isInteger(series.index) && Number.isInteger(series.total)
        && series.index >= 0 && series.index < series.total && series.total <= 100) {
        room.run.series = { id: series.id, index: series.index, total: series.total };
      }
      room.result = null;
      room.attempts = [...(room.attempts ?? []).slice(-15), room.run.id];
      log('run_prepared', room, role, room.run.id, { cue, go, mode: room.run.mode, distance: room.run.distance });
      return broadcast(room, { type: 'prepare', run: room.run });
    }
    const run = room.run;
    if (!['armed', 'cancel', 'event'].includes(message.type)) return;
    if (!run || message.id !== run.id) {
      log('message_outside_run', room, role, room.result?.id ?? run?.id, { type: message.type });
      return;
    }
    if (message.type === 'armed') {
      if (role !== 'finish' || run.armed || now() >= run.cue - 300) {
        return log('arm_rejected', room, role, run.id, { armed: run.armed, untilCueMs: run.cue - now() });
      }
      run.armed = true;
      run.armedAt = now();
      log('run_armed', room, role, run.id, { untilCueMs: run.cue - run.armedAt });
      return broadcast(room, { type: 'armed', id: run.id });
    }
    if (message.type === 'cancel') {
      room.run = null;
      const reason = typeof message.reason === 'string' && Object.hasOwn(cancelReasons, message.reason)
        ? message.reason : 'manual';
      log('run_cancelled', room, role, run.id, { reason, hasStart: Boolean(run.startEvent), hasFinish: Boolean(run.finishEvent) });
      const text = cancelReasons[reason].replace('{role}', role === 'finish' ? 'на финише' : 'на старте');
      return broadcast(room, { type: 'cancelled', id: run.id, text });
    }
    const rttMs = message.rttMs ?? message.syncMs * 2;
    const detail = {
      t: Number.isFinite(message.t) ? message.t : undefined,
      syncMs: Number.isFinite(message.syncMs) ? message.syncMs : undefined,
      rttMs: Number.isFinite(rttMs) ? rttMs : undefined,
      frameMs: Number.isFinite(message.frameMs) ? message.frameMs : undefined,
      audio: ['touch', 'sound', 'output', 'estimated'].includes(message.audio) ? message.audio : undefined,
      camera: ['capture', 'presentation'].includes(message.camera) ? message.camera : undefined,
      receivedAt: now(),
    };
    const rejected = reason => log('event_rejected', room, role, run.id, { ...detail, reason });
    if (!run.armed) return rejected('unarmed');
    if (!Number.isFinite(message.t)) return rejected('timestamp');
    if (!Number.isFinite(message.syncMs) || message.syncMs < 0 || message.syncMs > 500) return rejected('clock');
    if (!Number.isFinite(rttMs) || rttMs < 0 || rttMs > 1000) return rejected('rtt');

    const manualStart = run.go === null;
    const earliestStart = run.mode === 'touch' ? run.armedAt : run.cue;
    const validFrame = detail.camera && message.frameMs > 0 && message.frameMs <= 85 && Number.isFinite(message.frameMs);
    if (role === 'start') {
      if (run.startEvent) return rejected('duplicate');
      if (run.mode === 'flying' ? !validFrame : manualStart ? message.audio !== run.mode
        : !['output', 'estimated'].includes(message.audio)) return rejected(run.mode === 'flying' ? 'frame' : 'audio');
      if (manualStart ? message.t < earliestStart - message.syncMs
        || message.t > Math.min(now() + message.syncMs + (run.mode === 'sound' ? 15 : 0), run.cue + 60_000)
        : Math.abs(message.t - run.go) >= 900) return rejected('start_window');
      run.startEvent = { t: message.t, syncMs: message.syncMs, rttMs, audio: detail.audio };
      if (run.mode === 'flying') Object.assign(run.startEvent, { camera: message.camera, frameMs: message.frameMs });
      if (manualStart) {
        if (run.finishEvent?.t < message.t) {
          log('finish_discarded', room, 'finish', run.id, { finishT: run.finishEvent.t, startT: message.t });
          run.finishEvent = null;
        }
        broadcast(room, { type: 'started', id: run.id, t: message.t });
      }
    } else {
      if (run.finishEvent) return rejected('duplicate');
      if (!validFrame) return rejected('frame');
      const earliestFinish = run.go !== null ? run.go - 200 : (run.startEvent?.t ?? earliestStart);
      if (message.t < earliestFinish || (run.go !== null && message.t >= run.go + 60_000)
        || message.t > now() + 1000) return rejected('finish_window');
      run.finishEvent = { t: message.t, receivedAt: now(), syncMs: message.syncMs, rttMs,
        camera: message.camera, frameMs: message.frameMs };
    }
    log('event_accepted', room, role, run.id, detail);
    finishRun(room);
  }

  function recordClient(room, role, message, time) {
    if (!diagnostics) return;
    // Count telemetry per room across reconnects, independently of timing messages.
    if (!room.telemetry || time - room.telemetry.since >= 60_000) room.telemetry = { since: time, count: 0 };
    if (room.telemetry.count >= 240) return;
    room.telemetry.count += 1;
    const item = clientDiagnostics(message);
    if (!item) return;
    const runId = typeof message.id === 'string' && room.attempts?.includes(message.id) ? message.id : undefined;
    if (item.event === 'model_ready') Object.assign(item.data, poseVersion);
    if (Number.isFinite(message.at) && Math.abs(message.at - Date.now()) < 86_400_000) item.data.clientAt = message.at;
    log(item.event, room, role, runId, item.data, 'browser');
  }

  wss.on('connection', socket => {
    socket.alive = true;
    socket.on('error', () => {
      if (socket.session) log('socket_error', socket.session.room, socket.session.role, socket.session.room.run?.id);
      socket.terminate();
    });
    socket.on('pong', () => { socket.alive = true; });
    socket.on('message', raw => {
      const t1 = now();
      let message;
      try { message = JSON.parse(raw); } catch { return; }
      if (!message || typeof message !== 'object') return;
      if (message.type === 'sync' && Number.isFinite(message.t0)) {
        if (socket.session) socket.session.room.touched = t1;
        return send(socket, { type: 'sync', t0: message.t0, t1, t2: now() });
      }
      if (!socket.session) return attach(socket, message);
      const { room, role } = socket.session;
      if (room[role].socket !== socket) return;
      if (message.type === 'diagnostic') return recordClient(room, role, message, t1);
      room.touched = t1;
      if (role === 'finish' && message.type === 'ready') {
        const ready = message.ready === true;
        if (room.finish.ready !== ready) log('finish_ready', room, role, room.run?.id, { ready });
        room.finish.ready = ready;
        return status(room);
      }
      onRunMessage(room, role, socket, message);
    });
    socket.on('close', code => {
      const session = socket.session;
      if (!session || session.room[session.role].socket !== socket) return;
      log('socket_closed', session.room, session.role, session.room.run?.id, { code });
      session.room[session.role].socket = null;
      status(session.room);
    });
  });

  const sweep = setInterval(() => {
    const t = now();
    for (const [code, room] of rooms) {
      if (room.run && ((!room.run.armed && t >= room.run.cue)
        || t > (room.run.go ?? room.run.startEvent?.t ?? room.run.cue) + 90_000)) {
        log('run_timeout', room, undefined, room.run.id, {
          armed: room.run.armed, hasStart: Boolean(room.run.startEvent), hasFinish: Boolean(room.run.finishEvent),
        });
        broadcast(room, { type: 'cancelled', id: room.run.id, text: 'Попытка истекла. Проверь связь и повтори.' });
        room.run = null;
      }
      if (t - room.touched > 7_200_000) {
        room.start.socket?.close(4002, 'Room expired');
        room.finish?.socket?.close(4002, 'Room expired');
        rooms.delete(code);
      }
    }
    for (const socket of wss.clients) {
      if (!socket.alive) socket.terminate();
      else { socket.alive = false; socket.ping(); }
    }
  }, 5000).unref();
  server.on('close', () => clearInterval(sweep));
  server.on('listening', () => log('server_started', undefined, undefined, undefined, poseVersion));
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const host = process.env.HOST || '127.0.0.1';
  const port = Number(process.env.PORT || 4173);
  const { TLS_CERT_FILE, TLS_KEY_FILE, PUBLIC_ORIGIN } = process.env;
  if (Boolean(TLS_CERT_FILE) !== Boolean(TLS_KEY_FILE)) throw new Error('Provide both TLS_CERT_FILE and TLS_KEY_FILE');
  const tls = TLS_CERT_FILE ? { cert: readFileSync(TLS_CERT_FILE), key: readFileSync(TLS_KEY_FILE) } : undefined;
  const storage = createDiagnostics(process.env.STVOR_DIAGNOSTICS_DIR || fileURLToPath(new URL('./.diagnostics', ROOT)));
  const diagnostics = process.env.STVOR_DIAGNOSTICS === 'off' ? undefined : storage;
  const server = createTimerServer({ origin: PUBLIC_ORIGIN, tls, diagnostics });
  server.on('close', () => void storage.close());
  server.listen(port, host, () => {
    console.log(`Track Clock listening at ${tls ? 'https' : 'http'}://${host}:${server.address().port}`);
  });
}
