// This project's running test trees, recorded by whoever started them (verify.js for a gate's test group, scripts/test.js for
// `npm test`), so the load guard (lib/load-guard.js) can find them by recorded pid and start time and never by name or pattern.
// One file per run in <stateDir>/run/tests/: { v, kind: 'gate' | 'npm-test', task, owner, ownerStart, root, rootStart, group, background,
// target, at }. owner: the process that started the tree (verify.js, scripts/test.js), root: the tree's first process (with group: the
// leader of its own process group). <file>.paused exists while the guard holds the tree stopped: the owner's time limit does not count
// that time. Every write is best effort: a run that cannot record itself only goes without the guard. No dependencies.
const fs = require('fs');
const path = require('path');

// A start time as `ps` prints it follows the caller's language and time zone: what another process must compare is read in these.
const stableEnv = () => ({ ...process.env, LC_ALL: 'C', TZ: 'UTC0' });

const dirOf = (stateDir) => path.join(stateDir, 'run', 'tests');
const pausedMark = (file) => `${file}.paused`;
const isPaused = (file) => { try { return Boolean(file) && fs.existsSync(pausedMark(file)); } catch { return false; } };

// Records a run; returns its file ('' when it could not be written).
const register = (stateDir, entry) => {
  try {
    const dir = dirOf(stateDir);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${entry.kind}-${entry.root}.json`);
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify({ v: 1, ...entry, at: entry.at || new Date().toISOString() })}\n`);
    fs.renameSync(temp, file);
    return file;
  } catch { return ''; }
};

const unregister = (file) => {
  if (!file) return;
  for (const name of [file, pausedMark(file)]) { try { fs.rmSync(name, { force: true }); } catch { /* left for the guard, which drops a dead one */ } }
};

const setPaused = (file, on) => {
  try { if (on) fs.writeFileSync(pausedMark(file), `${new Date().toISOString()}\n`); else fs.rmSync(pausedMark(file), { force: true }); } catch { /* best effort */ }
};

const list = (stateDir) => {
  let names = [];
  try { names = fs.readdirSync(dirOf(stateDir)).filter((name) => name.endsWith('.json')); } catch { return []; }
  const out = [];
  for (const name of names) {
    const file = path.join(dirOf(stateDir), name);
    try {
      const entry = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (entry && Number.isInteger(entry.root) && entry.root > 1 && ['gate', 'npm-test'].includes(entry.kind)) out.push({ ...entry, file });
    } catch { /* half written: read at the next tick */ }
  }
  return out;
};

// Paused time is left out of a time limit: call tick() often; it returns the ms the run was paused since the last call. counts() says
// whether a pause still counts as one (the owner passes "a live server holds it": a mark left by a dead server is no pause).
const pausedClock = (file, now = Date.now, counts = () => true) => {
  let last = now();
  return () => { const at = now(); const ms = isPaused(file) && counts() ? at - last : 0; last = at; return ms; };
};

module.exports = { stableEnv, dirOf, pausedMark, isPaused, register, unregister, setPaused, list, pausedClock };
