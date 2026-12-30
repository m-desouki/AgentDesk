// The project's claims registry: which unscoped services (headless Chrome, emulators, simulators) THIS project started.
// The janitor only closes such a service with proof of origin. A live ancestor inside the project is proof while it lives;
// this file is the proof that survives the ancestor: { pid, start time } written while the ancestor was still there (by the
// janitor's observe pass, and by a running gate for its own process tree), or a claim made by hand (`janitor --claim`).
// A pid counts only together with its start time, so a reused pid is never mistaken for the recorded process.
//   state/janitor-claims.json: { procs: { "<pid>": { start, kind, how, at } }, sims: { "<udid>": { start, at, by } } }
const path = require('path');
const { updateJson } = require('./safe-write');
const { readStateJsonOr } = require('./state-file');
const { pidAlive } = require('./file-lock');
const { listWithStart, LSTART_WIDTH, startMs, START_FORMAT } = require('./platform');

const SIM_CLAIM_KEEP_MS = 7 * 24 * 3600 * 1000;
const BOOT_SLACK_MS = 60 * 1000;
const UDID = /^[0-9A-Fa-f]{8}-(?:[0-9A-Fa-f]{4}-){3}[0-9A-Fa-f]{12}$/;

const claimsFile = (stateDir) => path.join(stateDir, 'janitor-claims.json');
const emptyClaims = () => ({ procs: {}, sims: {} });
const shaped = (claims) => ({ procs: (claims && typeof claims.procs === 'object' && claims.procs) || {}, sims: (claims && typeof claims.sims === 'object' && claims.sims) || {} });

const readClaims = (stateDir) => {
  return shaped(readStateJsonOr(claimsFile(stateDir), null));
};

const update = (stateDir, mutate, { alive = pidAlive, now = Date.now() } = {}) => updateJson(claimsFile(stateDir), (raw) => {
  const claims = shaped(raw);
  mutate(claims);
  for (const pid of Object.keys(claims.procs)) if (!alive(Number(pid))) delete claims.procs[pid];
  for (const [udid, sim] of Object.entries(claims.sims)) if (now - (Date.parse(sim.at) || 0) > SIM_CLAIM_KEEP_MS) delete claims.sims[udid];
  return claims;
}, emptyClaims, { onCorrupt: 'reset' });

// procs = [{ pid, start, kind }]; entries without a start time prove nothing and are skipped. Returns how many were new.
const recordProcs = (stateDir, procs, how, options) => {
  const known = readClaims(stateDir).procs;
  const fresh = procs.filter((p) => p.start && !(known[p.pid] && known[p.pid].start === p.start));
  if (!fresh.length) return 0;
  const at = new Date().toISOString();
  update(stateDir, (claims) => { for (const p of fresh) claims.procs[p.pid] = { start: p.start, kind: p.kind, how, at }; }, options);
  return fresh.length;
};

// start = the start time of the simulator's launchd_sim now, or '' when it is not booted yet (claimed before booting).
const claimSim = (stateDir, udid, start, by = '', options) => update(stateDir, (claims) => { claims.sims[udid] = { start, at: new Date().toISOString(), by }; }, options);

// A claim made before the simulator booted covers its NEXT boot only. The first time that boot is seen its start time is written
// into the claim, so a later boot (the owner's own) is not covered. sims = [{ udid, start }] as booted now. Returns the udids pinned.
const pinBootedSims = (stateDir, sims, options) => {
  const registry = readClaims(stateDir);
  const toPin = sims.filter((sim) => sim.start && registry.sims[sim.udid] && !registry.sims[sim.udid].start && isSimClaimed(registry, sim.udid, sim.start));
  if (!toPin.length) return [];
  update(stateDir, (claims) => { for (const sim of toPin) if (claims.sims[sim.udid] && !claims.sims[sim.udid].start) claims.sims[sim.udid] = { ...claims.sims[sim.udid], start: sim.start, pinnedAt: new Date().toISOString() }; }, options);
  return toPin.map((sim) => sim.udid);
};

// Whether there was a claim to take away. A udid is matched in any case: claimSim stores it as simctl spells it.
const unclaim = (stateDir, id, options) => {
  let removed = false;
  update(stateDir, (claims) => {
    for (const list of [claims.procs, claims.sims]) for (const key of Object.keys(list)) if (key.toLowerCase() === String(id).toLowerCase()) { delete list[key]; removed = true; }
  }, options);
  return removed;
};

// A simulator claimed before it booted is ours when it booted after the claim; pinBootedSims then pins the claim to that boot
// (in every janitor round that looks at simulators and may write: --apply and --watch).
function isSimClaimed(claims, udid, start) {
  const claim = claims.sims[udid];
  if (!claim || !start) return false;
  if (claim.start) return claim.start === start;
  const bootedAt = startMs(start, START_FORMAT); // read now (janitor.js, inspectPids): in UTC, not in the local time Date.parse assumes
  return !Number.isNaN(bootedAt) && bootedAt >= (Date.parse(claim.at) || Infinity) - BOOT_SLACK_MS;
}

const isProcClaimed = (claims, pid, start) => Boolean(start) && Boolean(claims.procs[pid]) && claims.procs[pid].start === start;


// The list of listWithStart (lib/platform) -> the unscoped-kind processes below rootPid, as [{ pid, start, kind }].
const claimableDescendants = (psText, rootPid, { classify, kinds }) => {
  const rows = [];
  for (const line of String(psText).split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s(.*)$/.exec(line);
    if (m) rows.push({ pid: Number(m[1]), ppid: Number(m[2]), start: m[3].slice(0, LSTART_WIDTH).trim(), command: m[3].slice(LSTART_WIDTH).trim() });
  }
  const below = new Set([rootPid]);
  for (let grew = true; grew;) {
    grew = false;
    for (const row of rows) if (below.has(row.ppid) && !below.has(row.pid)) { below.add(row.pid); grew = true; }
  }
  return rows.filter((row) => row.pid !== rootPid && below.has(row.pid)).map((row) => ({ pid: row.pid, start: row.start, kind: classify(row) })).filter((row) => kinds.includes(row.kind));
};

// For a running gate: record the headless browsers and emulators in its own process tree, so that if the gate dies and they are
// left behind, the janitor can prove whose they were. Never throws; a blocked `ps` records nothing.
const observeTree = (stateDir, rootPid, { classify, kinds }) => new Promise((resolve) => {
  if (!kinds.length) { resolve(0); return; }
  listWithStart((error, out) => {
    try { resolve(error ? 0 : recordProcs(stateDir, claimableDescendants(out, rootPid, { classify, kinds }), 'gate')); } catch { resolve(0); }
  });
});

module.exports = { pinBootedSims, UDID, claimsFile, readClaims, recordProcs, claimSim, unclaim, isProcClaimed, isSimClaimed, claimableDescendants, observeTree };
