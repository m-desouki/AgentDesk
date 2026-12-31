// Internet connection probe for the page's header chip: one `ping` to a public address every few seconds.
// Never blocks the server (async execFile), never runs two pings at once, and stops cleanly with the server.
// The last results give: latency (ms), loss (% of the recent window) and, after FAILS_FOR_DOWN failures in a row, when the outage began.
// No dependencies.
const { execFile } = require('child_process');
const { systemProgram = (name) => name } = require('./platform'); // Windows only: elsewhere the name is enough

const HOST = '1.1.1.1';
const INTERVAL_MS = 10000;
const WINDOW = 10; // results kept
const FAILS_FOR_DOWN = 3;
const KILL_AFTER_MS = 5000;
const SPAWN_FAILURES = ['ENOENT', 'EPERM', 'EACCES'];
// a ping that runs and may not open its socket (a container without the right): no outage either
const MAY_NOT = /operation not permitted|permission denied|missing cap_net_raw/i;

// `-W` is seconds on Linux and milliseconds on macOS/BSD: the same two-second wait needs a different number. Windows has other letters.
const pingArgs = (host, platform = process.platform) => (platform === 'win32' ? ['-n', '1', '-w', '2000', host] : ['-c', '1', '-W', platform === 'linux' ? '2' : '2000', host]);
// Windows writes the word before the number in the language of the computer ("time=14ms", "Zeit<1ms"): only the number counts.
const parseLatency = (text) => {
  const found = /[=<]\s*([\d.]+)\s*ms/i.exec(String(text || ''));
  return found ? Math.max(0, Math.round(Number(found[1]))) : null;
};

const createNetProbe = ({ exec = execFile, host = HOST, intervalMs = INTERVAL_MS, now = Date.now, platform = process.platform, onError = () => {} } = {}) => {
  let results = []; // { ok, ms, at } newest last
  let downSince = null; // ms of the first failure of the current streak, once it reached FAILS_FOR_DOWN
  let timer = null;
  let child = null;
  let running = false;
  let stopped = false;
  let unavailable = false; // ping cannot be started here (missing, or not allowed): the icon stays dim

  const record = (result) => {
    results = [...results, result].slice(-WINDOW);
    let streak = 0;
    for (let i = results.length - 1; i >= 0 && !results[i].ok; i--) streak++;
    if (result.ok) downSince = null;
    else if (streak >= FAILS_FOR_DOWN && downSince === null) downSince = results[results.length - streak].at;
  };

  // A ping that cannot even start is not an outage: say so once, stop probing, and report nothing.
  const giveUp = (error) => {
    if (unavailable) return;
    unavailable = true;
    onError(error);
    if (timer) clearInterval(timer);
    timer = null;
  };

  // One ping; resolves when it has been recorded. A ping still running makes this a no-op.
  const tick = () => {
    if (running || stopped || unavailable) return Promise.resolve(false);
    running = true;
    return new Promise((resolve) => {
      const at = now();
      const finish = (result) => { child = null; running = false; if (!stopped) record({ ...result, at }); resolve(true); };
      try {
        child = exec(platform === 'win32' ? systemProgram('PING.EXE') : 'ping', pingArgs(host, platform), { timeout: KILL_AFTER_MS, encoding: 'utf8', windowsHide: true, env: { ...process.env, LC_ALL: 'C' } }, (error, stdout, stderr) => { // LC_ALL: its words are read
          if (error && (SPAWN_FAILURES.includes(error.code) || MAY_NOT.test(String(stderr || '')))) { giveUp(error); return finish({ ok: false, ms: null }); }
          const ms = error ? null : parseLatency(stdout);
          finish({ ok: !error, ms }); // exit 0 is a reply, also from a ping whose words are not known
        });
      } catch (e) { giveUp(e); finish({ ok: false, ms: null }); }
    });
  };

  const start = () => {
    if (timer || stopped) return;
    tick();
    timer = setInterval(tick, intervalMs);
    timer.unref?.();
  };
  const stop = () => {
    stopped = true;
    if (timer) clearInterval(timer);
    timer = null;
    try { child && child.kill && child.kill(); } catch { /* already gone */ }
  };

  // null until the first answer. ms: the latest successful latency (null while none succeeded); lossPct: failures in the kept window.
  const snapshot = () => {
    if (unavailable || !results.length) return null;
    const lastOk = [...results].reverse().find((r) => r.ok);
    const lossPct = Math.round((results.filter((r) => !r.ok).length / results.length) * 100);
    return { ok: downSince === null, ms: lastOk ? lastOk.ms : null, lossPct, downSince: downSince === null ? null : new Date(downSince).toISOString() };
  };

  return { start, stop, tick, snapshot };
};

// Test hook (replay instance only): MONITOR_NET_FAKE='{"ms":18}' | '{"ms":240,"lossPct":10}' | '{"downSecAgo":180}' fixes what the page gets.
const fakeSnapshot = (text, now = Date.now()) => {
  let fake;
  try { fake = JSON.parse(text); } catch { return null; }
  if (!fake || typeof fake !== 'object') return null;
  const down = Number(fake.downSecAgo) > 0;
  return { ok: !down, ms: down ? null : Number(fake.ms) || 18, lossPct: Number(fake.lossPct) || (down ? 100 : 0), downSince: down ? new Date(now - Number(fake.downSecAgo) * 1000).toISOString() : null };
};

module.exports = { createNetProbe, parseLatency, pingArgs, fakeSnapshot, HOST, INTERVAL_MS, FAILS_FOR_DOWN };
