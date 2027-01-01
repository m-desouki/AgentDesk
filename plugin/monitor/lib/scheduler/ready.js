// The list "Ready now": what can start, what waits and for what, and how much room is left. Pure, no I/O.
// It starts nothing and picks nothing: the coordinator decides. The load and the heavy agents are shown, and never shorten the list.
const { HEAVY_MODELS, PRIORITIES } = require('./rules');
const { limitsOf, levelOf, LEVELS, LEAVE_FACTOR } = require('../load-level');

const IDLE_MS = 6 * 60 * 60 * 1000; // ready this long and nobody moved it: listed under a fold
const FALLBACK_LOAD_LIMIT = 8; // only when the machine does not say how many cores it has

// The order: the step (what is closest to done first; the deploy last, because it is the owner's to call), the priority, how many
// tasks wait on it, and only then who has waited longest.
const stepRank = (item) => (item.action === 'deploy' ? -1 : item.step);
const byOrder = (a, b) => stepRank(b) - stepRank(a) || PRIORITIES.indexOf(a.priority) - PRIORITIES.indexOf(b.priority) || b.dependents - a.dependents || a.readyAt - b.readyAt
  || String(a.id).localeCompare(String(b.id), 'en', { numeric: true });

const isBuild = (item) => item.action === 'start-build' || item.action === 'start-fix';
const sharedArea = (a, b) => (a.areas || []).find((area) => (b.areas || []).includes(area));
// The first piece of work in `others` that declares one of this build's areas (labels only).
const areaHold = (item, others) => {
  for (const other of others) {
    const area = sharedArea(item, other);
    if (area) return { code: 'area', on: [other.item || other.id], area };
  }
  return null;
};

const holdOf = (item, { mainRunning, running }) => {
  if (item.blocked) return item.blocked;
  if (item.held && ['merge', 'deploy'].includes(item.action)) return { code: 'held' };
  if (mainRunning && ['merge', 'main-gate'].includes(item.action)) return { code: 'main', on: ['MAIN'] };
  if (item.action === 'deploy' && !item.commit) return { code: 'noGatePassed' };
  return isBuild(item) ? areaHold(item, running) : null;
};

// The load part is lib/load-level.js, the one definition the page and the gate use too: the server's own level (with the danger state's
// time rule) when the snapshot has it, else the level of the reading.
const roomOf = ({ load, running, gatesRunning, gatesWaiting = [] }, { maxHeavy = 3, loadStart = null } = {}) => {
  const limits = limitsOf({ cores: load.cores || FALLBACK_LOAD_LIMIT, loadStart });
  const level = LEVELS.includes(load.level) ? load.level : levelOf(load.one, limits);
  return {
    heavy: { running: running.filter((r) => HEAVY_MODELS.has(r.model)).length, limit: maxHeavy },
    load: { one: load.one, limit: limits.high, danger: limits.danger, cores: load.cores, level, high: level !== 'safe' },
    main: { running: gatesRunning.includes('MAIN'), ...(gatesWaiting.includes('MAIN') ? { waiting: true } : {}) },
  };
};

// One line of the answer. The page writes the words in its own language from these fields.
const lineOf = (item) => {
  const line = { item: item.id, title: item.title, action: item.action, priority: item.priority, dependents: item.dependents, readyAt: new Date(item.readyAt).toISOString() };
  for (const key of ['failedStage', 'rereview', 'noGate', 'commit', 'covers']) if (item[key]) line[key] = item[key];
  return line;
};

// { status, ready, idle, waiting, room }. status: 'ok' something can start, 'waiting' work is listed but nothing is fresh and free, 'idle' none.
const readyList = (snapshot, config = {}) => {
  const running = snapshot.running || [];
  const gatesRunning = snapshot.gatesRunning || [];
  const context = { running, mainRunning: gatesRunning.includes('MAIN') };
  const ready = [];
  const idle = [];
  const waiting = [];
  for (const item of (snapshot.items || []).slice().sort(byOrder)) {
    const isIdle = snapshot.now - item.movedAt > IDLE_MS;
    // two builds of one area: the first in the order is ready, the next waits for it. One nobody touched for hours holds nothing.
    const hold = holdOf(item, context) || (isBuild(item) && !isIdle ? areaHold(item, ready.filter(isBuild)) : null);
    if (hold) waiting.push({ item, hold });
    else (isIdle ? idle : ready).push(item);
  }
  return {
    status: ready.length ? 'ok' : idle.length || waiting.length ? 'waiting' : 'idle',
    ready: ready.map(lineOf),
    idle: idle.map(lineOf),
    waiting: waiting.map(({ item, hold }) => ({ ...lineOf(item), hold })),
    room: roomOf({ load: snapshot.load || { one: 0, cores: 0 }, running, gatesRunning, gatesWaiting: snapshot.gatesWaiting }, config),
  };
};

// ---- the same list for the coordinator (monitor_status): short, no titles, in English ----
const STEP_WORD = { 'start-build': 'build', 'start-fix': 'fix', 'start-review': 'review', 'task-gate': 'task gate', merge: 'merge', 'main-gate': 'MAIN gate', deploy: 'deploy' };
const HOLD_WORD = { owner: 'the owner\'s decision', answered: 'you: the owner answered its decision card, act on the answer', deferred: 'the owner, who set it aside', mockup: 'an approved mockup', held: 'the owner: it is held', noGatePassed: 'no commit has passed the MAIN gate', credit: 'you: it is a result from the owner\'s Console credit, see consoleCredit' };
const MAX_LINES = 12;

const stepText = (line) => [
  STEP_WORD[line.action] || line.action,
  line.rereview ? '(again, after the fix)' : line.failedStage ? `(after the ${line.failedStage})` : line.noGate ? '(no gate recorded in this project)' : '',
].filter(Boolean).join(' ');
const holdText = (hold) => (hold.code === 'area' ? `${hold.on[0]} (same area: ${hold.area})` : hold.code === 'main' ? 'the MAIN gate' : hold.code === 'status' ? `a change of its status (${hold.status})` : hold.code === 'cycle' ? `${hold.on.join(', ')} (they depend on each other)` : hold.on ? hold.on.join(', ') : HOLD_WORD[hold.code] || hold.code);
const capped = (lines, toText) => [...lines.slice(0, MAX_LINES).map(toText), ...(lines.length > MAX_LINES ? [`+${lines.length - MAX_LINES} more`] : [])];

// The words beside the load. The level stays `danger` while the load guard waits out its hold, so a load that has fallen has its own.
const loadNote = (load) => {
  if (load.level === 'danger' && load.one < LEAVE_FACTOR * load.danger) return ' (fallen from the danger level: new agents, gates and full test suites wait until it has stayed low for 2 minutes)';
  if (load.level === 'danger') return ` (danger, above ${load.danger}: the monitor intervenes on this project's tests and no new agent starts; gates and full test suites wait)`;
  return load.high ? ' (high: gates and full test suites wait, tasks still start)' : '';
};

const compactList = (list) => {
  if (list.status === 'off') return { off: 'scheduler.mode is "off"' };
  const { heavy, load, main } = list.room;
  return {
    ready: capped(list.ready, (line) => `${line.item}: ${stepText(line)}, ${line.priority} priority${line.dependents ? `, ${line.dependents} waiting on it` : ''}`),
    waiting: capped(list.waiting, (line) => `${line.item}: ${stepText(line)} waits on ${holdText(line.hold)}`),
    ...(list.idle.length ? { idleOver6h: capped(list.idle, (line) => `${line.item}: ${stepText(line)}`) } : {}),
    room: { heavyAgents: `${heavy.running} of ${heavy.limit}`, load: load.one === null ? 'not known on this system' : `${load.one} of ${load.limit}${loadNote(load)}`, mainGate: main.waiting ? 'waiting for its turn' : main.running ? 'running' : 'free' },
  };
};

module.exports = { readyList, compactList, IDLE_MS };
