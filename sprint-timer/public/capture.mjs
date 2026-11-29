const maxClips = 24;
const maxDuration = 120_000;
let database;

function recordings() {
  database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('stvor-recordings', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('clips', { keyPath: ['id', 'role'] }).createIndex('date', 'date');
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); database = null; };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  }).catch(error => {
    database = null;
    throw error;
  });
  return database;
}

export function recordAttempt(stream, diagnostic = () => {}) {
  const Recorder = window.MediaRecorder;
  if (!Recorder || !stream?.getVideoTracks().some(track => track.readyState === 'live')) {
    diagnostic('recording_failed', { reason: Recorder ? 'recording_no_track' : 'unsupported' });
    return;
  }
  const mimeType = ['video/mp4', 'video/webm;codecs=vp8', 'video/webm']
    .find(type => Recorder.isTypeSupported?.(type));
  const options = mimeType ? [{ videoBitsPerSecond: 1_200_000, mimeType }, {}] : [{}];
  for (const settings of options) {
    let recorder;
    try { recorder = new Recorder(stream, settings); } catch { continue; }
    const chunks = [];
    let timeout;
    let finish;
    const clip = new Promise(resolve => {
      finish = resolve;
      recorder.ondataavailable = event => {
        if (event.data.size) chunks.push(event.data);
      };
      recorder.onstop = () => {
        clearTimeout(timeout);
        const type = recorder.mimeType || chunks[0]?.type;
        resolve(chunks.length ? new Blob(chunks, { type }) : null);
      };
      recorder.onerror = () => {
        clearTimeout(timeout);
        diagnostic('recording_failed', { reason: 'recording_interrupted' });
        resolve(null);
      };
    });
    const stop = () => {
      clearTimeout(timeout);
      try {
        if (recorder.state !== 'inactive') recorder.stop();
      } catch {
        diagnostic('recording_failed', { reason: 'recording_interrupted' });
        finish(null);
      }
      return clip;
    };
    try { recorder.start(); } catch { continue; }
    timeout = setTimeout(stop, maxDuration);
    diagnostic('recording_started');
    return stop;
  }
  diagnostic('recording_failed', { reason: 'recording_start' });
}

export async function storeReplay({ id, role, photos, video, diagnostic }) {
  if (!photos?.length && !video?.size) return;
  const db = await recordings();
  const transaction = db.transaction('clips', 'readwrite');
  const clips = transaction.objectStore('clips');
  clips.put({ id, role, photos, video, diagnostic, date: Date.now() });
  const cursor = clips.index('date').openCursor(null, 'prev');
  let count = 0;
  cursor.onsuccess = () => {
    if (!cursor.result) return;
    if (++count > maxClips) cursor.result.delete();
    cursor.result.continue();
  };
  await new Promise((resolve, reject) => {
    transaction.oncomplete = resolve;
    transaction.onabort = () => reject(transaction.error);
  });
}

export async function listDiagnosticClips() {
  const db = await recordings();
  return new Promise((resolve, reject) => {
    const entries = [];
    const request = db.transaction('clips').objectStore('clips').index('date').openCursor(null, 'prev');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return resolve(entries);
      const { id, role, date, diagnostic, video } = cursor.value;
      if (diagnostic && video?.size) entries.push({ id, role, date, diagnostic });
      cursor.continue();
    };
  });
}

export async function loadReplay(id, role) {
  const db = await recordings();
  return new Promise((resolve, reject) => {
    const request = db.transaction('clips').objectStore('clips').get([id, role]);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
