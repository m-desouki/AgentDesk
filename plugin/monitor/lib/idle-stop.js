// The end of a coordinator turn while work is ready and nothing runs. Reviewed branches can stay unmerged for hours when each queued gate
// waits, with `while pgrep -f "agentdesk.js merge TASK"`, on the others and on itself: nothing else runs and nothing wakes the
// coordinator. The Stop hook (hooks/session-guard.js) refuses such an end with the items and the one next step.
//
// It refuses only when all of these hold:
//   - an item of the list «Ready now» (the scheduler's own list, lib/scheduler: the server's /api/schedule/stop-facts) is gate-ready
//     (task-gate or merge: reviewed and not merged; also one under the list's 6-hour fold) or start-ready (build, fix or review, with a
//     free agent place; from the list itself, not the fold); a task with a recorded
//     wait (monitor_task_wait) is not, unless that wait is in a cycle; a task the monitor starts by itself on the owner's Console credit is not;
//   - nothing of this project runs: no agent (any session, reviewers, credit runs, `-wait` rows), no gate, no background job or shell of
//     the session, except a background wait that can never end (deadWaits below) and a job row tied to one;
//   - a line for the gate goes by the server's own batch-gate rules (lib/auto-gate.js gateHoldOf, reviewedOf, applied in stopFacts): no
//     hold label, its gate not stopped on purpose nor queued for the machine, and before a gate every review since the build said `pass`;
//   - and none of the things that make an end right: paused, load in danger (no new agent starts), every agent place taken, the plan's usage limit reached, the
//     message asks the owner something or a card was made in this turn, a wake-up the session set itself (the hook: session_crons),
//     or a fact that could not be read.
// A high load (under danger) holds only the gate-ready items; a start-ready one is refused all the same.
// The list «Ready now» already leaves out what waits on the owner: a card naming the task (a decision, a step, typed words), needs-decision,
// later or deferred, visual without mockup-ok, hold on a merge, open dependencies (lib/remaining.js startHold).
// Pure, no I/O.

const GATE_ACTIONS = new Set(['task-gate', 'merge']);
const START_ACTIONS = new Set(['start-build', 'start-fix', 'start-review']);
const STEP_WORD = { 'start-build': 'build', 'start-fix': 'fix', 'start-review': 'review', 'task-gate': 'task gate', merge: 'merge' };
const MAX_NAMED = 8;

// ---- background waits that can never end -------------------------------------------------------------------------------
// `while pgrep -f P` (or `until ! pgrep -f P`) goes on while any process's command line matches P. Two such shells whose patterns match
// each other's command lines wait for ever. Its own shell matches too, except where pgrep leaves out its own ancestors: BSD
// pgrep (macOS) does, unless -a is given; procps pgrep (Linux) leaves out only itself. A loop with another way out (`&& [ $n -lt 20 ]`
// in its condition, a break or exit in its body, or run under `timeout N sh -c`) is bounded and ends. Nothing is called dead while a merge
// builds or tests in a temporary worktree (facts.mergeRunning): one of the queued shells may be past its loop and merging.
const PGREP_WAIT = /\b(?:while|until\s+!)\s+(?:command\s+)?pgrep\b([^;&|\n]*)/g;
const PGREP_LOOP = /\b(?:while|until\s+!)\s+((?:command\s+)?pgrep\b[^\n]*?)(?:;|\n)\s*do\b([\s\S]*?)\bdone\b/g;
const TOKEN = /"((?:\\.|[^"\\])*)"|'([^']*)'|(\S+)/g;
const VALUE_FLAGS = new Set(['-u', '-U', '-g', '-G', '-P', '-s', '-t', '-d', '-F', '-J', '-M', '-N', '-c']);

// The pattern of one `pgrep ...` argument list when it has -f (or --full), else '', and whether -a (ancestors too, on BSD) is given.
const pgrepOf = (args) => {
  let full = false;
  let ancestors = false;
  let options = true;
  const tokens = [...String(args).matchAll(TOKEN)];
  for (let i = 0; i < tokens.length; i++) {
    const [, double, single, bare] = tokens[i];
    if (bare !== undefined && /^\d*>/.test(bare)) break; // a redirection ends the arguments
    if (bare !== undefined && options) {
      if (bare === '--') { options = false; continue; }
      if (bare === '--full') { full = true; continue; }
      if (VALUE_FLAGS.has(bare)) { i += 1; continue; }
      if (/^-[A-Za-z]+$/.test(bare)) { if (bare.slice(1).includes('f')) full = true; if (bare.slice(1).includes('a')) ancestors = true; continue; }
    }
    return { pattern: full ? (double !== undefined ? double.replace(/\\(.)/g, '$1') : single !== undefined ? single : bare) : '', ancestors };
  }
  return { pattern: '', ancestors };
};
const patternsIn = (command) => [...String(command || '').matchAll(PGREP_WAIT)].map((found) => pgrepOf(found[1]).pattern).filter(Boolean);
// The unbounded pgrep -f wait loops of a command: [{ pattern, ancestors }].
// `timeout 600 sh -c "while pgrep …"` ends when its time is up: bounded too.
const TIMED = /\btimeout\s+(?:-\S+\s+(?:\d+[smhd]?\s+)?)*\d+[smhd]?\s+(?:\S*\/)?(?:ba|z)?sh\s+-c\s+(["'])([\s\S]*?)\1/g;
const loopsIn = (command) => [...String(command || '').replace(TIMED, ' ').matchAll(PGREP_LOOP)].flatMap(([, condition, body]) => {
  const args = condition.replace(/^(?:command\s+)?pgrep\b/, '');
  const ownArgs = args.split(/[;&|]/)[0];
  if (args.slice(ownArgs.length).match(/&&|\|\|/) || /\b(?:break|exit|return)\b/.test(body)) return [];
  const found = pgrepOf(ownArgs);
  return found.pattern ? [found] : [];
});
// pgrep reads an extended regular expression; what JavaScript cannot read is taken as plain text.
const matcherOf = (pattern) => {
  try { const re = new RegExp(pattern); return (text) => re.test(text); } catch { return (text) => text.includes(pattern); }
};

// tasks: the running background tasks ({ id, command }). [{ id, pattern, self, on: [ids of the other dead waits it matches] }].
// A wait is dead when it matches itself (see above), when it is in a ring of waits that match each other, or when it matches a dead one.
// platform: process.platform, which says whether pgrep leaves out the shell that waits (darwin, without -a).
const deadWaitsOf = (tasks, platform = process.platform) => {
  const all = (tasks || []).filter((task) => task && task.id).map((task) => ({ id: String(task.id), command: String(task.command || '') }));
  const waiters = all.map((task) => ({ ...task, loops: loopsIn(task.command) })).filter((task) => task.loops.length).map((task) => ({ ...task, patterns: task.loops.map((loop) => loop.pattern) }));
  const targets = new Map(waiters.map((waiter) => {
    const matches = waiter.loops.map((loop) => ({ match: matcherOf(loop.pattern), self: platform !== 'darwin' || loop.ancestors }));
    return [waiter.id, all.filter((task) => matches.some(({ match, self }) => (self || task.id !== waiter.id) && match(task.command))).map((task) => task.id)];
  }));
  const reaches = (from, to) => {
    const seen = new Set();
    const queue = [...(targets.get(from) || []).filter((id) => id !== from)];
    while (queue.length) {
      const id = queue.shift();
      if (id === to) return true;
      if (seen.has(id)) continue;
      seen.add(id);
      queue.push(...(targets.get(id) || []).filter((next) => next !== id));
    }
    return false;
  };
  const dead = new Set(waiters.filter((waiter) => targets.get(waiter.id).includes(waiter.id) || reaches(waiter.id, waiter.id)).map((waiter) => waiter.id));
  for (let grew = true; grew;) {
    grew = false;
    for (const waiter of waiters) if (!dead.has(waiter.id) && targets.get(waiter.id).some((id) => dead.has(id))) { dead.add(waiter.id); grew = true; }
  }
  return waiters.filter((waiter) => dead.has(waiter.id)).map((waiter) => ({
    id: waiter.id, pattern: waiter.patterns[0], self: targets.get(waiter.id).includes(waiter.id), on: targets.get(waiter.id).filter((id) => id !== waiter.id && dead.has(id)),
  }));
};

// ---- recorded waits that wait on each other --------------------------------------------------------------------------------
// waits: task-waits.json as the server keeps it (TASK-n -> { on, target }). Each cycle once, as the list of its tasks from the lowest.
const waitCyclesOf = (waits) => {
  const next = new Map(Object.entries(waits || {}).filter(([, wait]) => wait && wait.on === 'task' && wait.target).map(([id, wait]) => [String(id).toUpperCase(), String(wait.target).toUpperCase()]));
  const found = new Map();
  for (const start of next.keys()) {
    const path = [];
    for (let at = start; at && !path.includes(at); at = next.get(at)) path.push(at);
    const last = next.get(path[path.length - 1]);
    if (!last || !path.includes(last)) continue;
    const ring = path.slice(path.indexOf(last));
    const from = ring.indexOf([...ring].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))[0]);
    const ordered = [...ring.slice(from), ...ring.slice(0, from)];
    found.set(ordered.join(' '), ordered);
  }
  return [...found.values()];
};

// ---- the check -------------------------------------------------------------------------------------------------------------
// facts: the server's answer; background: what the Stop event says still runs (the button watcher left out), null when Claude Code
// does not say; agentIdOf(row name): the shell a job or wait row is tied to; jobs: this project's job rows still working (agents.json),
// with agentId; planLimited, ownerPending, autoGate (monitor.json "autoGate"): from the hook. The result, or null when the turn may end.
const idleStopOf = ({ facts, background, agentIdOf = () => '', jobs = [], planLimited = false, ownerPending = false, autoGate = false, platform = process.platform }) => {
  if (!facts || typeof facts !== 'object' || !Array.isArray(facts.ready) || facts.status === 'off' || !Array.isArray(background)) return null;
  const { agents, load } = facts;
  if (planLimited || ownerPending || !agents || agents.problem || agents.paused || !load || load.level === 'danger') return null;
  if (!(Number(agents.running) < Number(agents.limit)) || (facts.gatesRunning || []).length || facts.mergeRunning !== false) return null;
  const deadWaits = deadWaitsOf(background, platform);
  const dead = new Set(deadWaits.map((wait) => wait.id));
  if (background.some((task) => !dead.has(String(task.id)))) return null;
  const isDeadRow = (agentId) => Boolean(agentId) && dead.has(String(agentId));
  if ((facts.working || []).some((worker) => !isDeadRow(agentIdOf(worker.name)))) return null;
  if (jobs.some((row) => !isDeadRow(row.agentId))) return null;
  const cycles = waitCyclesOf(facts.waits);
  const inCycle = new Set(cycles.flat());
  const waiting = new Set(Object.keys(facts.waits || {}).map((id) => id.toUpperCase()).filter((id) => !inCycle.has(id)));
  const credit = new Set((facts.creditStarts || []).map((id) => String(id).toUpperCase()));
  const free = (line) => !waiting.has(String(line.item).toUpperCase());
  // a reviewed branch that waited 6 hours (the list's fold) is still one: that is the stall this is for. A start counts from the list only.
  // High load holds gates only, never a build, fix or review.
  // With "autoGate" on, the server starts that gate by itself (lib/auto-gate.js): a wait that can still end, not the coordinator's step.
  const gateReady = autoGate || load.high ? [] : [...facts.ready, ...(Array.isArray(facts.idle) ? facts.idle : [])].filter((line) => GATE_ACTIONS.has(line.action) && free(line));
  const startReady = facts.ready.filter((line) => START_ACTIONS.has(line.action) && free(line) && !credit.has(String(line.item).toUpperCase()));
  if (!gateReady.length && !startReady.length) return null;
  return { gateReady, startReady, places: Number(agents.limit) - Number(agents.running), deadWaits, cycles };
};

// The same situation is refused at most this often (the session guard counts it): then the turn may end.
const MAX_REFUSALS = 2;
const keyOf = ({ gateReady, startReady, deadWaits, cycles }) => JSON.stringify([gateReady.map((l) => l.item), startReady.map((l) => l.item), deadWaits.map((w) => w.id), cycles]);

const named = (items, toText) => [...items.slice(0, MAX_NAMED).map(toText), ...(items.length > MAX_NAMED ? [`+${items.length - MAX_NAMED} more`] : [])].join(', ');
const deadText = (wait) => `${wait.id} (pgrep -f "${wait.pattern.slice(0, 60)}" ${wait.self ? 'matches its own command line' : `waits on ${wait.on.join(', ')}`})`;

// The words. command(args): the CLI's command line for the coordinator (lib/cli-command.js).
const idleStopText = (result, command) => {
  const { gateReady, startReady, places, deadWaits, cycles } = result;
  const lines = ['AgentDesk: work is ready and nothing of this project runs (no agent, no gate, no background job, no wait that can still end). If the turn ends now, it all waits until the owner writes again.'];
  if (gateReady.length) lines.push(`  ready for the gate (reviewed, not merged): ${named(gateReady, (line) => line.item)}`);
  if (startReady.length) lines.push(`  ready to start (${places} agent ${places === 1 ? 'place' : 'places'} free): ${named(startReady, (line) => `${line.item} ${STEP_WORD[line.action] || line.action}`)}`);
  if (deadWaits.length) lines.push(`  background waits that can never end: ${named(deadWaits, deadText)}`);
  if (cycles.length) lines.push(`  recorded waits that wait on each other: ${cycles.map((ring) => [...ring, ring[0]].join(' → ')).join('; ')}`);
  const stopFirst = deadWaits.length ? `stop ${deadWaits.map((wait) => wait.id).join(', ')} (TaskStop), then ` : '';
  const clearFirst = cycles.length ? `clear one wait of each cycle (${command('wait TASK-n --clear')}), then ` : '';
  const merges = gateReady.slice(0, MAX_NAMED).map((line) => `${line.item}:<branch>`).join(' ');
  const next = gateReady.length
    ? `run the gate on ${gateReady.length === 1 ? 'the reviewed branch' : 'the reviewed branches as one batch'}: ${command(`merge ${merges}`)}`
    : `start ${startReady[0].item} (${STEP_WORD[startReady[0].action]}) with an agent whose description starts with ${startReady[0].item}`;
  lines.push(`Next step: ${stopFirst}${clearFirst}${next}.`);
  lines.push('If something really holds this work, record it (monitor_task_wait, a label or a card) and end the turn.');
  return lines.join('\n');
};

module.exports = { MAX_REFUSALS, patternsIn, deadWaitsOf, waitCyclesOf, idleStopOf, idleStopText, keyOf };
