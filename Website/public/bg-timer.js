// Heartbeat worker: browsers throttle timers in a hidden tab, but not in a worker.
let t = null;
onmessage = e => {
  if (e.data === 'start') { clearInterval(t); t = setInterval(() => postMessage(1), 1000); }
  else if (e.data === 'stop') { clearInterval(t); t = null; }
};
