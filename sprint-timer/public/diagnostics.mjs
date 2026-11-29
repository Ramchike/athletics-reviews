export function browserDiagnostics(send) {
  const backlog = [];
  let scope;
  let online = false;

  function flush() {
    if (!online) return;
    while (backlog.length && send(backlog[0])) backlog.shift();
  }

  return {
    bind(id) {
      if (scope && id !== scope) backlog.length = 0;
      scope = id;
      online = Boolean(id);
      flush();
    },
    disconnect() { online = false; },
    clear() { online = false; scope = undefined; backlog.length = 0; },
    log(event, data, id) {
      if (!scope) return;
      if (backlog.length >= 64) backlog.shift();
      backlog.push({ type: 'diagnostic', event, data, id, at: Date.now() });
      flush();
    },
  };
}

export function cameraErrorName(error, stage) {
  if (error?.name === 'NotAllowedError') return 'permissions';
  if (error?.name === 'NotFoundError') return 'no_device';
  if (error?.name === 'NotReadableError') return 'device_busy';
  return stage;
}
