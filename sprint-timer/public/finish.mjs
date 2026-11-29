import { FilesetResolver, PoseLandmarker } from './vendor/vision_bundle.mjs';
import { cropAroundLine, crossing, torsoPoint } from './timing.mjs';
import { projectX } from './line.mjs';
import { cameraErrorName } from './diagnostics.mjs';

function markCrossing(context, { line, slope }, point) {
  const { width, height } = context.canvas;
  context.fillStyle = '#e5fa78';
  context.beginPath();
  context.moveTo((line - slope / 2) * width, 0);
  context.lineTo((line + slope / 2) * width, height);
  context.strokeStyle = '#e5fa78';
  context.lineWidth = 2;
  context.stroke();
  context.beginPath();
  context.arc(point.x * width, point.y * height, 5, 0, Math.PI * 2);
  context.fillStyle = '#fa8d69';
  context.fill();
}

export async function watchFinish(video, handlers) {
  const { diagnostic = () => {} } = handlers;
  const focus = new URLSearchParams(location.search).get('finish-focus') === '1';
  let stage = 'unsupported';
  let stream;
  let model;
  let captureFps;
  let began = performance.now();
  try {
    if (!navigator.mediaDevices?.getUserMedia || !video.requestVideoFrameCallback) {
      throw new Error('Для камеры открой HTTPS в браузере с поддержкой захвата кадров.');
    }
    stage = 'get_media';
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, frameRate: { ideal: 60 } },
      audio: false,
    });
    stage = 'play';
    video.srcObject = stream;
    await video.play();
    const { facingMode: facing, frameRate: fps } = stream.getVideoTracks()[0].getSettings();
    captureFps = fps;
    diagnostic('camera_open', { facing, fps, width: video.videoWidth, height: video.videoHeight,
      elapsedMs: performance.now() - began });
    stage = 'wasm';
    began = performance.now();
    const files = await FilesetResolver.forVisionTasks('/vendor/wasm');
    stage = 'model';
    model = await PoseLandmarker.createFromOptions(files, {
      baseOptions: { modelAssetPath: '/pose.task' },
      runningMode: 'VIDEO',
      numPoses: 1,
      ...(focus && { minPoseDetectionConfidence: 0.35, minPosePresenceConfidence: 0.35 }),
    });
    diagnostic('model_ready', { elapsedMs: performance.now() - began, inputWidth: 640 });
  } catch (error) {
    stream?.getTracks().forEach(track => track.stop());
    video.srcObject = null;
    diagnostic('camera_failed', { reason: cameraErrorName(error, stage) });
    throw error;
  }

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  const focusCanvas = focus ? document.createElement('canvas') : null;
  const focusContext = focusCanvas?.getContext('2d');
  const priorFrame = document.createElement('canvas');
  const priorContext = priorFrame.getContext('2d');
  let previous;
  let frameId;
  let latest = { captureFps };
  let active = true;
  let captureMode;
  let lastArmed;
  let lastMetricsAt = performance.now();
  let framesSinceMetrics = 0;
  let window;
  let lastFrameT;
  let lastPresented;

  function flushWindow(now) {
    if (!window) return;
    const { config, at, camera, frames, modelTotal, intervals, frameTotal, ...metrics } = window;
    diagnostic('frame_window', {
      ...metrics, frames, camera, line: config.line, slope: config.slope, direction: config.direction, windowMs: now - at,
      meanModelMs: frames ? modelTotal / frames : undefined,
      meanFrameMs: intervals ? frameTotal / intervals : undefined,
      traceId: config.traceId,
      check: Boolean(config.traceId),
    }, config.runId);
    window = null;
  }

  const next = (now, metadata) => {
    if (!active) return;
    frameId = video.requestVideoFrameCallback(next);
    const hasCapture = Number.isFinite(metadata.captureTime);
    const camera = hasCapture ? 'capture' : 'presentation';
    const t = hasCapture ? metadata.captureTime : metadata.presentationTime;
    const config = handlers.config();
    if (captureMode !== camera || config.runId !== lastArmed
      || (window && (config.line !== window.config.line || config.slope !== window.config.slope || config.direction !== window.config.direction))) {
      previous = null;
      flushWindow(now);
      lastPresented = lastFrameT = undefined;
    }
    captureMode = camera;
    lastArmed = config.runId;
    if (window && (now - window.at >= 2000 || window.trace.length >= 120)) flushWindow(now);
    if (config.runId && !window) {
      window = { config, at: now, camera, frames: 0, skipped: 0, badStamp: 0, pose: 0, torso: 0,
        preGate: 0, over85: 0, modelTotal: 0, maxModelMs: 0, frameTotal: 0, maxFrameMs: 0,
        intervals: 0, maxCallbackMs: 0, trace: [] };
    }
    if (window) {
      const gap = t - lastFrameT;
      if (gap > 0 && Number.isFinite(gap)) {
        window.intervals += 1;
        window.frameTotal += gap;
        window.maxFrameMs = Math.max(window.maxFrameMs, gap);
        if (gap > 85) window.over85 += 1;
      }
      if (Number.isFinite(t)) lastFrameT = t;
      const skipped = metadata.presentedFrames - lastPresented - 1;
      if (skipped > 0) window.skipped += skipped;
      lastPresented = metadata.presentedFrames;
      if (Number.isFinite(metadata.presentationTime)) {
        window.maxCallbackMs = Math.max(window.maxCallbackMs, now - metadata.presentationTime);
      }
    }
    if (!Number.isFinite(t) || t <= (previous?.t ?? -Infinity)) {
      if (window) window.badStamp += 1;
      return;
    }
    let stage = 'frame_processing';
    try {
      const width = Math.min(640, video.videoWidth);
      const height = Math.round(width * video.videoHeight / video.videoWidth);
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      ctx.drawImage(video, 0, 0, width, height);
      const crop = focus ? cropAroundLine(video.videoWidth, config.line, 0.65) : null;
      if (crop) {
        const focusWidth = Math.min(640, crop.width);
        const focusHeight = Math.round(video.videoHeight * focusWidth / crop.width);
        if (focusCanvas.width !== focusWidth || focusCanvas.height !== focusHeight) {
          focusCanvas.width = focusWidth;
          focusCanvas.height = focusHeight;
        }
        focusContext.drawImage(video, crop.left, 0, crop.width, video.videoHeight, 0, 0, focusWidth, focusHeight);
      }
      const began = performance.now();
      stage = 'inference';
      const pose = model.detectForVideo(focusCanvas ?? canvas, now).landmarks[0];
      stage = 'frame_processing';
      const modelMs = performance.now() - began;
      const detected = pose ? torsoPoint(pose, config.direction, config.slope / (crop ? crop.width / video.videoWidth : 1)) : null;
      const point = detected && crop
        ? { ...detected, x: (crop.left + detected.x * crop.width) / video.videoWidth }
        : detected;
      if (window) {
        window.frames += 1;
        window.modelTotal += modelMs;
        window.maxModelMs = Math.max(window.maxModelMs, modelMs);
        if (pose) window.pose += 1;
        if (point) window.torso += 1;
        if (t < config.go) window.preGate += 1;
        window.frameT ??= t;
        window.trace.push([
          Math.round(t - window.frameT),
          point ? Math.round(point.x * 1000) : null,
          point ? Math.round(point.y * 1000) : null,
          Number(Boolean(pose)) + (t < config.go ? 2 : 0),
        ]);
      }
      latest = { ...latest, camera, modelMs, point, pose: Boolean(pose) };
      handlers.position?.(point);
      if (handlers.pose && (!config.runId || config.traceId)) {
        handlers.pose(pose, width, height, crop && {
          offset: crop.left / video.videoWidth, scale: crop.width / video.videoWidth,
        });
      }
      framesSinceMetrics += 1;
      if (now - lastMetricsAt >= 450) {
        latest.fps = Math.round(framesSinceMetrics * 1000 / (now - lastMetricsAt)) || null;
        lastMetricsAt = now;
        framesSinceMetrics = 0;
        handlers.metrics(latest);
      }
      if (!point || !config.runId || t < config.go) {
        previous = null;
        return;
      }
      const after = { t, x: point.x, y: point.y };
      const crossed = crossing(previous, after, config.line, config.direction, config.slope);
      const straddles = previous && (projectX(previous, config.slope) - config.line) * config.direction < 0
        && (projectX(after, config.slope) - config.line) * config.direction >= 0;
      if (straddles) {
        diagnostic('line_crossing', { camera, frameMs: t - previous.t, line: config.line, slope: config.slope,
          direction: config.direction, beforeX: previous.x, afterX: after.x, t: crossed ?? undefined, modelMs,
          beforeY: previous.y, afterY: after.y,
          interpolationWaitMs: crossed === null ? undefined : t - crossed,
          callbackDelayMs: now - t, frameWorkMs: performance.now() - now,
          check: Boolean(config.traceId), traceId: config.traceId, over85: t - previous.t > 85 }, config.runId);
      }
      if (crossed !== null) {
        flushWindow(now);
        markCrossing(priorContext, config, previous);
        markCrossing(ctx, config, point);
        handlers.crossed({ t: crossed, camera, frameMs: t - previous.t,
          photos: [priorFrame.toDataURL('image/jpeg', 0.78), canvas.toDataURL('image/jpeg', 0.78)] });
      } else if ((projectX(point, config.slope) - config.line) * config.direction < 0) {
        if (priorFrame.width !== width || priorFrame.height !== height) {
          priorFrame.width = width;
          priorFrame.height = height;
        }
        priorContext.drawImage(canvas, 0, 0);
      }
      previous = after;
    } catch {
      diagnostic('camera_failed', { reason: stage }, config.runId);
      stop();
      handlers.failed('Обработка кадров остановилась. Включи камеру заново.');
    }
  };

  function stop() {
    if (!active) return;
    active = false;
    flushWindow(performance.now());
    diagnostic('camera_stopped');
    video.cancelVideoFrameCallback(frameId);
    stream.getTracks().forEach(track => track.stop());
    video.srcObject = null;
    model.close();
  }

  for (const track of stream.getVideoTracks()) {
    track.addEventListener('ended', () => {
      if (!active) return;
      diagnostic('camera_failed', { reason: 'track_ended' }, lastArmed);
      stop();
      handlers.failed('Камера отключилась. Включи её заново.');
    });
  }
  frameId = video.requestVideoFrameCallback(next);
  return { stop, metrics: () => latest };
}
