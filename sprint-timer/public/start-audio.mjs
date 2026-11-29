export const setDelayMs = 3000;

export function audioClock(audio, now) {
  const currentTime = audio.currentTime;
  const stamp = audio.getOutputTimestamp?.();
  const ageMs = stamp?.performanceTime > 0 ? now - stamp.performanceTime : undefined;
  const contextAgeMs = (currentTime - stamp?.contextTime) * 1000;
  const observed = Number.isFinite(ageMs) && ageMs >= -30 && ageMs <= 300
    && contextAgeMs >= -30 && contextAgeMs <= 300
    && Math.abs(contextAgeMs - ageMs) <= 300;
  const origin = observed ? stamp.performanceTime - stamp.contextTime * 1000 : now - currentTime * 1000;
  return {
    observed, ageMs, currentTime,
    toAudio: time => (time - origin) / 1000,
    toLocal: time => origin + time * 1000,
  };
}

let context;
let clips;

export async function openAudio({ playback = true } = {}) {
  if (navigator.audioSession) {
    // On iOS, the default Web Audio category follows the Ring/Silent switch.
    navigator.audioSession.type = playback ? 'playback' : 'auto';
  }
  const Audio = window.AudioContext || window.webkitAudioContext;
  context ??= new Audio({ latencyHint: 'interactive' });
  const source = context.createBufferSource();
  source.buffer = context.createBuffer(1, 1, context.sampleRate);
  source.connect(context.destination);
  source.onended = () => source.disconnect();
  source.start();
  let timer;
  try {
    await Promise.race([
      context.resume(),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Audio resume timed out')), 3000); }),
    ]);
    if (context.state !== 'running') throw new Error('Audio unavailable');
    return context;
  } finally {
    clearTimeout(timer);
  }
}

export function loadStartClips(audio) {
  clips ??= Promise.all(['marks', 'set', 'shot'].map(async name => {
    const response = await fetch(`/audio/${name}.wav`, { signal: AbortSignal.timeout(6000) });
    if (!response.ok) throw new Error('Start clip unavailable');
    return audio.decodeAudioData(await response.arrayBuffer());
  })).catch(error => {
    clips = null;
    throw error;
  });
  return clips;
}

export function scheduleStart(audio, mode, first, go, buffers, nodes) {
  function clip(buffer, at) {
    const source = audio.createBufferSource();
    source.buffer = buffer;
    source.connect(audio.destination);
    source.onended = () => source.disconnect();
    nodes.push(source);
    source.start(at);
  }

  function tone(at, hz, length) {
    const oscillator = audio.createOscillator();
    const gain = audio.createGain();
    oscillator.frequency.value = hz;
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(0.7, at + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.001, at + length);
    oscillator.connect(gain).connect(audio.destination);
    oscillator.onended = () => { oscillator.disconnect(); gain.disconnect(); };
    nodes.push(oscillator);
    oscillator.start(at);
    oscillator.stop(at + length);
  }

  if (mode === 'random') {
    const [marks, set, shot] = buffers;
    clip(marks, first);
    clip(set, first + setDelayMs / 1000);
    clip(shot, go);
  } else {
    for (let step = 0; step < 3; step++) tone(first + step, 540, 0.11);
    tone(go, 970, 0.26);
  }
}

export function stopSounds(nodes) {
  for (const node of nodes.splice(0)) {
    try { node.stop(); } catch { node.disconnect(); }
  }
}
