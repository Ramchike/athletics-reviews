import { appendFile, mkdir, readdir, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';

const dayMs = 86_400_000;
const maxBytes = 16 * 1024 * 1024;
const dateKey = time => new Date(time).toISOString().slice(0, 10);

export async function pruneDiagnostics(directory, time = Date.now()) {
  const oldest = dateKey(time - 6 * dayMs);
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isFile() && /^\d{4}-\d{2}-\d{2}\.ndjson$/.test(entry.name) && entry.name.slice(0, 10) < oldest) {
      await unlink(join(directory, entry.name));
    }
  }
}

export function createDiagnostics(directory) {
  let day;
  let bytes = 0;
  let queue = Promise.resolve();
  let pending = 0;
  let lastWarning = -Infinity;
  const warn = code => {
    const time = Date.now();
    if (time - lastWarning < 60_000) return;
    lastWarning = time;
    console.error(JSON.stringify({ source: 'diagnostics', event: 'write_or_cleanup_failed', code }));
  };
  const ready = mkdir(directory, { recursive: true, mode: 0o700 });
  const cleanup = () => ready.then(() => pruneDiagnostics(directory)).catch(error => warn(error.code));
  queue = cleanup();
  const sweep = setInterval(cleanup, 15 * 60_000).unref();

  function log(entry) {
    if (pending >= 128) return warn('QUEUE_FULL');
    const ts = new Date().toISOString();
    const line = JSON.stringify({ v: 1, ts, ...entry }) + '\n';
    const size = Buffer.byteLength(line);
    pending += 1;
    queue = queue.then(async () => {
      await ready;
      const date = ts.slice(0, 10);
      const path = join(directory, date + '.ndjson');
      if (date !== day) {
        bytes = await stat(path).then(info => info.size, error => {
          if (error.code === 'ENOENT') return 0;
          throw error;
        });
        day = date;
      }
      if (bytes + size > maxBytes) return warn('DAILY_LIMIT');
      await appendFile(path, line, { mode: 0o600 });
      bytes += size;
    }).catch(error => warn(error.code)).finally(() => { pending -= 1; });
  }

  return { log, flush: () => queue, close: () => { clearInterval(sweep); return queue; } };
}

const fields = {
  camera_open: ['facing', 'width', 'height', 'fps', 'elapsedMs'],
  model_ready: ['elapsedMs', 'inputWidth'],
  camera_failed: ['reason'],
  camera_stopped: [],
  line_check: ['enabled', 'line', 'slope', 'direction'],
  frame_window: ['windowMs', 'frames', 'skipped', 'badStamp', 'pose', 'torso', 'preGate', 'over85',
    'meanModelMs', 'maxModelMs', 'meanFrameMs', 'maxFrameMs', 'maxCallbackMs', 'camera', 'line', 'slope', 'direction', 'frameT', 'check'],
  line_crossing: ['camera', 'frameMs', 'line', 'slope', 'direction', 'beforeX', 'afterX', 'beforeY', 'afterY',
    't', 'modelMs', 'interpolationWaitMs', 'callbackDelayMs', 'frameWorkMs', 'check', 'over85'],
  finish_setup: ['ready', 'line', 'slope', 'direction'],
  prepare_clock: ['rttMs', 'syncMs', 'offsetMs', 'samples', 'clockOk', 'hidden', 'onTimer', 'ready', 'hasCamera'],
  start_setup_failed: ['reason', 'mode'],
  audio_schedule: ['audio', 'marginMs', 'expectedMarginMs', 'stampAgeMs', 'leadMs', 'reason'],
  event_send: ['audio', 'camera', 'frameMs', 't', 'syncMs', 'rttMs', 'sent', 'localDelayMs'],
  result_received: ['arrivalMs', 'restored'],
  replay_failed: [],
  recording_started: [],
  recording_failed: ['reason'],
  recording_saved: ['bytes'],
  result_voice_failed: [],
  socket_resumed: ['code'],
  visibility: ['hidden'],
  client_error: ['reason'],
};
const enums = {
  camera: ['capture', 'presentation'],
  audio: ['output', 'estimated', 'touch', 'sound'],
  mode: ['flying', 'touch', 'sound', 'random', 'countdown'],
  facing: ['user', 'environment', 'left', 'right'],
  reason: ['unsupported', 'get_media', 'play', 'wasm', 'model', 'inference', 'frame_processing', 'track_ended',
    'not_running', 'late', 'interrupted', 'audio', 'microphone', 'camera', 'script', 'promise', 'socket_message',
    'permissions', 'no_device', 'device_busy', 'recording_no_track', 'recording_start', 'recording_interrupted', 'recording_empty'],
};
const booleans = new Set(['enabled', 'check', 'clockOk', 'hidden', 'onTimer', 'ready', 'hasCamera', 'sent', 'restored']);

export function clientDiagnostics(message) {
  if (typeof message.event !== 'string' || !Object.hasOwn(fields, message.event)) return;
  const data = {};
  for (const key of fields[message.event]) {
    const value = message.data?.[key];
    if (Object.hasOwn(enums, key) ? enums[key].includes(value)
      : booleans.has(key) ? typeof value === 'boolean' : Number.isFinite(value) && Math.abs(value) <= 1e10) {
      data[key] = value;
    }
  }
  const { trace, traceId } = message.data ?? {};
  if (['line_check', 'line_crossing', 'frame_window', 'recording_started', 'recording_failed', 'recording_saved'].includes(message.event)
    && typeof traceId === 'string' && /^[0-9a-f-]{36}$/.test(traceId)) data.traceId = traceId;
  if (message.event === 'frame_window' && Array.isArray(trace)) {
    data.trace = trace.slice(0, 120).filter(row => Array.isArray(row) && row.length === 4
      && Number.isInteger(row[0]) && row[0] >= 0 && row[0] <= 60_000
      && row.slice(1, 3).every(value => value === null || (Number.isInteger(value) && Math.abs(value) <= 5000))
      && Number.isInteger(row[3]) && row[3] >= 0 && row[3] <= 3);
  }
  return { event: message.event, data };
}
