// The server's facts for the hooks, and the one line about free agent places (TASK-633): how many are free, what can start now, the places
// of the Console credit, and what waits for an area. Said with every prompt and every hand-back, so that the coordinator does not have to
// ask for the list to see an empty place. Silent when nothing may start (paused, load in danger, the plan's limit) or a fact is missing.
const fs = require('fs');
const http = require('http');
const path = require('path');
const { tasksOf } = require('./agent-tasks');
const { isRootOf } = require('./checkouts');
const { startableOf, STEP_WORD } = require('./idle-stop');
const { planLimitFacts } = require('./plan-limit');
const { readStateJsonOr } = require('./state-file');

const FACTS_MS = 3000;
const MAX_NAMED = 8;
const MAX_AREAS = 3;

// /api/schedule/stop-facts of the monitor on the port, or null.
const askStopFacts = (port) => new Promise((resolve) => {
  const request = http.get({ host: '127.0.0.1', port, path: '/api/schedule/stop-facts', timeout: FACTS_MS, headers: { Host: `127.0.0.1:${port}` } }, (response) => {
    let body = '';
    response.on('data', (chunk) => { body += chunk; });
    response.on('end', () => { try { resolve(response.statusCode === 200 ? JSON.parse(body) : null); } catch { resolve(null); } });
  });
  const deadline = setTimeout(() => { request.destroy(); resolve(null); }, FACTS_MS); // the socket timeout only measures idle time
  request.on('close', () => clearTimeout(deadline));
  request.on('timeout', () => { request.destroy(); resolve(null); });
  request.on('error', () => resolve(null));
});

// A state file that is there but cannot be read: undefined, so that nothing is said or blocked on a guess.
const readOrMissing = (file, missing) => (fs.existsSync(file) ? readStateJsonOr(file, undefined) : missing);
// a limit of the whole plan only: an 'opus' or 'sonnet' limit leaves the other models to work with
const isPlanReached = (stateDir) => {
  const limits = readOrMissing(path.join(stateDir, 'plan-limit.json'), null);
  return limits === undefined || ((planLimitFacts(limits) || {}).now || []).some((limit) => limit.wholePlan);
};
// What to say beside free places while a model family's limit is reached, or ''.
const modelLimitNote = (stateDir) => {
  const limits = readOrMissing(path.join(stateDir, 'plan-limit.json'), null);
  const names = ((planLimitFacts(limits) || {}).now || []).filter((limit) => !limit.wholePlan).map((limit) => `${limit.kind[0].toUpperCase()}${limit.kind.slice(1)}`);
  return names.length ? `The ${names.join(' and ')} usage ${names.length === 1 ? 'limit is' : 'limits are'} reached: start on another model, or wait for the reset.` : '';
};
// the task ids a working row is on: the server's list can be a moment older than a launch
const tasksAtWork = (rows) => Object.values(rows || {}).filter((row) => row && row.status === 'working').flatMap(tasksOf);

const named = (items) => [...items.slice(0, MAX_NAMED), ...(items.length > MAX_NAMED ? [`+${items.length - MAX_NAMED} more`] : [])].join(', ');
const areaText = (waiting) => {
  const groups = new Map();
  for (const line of waiting) {
    if (!line.area) continue;
    const key = `${line.area}|${line.behind}`;
    groups.set(key, { area: line.area, behind: line.behind, count: (groups.get(key)?.count || 0) + 1 });
  }
  return [...groups.values()].slice(0, MAX_AREAS).map(({ area, behind, count }) => `${count} ${count === 1 ? 'waits' : 'wait'} on area:${area} behind ${behind}`).join(', ');
};

// facts: the server's answer. onIt: tasksAtWork. isCreditSaid: the text beside this line already gives the credit's free places.
const placesLineOf = (facts, { onIt = [], isCreditSaid = false, modelNote = '' } = {}) => {
  if (!facts || !Array.isArray(facts.ready) || facts.status === 'off') return '';
  const { agents, load, credit } = facts;
  if (!agents || agents.problem || agents.paused || !load || load.level === 'danger') return '';
  const free = Math.max(0, Number(agents.limit) - Number(agents.running));
  if (!Number.isFinite(free)) return '';
  const startsOf = (lines) => startableOf({ ...facts, ready: lines }, onIt).map((line) => `${line.item} ${STEP_WORD[line.action] || line.action}`);
  const startable = startsOf(facts.ready);
  const old = startsOf(Array.isArray(facts.idle) ? facts.idle : []); // the list's fold: ready, and untouched for 6 hours
  const areas = areaText(Array.isArray(facts.waiting) ? facts.waiting : []);
  // nothing to start and nothing held by an area: no line, or every prompt would carry one
  if (!startable.length && !old.length && !areas) return '';
  return [
    `AgentDesk places: ${free} of ${agents.limit} agent places free`,
    startable.length ? `${free ? 'startable now' : 'ready for the next free place'}: ${named(startable)}` : old.length ? '' : 'nothing more can start now',
    old.length ? `ready but untouched over 6 h: ${named(old)}` : '',
    credit && !isCreditSaid ? `Console credit: ${Math.max(0, credit.atOnce - credit.running)} of ${credit.atOnce} places free` : '',
    areas,
  ].filter(Boolean).join('; ') + '.' + (free && startable.length ? ` ${modelNote || 'Fill the free places now.'}` : '');
};

// The line for a hook of this project: '' when the monitor does not answer or is another project's.
const placesLine = async (config, options = {}) => {
  if (isPlanReached(config.stateDir)) return '';
  const rows = readOrMissing(path.join(config.stateDir, 'agents.json'), {});
  if (!rows || typeof rows !== 'object') return '';
  const facts = await askStopFacts(config.port);
  return facts && isRootOf(facts.root, config.root) ? placesLineOf(facts, { ...options, onIt: tasksAtWork(rows), modelNote: modelLimitNote(config.stateDir) }) : '';
};

module.exports = { askStopFacts, readOrMissing, isPlanReached, modelLimitNote, tasksAtWork, placesLineOf, placesLine };
