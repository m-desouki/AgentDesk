// The running work the monitor knows, compared pass by pass, so that a change in it wakes the coordinator (TASK-637). The app wakes a
// session only when one of the session's own background tasks ends; gates and batches the server starts are not among them, so on
// 2026-12-29 a batch that left three branches out, a recorded wait that no longer held, and ready work that sat idle woke nobody for
// three hours. The server (lib/work-watch.js) runs workPass after its rebuilds and once a minute; each change is one event, and the
// button watcher (watch-buttons.js) prints it as a `WORK …` line and ends its wait on an event that asks for a look (act).
//
// Kinds, and whether they wake (act):
//   batch-start   a batch the server started (lib/auto-gate.js): its tasks, branch tips, lane, and the reviewed tasks it left out, with why
//                 wakes when workWake.wakeOnStart (default true: the owner wants to see that the work started right)
//   batch-end     a batch ended, whatever its result: merged, failing, left out, not tried, why; and (TASK-664) the owner's
//                 picked clicks still open on a task it merged (input.openClicks), to close each with a message      wakes
//   left-out      one per branch a batch left out, once per task and branch tip: why, and the step ("merge main into <branch>")  wakes
//   gate-fail     a gate failed (one of a batch, once per task and tip; or one alone)                                      wakes
//   gate-start    a gate alone started (not one inside a batch: its batch says it)                                         wakes with wakeOnStart
//   gate-end      a gate alone passed                                                                                      wakes
//   agent-end     an agent row ended. Not one of the coordinator's own session: the app already wakes it for those (they are info)
//   agent-start   an agent row of another session or of the Console credit started                                        info
//   wait-stale    a recorded wait no longer matches anything: `on: checks` while no gate or batch has held or queued the task for
//                 STALE_CHECKS_MS; `on: review` while no reviewer has worked on it for STALE_REVIEW_MS                       wakes
//   idle          ready work (a start, or a reviewed branch nobody gates), and nothing of the project runs: after 5 min, then
//                 15, 30, 60, 60 … min later while it stays so (wall clock: one long gap is one event; a sleep gap is not counted)
// Each event is told once per key (kept in the state). Paused: no idle and no wait-stale (ends of work are still told). Gates run
// on this computer and on the remote server alike: the lane is only named. Pure: the caller reads the files.
const crypto = require('crypto');

const STALE_CHECKS_MS = 5 * 60 * 1000;
const STALE_REVIEW_MS = 10 * 60 * 1000;
const IDLE_STEPS_MS = [5, 15, 30, 60].map((minutes) => minutes * 60 * 1000); // then every 60 min
const SLEEP_GAP_MS = 5 * 60 * 1000; // passes run at least once a minute: a longer gap is a sleeping computer or a stopped server
const KEEP_TOLD_MS = 2 * 24 * 60 * 60 * 1000;
const KEEP_EVENTS = 300;
const MAX_NAMED = 8;
const TASK = /^TASK-\d+(?:\.\d+)*$/;
const URGENT = new Set(['left-out', 'gate-fail', 'wait-stale', 'batch-end']);
const GATE_ACTIONS = new Set(['task-gate', 'merge']);
const START_ACTIONS = new Set(['start-build', 'start-fix', 'start-review']);
const STEP_WORD = { 'start-build': 'build', 'start-fix': 'fix', 'start-review': 'review', 'task-gate': 'task gate', merge: 'merge' };

const ms = (iso) => Date.parse(String(iso || '')) || 0;
const iso = (t) => new Date(t).toISOString();
const upper = (id) => String(id || '').toUpperCase();
const short = (sha) => String(sha || '').slice(0, 7);
const hhmm = (t) => `${iso(t).slice(11, 16)} UTC`; // the coordinator passes these lines on to the owner: unmarked, UTC read as local time
const named = (items) => `${items.slice(0, MAX_NAMED).join(', ')}${items.length > MAX_NAMED ? ` and ${items.length - MAX_NAMED} more` : ''}` || '-';
// Only fixed words, task ids, branch names and shas go into a line: text from a file is cut to one short line with no control characters.
const clean = (text, max = 120) => String(text || '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const tasksIn = (list) => (list || []).map((item) => (/TASK-\d+(?:\.\d+)*/.exec(String(item)) || [])[0]).filter(Boolean);
const minutes = (span) => `${Math.max(1, Math.round(span / 60000))} min`;

// auto-gate.json's key "TASK-a:<branch>@<sha> TASK-b:…" -> [{ task, branch, tip }]
const pairsOfKey = (key) => String(key || '').split(' ').filter(Boolean).map((part) => {
  const [, task, branch, tip] = /^(TASK-\d+(?:\.\d+)*):(.+)@([0-9a-f]{7,64})$/.exec(part) || [];
  return task ? { task, branch, tip } : null;
}).filter(Boolean);
const batchIdOf = (entry) => crypto.createHash('sha1').update(`${entry.key}|${entry.at}`).digest('hex').slice(0, 10);

// ---- the work set ------------------------------------------------------------------------------------------------------------
// agents: agents.json rows; checks: checks.json; autoGate: auto-gate.json; coordinatorSession: role-line.json's current session.
const workingAgents = (agents, coordinatorSession) => Object.fromEntries((agents || [])
  .filter((row) => row && typeof row === 'object' && row.status === 'working' && row.id)
  .map((row) => [String(row.id), {
    task: upper(row.task), role: String(row.role || ''), startedAt: String(row.startedAt || ''),
    // the coordinator's own (the app wakes it for those); with no coordinator session known, any row of a session counts as its own:
    // a second wake for its own agents would be worse than none for another session's
    own: coordinatorSession ? row.session === coordinatorSession : Boolean(row.session), credit: Boolean(row.credit), kind: String(row.kind || ''),
  }]));
const runningGates = (checks) => Object.fromEntries(Object.entries(checks || {})
  .filter(([, check]) => check && check.result === 'running')
  .map(([key, check]) => [key, { task: upper(check.task || key), lane: String(check.lane || 'local'), startedAt: String(check.startedAt || ''), queuedAt: String(check.queuedAt || ''), commit: String(check.commit || ''), queued: check.phase === 'queued' }]));

// A gate run that waited for its turn has queuedAt, and startedAt only once it really starts: queuedAt stays, so it names the run.
const gateRunId = (gate) => gate.queuedAt || gate.startedAt;
// A killed gate leaves its record at "running" until the janitor corrects it: isLive (server.js) says which records still have a
// gate behind them. Without it, every one is taken as live.
const deadKeys = (checks, isLive) => new Set(Object.entries(checks || {}).filter(([key, check]) => isLive && check && check.result === 'running' && !isLive({ task: key, ...check })).map(([key]) => key));
const isSameRun = (was, is) => (was.startedAt ? is.startedAt === was.startedAt : is.queuedAt === was.queuedAt);

// ---- texts ---------------------------------------------------------------------------------------------------------------------
const leftStep = (task, branch, why) => {
  const reason = clean(why);
  if (/^conflict/i.test(reason) || !reason) return `conflicts with main: merge main into ${branch || 'its branch'}, then it can be gated again`;
  if (/already in the protected branch/.test(reason)) return 'is already in main: nothing to merge; close the task';
  if (/moved since it was picked/.test(reason)) return `${branch} moved after the batch picked it: the next batch takes the new tip once it is reviewed`;
  return `left out: ${reason}`;
};

const batchStartText = (entry, notIn) => {
  const pairs = pairsOfKey(entry.key);
  const parts = [`${named(pairs.map((p) => `${p.task} ${p.branch}@${short(p.tip)}`))}`, `lane ${entry.lane || 'local'}`];
  if (entry.retry) parts.push('a second try');
  if (notIn.length) parts.push(`not in it: ${named(notIn.map(({ task, why }) => `${task} (${clean(why, 80)})`))}`);
  return parts.join('; ');
};

// openClicks: { TASK-n: ['<request id> <type> <target>'] }, the picked clicks on each task (lib/finished-clicks.js clicksByTask)
const openClicksText = (mergedTasks, openClicks) => {
  const lines = mergedTasks.flatMap((task) => (Array.isArray(openClicks[task]) ? openClicks[task] : []).map((click) => `${clean(click, 80)} (${task})`));
  return lines.length ? `open clicks on what merged: ${named([...new Set(lines)])}; close each with monitor_request_close and a message` : '';
};
const batchEndText = (entry, openClicks = {}) => {
  const outcome = entry.outcome || 'unknown';
  const parts = [`merged ${named(entry.merged || [])}`, `failing ${named(entry.failed || [])}`, `left out ${named(tasksIn(entry.left))}`];
  const clicks = openClicksText(tasksIn(entry.merged), openClicks || {});
  if ((entry.pending || []).length) parts.push(`not tried ${named(entry.pending)}`);
  if (entry.why) parts.push(clean(entry.why, 100));
  if (outcome === 'unknown') parts.push('it ended while the monitor was not running: the result is in logs/auto-gate.log');
  if (outcome === 'not-run') parts.push('the monitor tries it once more 10 minutes after its end');
  else if (outcome !== 'merged') parts.push('the monitor does not try these branches again until one of them moves');
  if (clicks) parts.push(clicks);
  return `${outcome}: ${parts.join('; ')}`;
};

// ---- the pass ----------------------------------------------------------------------------------------------------------------
// input: { agents, checks, autoGate, waits (task-waits: TASK-n -> { on, target, at, why }), facts (the Stop hook's facts,
//   lib/scheduler/service.js stopFacts; null when they could not be read), openClicks ({ TASK-n: [click] }, see batchEndText), coordinatorSession, autoGateOn, autoGateWhy (its last look,
//   in its words), now, settings: { wakeOnStart } }
// prev: the state of the last pass (null the first time: everything there is taken as known, and nothing is told).
// -> { state (with `epoch`, the id of its numbering of events), events: [{ seq, id, at, kind, key, act, urgent, task?, text }] }
const workPass = (prev, input) => {
  const now = input.now ?? Date.now();
  const settings = input.settings || {};
  const wakeOnStart = settings.wakeOnStart !== false;
  const first = !prev || typeof prev !== 'object' || !prev.at;
  const before = first ? { told: {}, agents: {}, gates: {}, held: {}, reviewing: {}, idle: null, seq: Number(prev?.seq) || 0, recent: Array.isArray(prev?.recent) ? prev.recent : [] } : prev;
  const gap = first ? 0 : Math.max(0, now - ms(before.at));
  const slept = gap > SLEEP_GAP_MS ? gap : 0;
  const told = Object.fromEntries(Object.entries(before.told || {}).filter(([, at]) => now - ms(at) < KEEP_TOLD_MS));
  const events = [];
  let seq = Number(before.seq) || 0;
  const add = (kind, key, text, { act = true, task = '' } = {}) => {
    // a key still looked at is renewed: its cause is on file, and forgetting the key would tell it again
    const isKnown = Boolean(told[key]);
    told[key] = iso(now);
    if (isKnown) return;
    if (first) return; // what was there before the first pass is known, not new
    seq += 1;
    events.push({ seq, id: crypto.randomBytes(6).toString('hex'), at: iso(now), kind, key, act, urgent: act && URGENT.has(kind), ...(task ? { task } : {}), text: clean(text, 600) });
  };

  const facts = input.facts && typeof input.facts === 'object' ? input.facts : null;
  const paused = Boolean(facts && facts.agents && facts.agents.paused);
  const agents = workingAgents(input.agents, input.coordinatorSession);
  const gates = runningGates(input.checks);
  // marked, not left out: its end is told once, from the corrected record
  for (const key of deadKeys(input.checks, input.gateRunning)) gates[key].dead = true;
  const autoGate = input.autoGate && typeof input.autoGate === 'object' ? input.autoGate : {};
  const tried = (Array.isArray(autoGate.tried) ? autoGate.tried : []).filter((entry) => entry && entry.key && entry.at);
  const running = autoGate.running && autoGate.running.key ? autoGate.running : null;
  const rows = new Map((input.agents || []).filter((row) => row && row.id).map((row) => [String(row.id), row]));

  // batches: from the sets tried, so one that started and ended between two passes (a conflict ends it in seconds) is told too
  // when each batch ran (from its start to its end; one that runs: until now): a gate belongs to a batch only if it is of one of the batch's
  // tasks and started in that time. A gate of the same task after the batch ended (the follow-up of a left-out branch) is a gate alone.
  const windows = running ? [{ tasks: new Set((running.tasks || []).map(upper)), from: ms(running.startedAt), to: Infinity }] : [];
  const readyGate = facts ? [...(facts.ready || []), ...(facts.idle || [])].filter((line) => GATE_ACTIONS.has(line.action)).map((line) => upper(line.item)) : [];
  for (const entry of tried) {
    const id = batchIdOf(entry);
    const tasks = (entry.tasks || []).map(upper);
    const isRunning = running && running.key === entry.key && running.startedAt === entry.at;
    if (now - ms(entry.endedAt || entry.at) > KEEP_TOLD_MS) continue;
    const skipped = (entry.skipped || []).filter((one) => one && TASK.test(upper(one.task)));
    const notIn = [...skipped, ...readyGate.filter((task) => !tasks.includes(task) && !skipped.some((one) => upper(one.task) === task)).map((task) => ({ task, why: 'listed for the gate, not picked' }))];
    add('batch-start', `batch-start:${id}`, batchStartText(entry, isRunning ? notIn : skipped), { act: wakeOnStart && Boolean(isRunning), task: tasks.length === 1 ? tasks[0] : '' });
    if (isRunning || !entry.outcome) continue; // no word of its end yet (auto-gate.js writes the outcome, also 'unknown')
    windows.push({ tasks: new Set(tasks), from: ms(entry.at), to: ms(entry.endedAt) || Infinity });
    add('batch-end', `batch-end:${id}`, batchEndText(entry, input.openClicks), { task: tasks.length === 1 ? tasks[0] : '' });
    const pairs = pairsOfKey(entry.key);
    for (const task of tasksIn(entry.left)) {
      const pair = pairs.find((p) => p.task === task) || {};
      add('left-out', `left-out:${task}:${pair.tip || id}`, `${task} ${pair.branch || ''}${pair.tip ? `@${short(pair.tip)}` : ''} ${leftStep(task, pair.branch, (entry.leftWhy || {})[task])}`, { task });
    }
    for (const task of tasksIn(entry.failed)) {
      const pair = pairs.find((p) => p.task === task) || {};
      add('gate-fail', `gate-fail:${task}:${pair.tip || id}`, `${task} ${pair.branch || ''}${pair.tip ? `@${short(pair.tip)}` : ''} failed the gate in the batch: not merged; read logs/auto-gate.log, then fix it`, { task });
    }
  }

  // gates alone (one of a batch is said by its batch)
  // task ids compared whole (TASK-1 is not TASK-10); a gate with no start time belongs to a batch only while that batch runs
  const inBatch = (gate) => {
    const ids = String(gate.task).match(/TASK-\d+(?:\.\d+)*/g) || [];
    const start = ms(gate.startedAt);
    return windows.some((w) => ids.some((id) => w.tasks.has(id)) && (start ? start >= w.from && start <= w.to : w.to === Infinity));
  };
  for (const [key, gate] of Object.entries(gates)) {
    if (inBatch(gate)) continue;
    add('gate-start', `gate-start:${key}:${gateRunId(gate)}`, `${gate.task} gate started on ${short(gate.commit) || '?'}, lane ${gate.lane}${gate.queued ? ' (waiting for its turn)' : ''}`, { act: wakeOnStart, task: TASK.test(gate.task) ? gate.task : '' });
  }
  for (const [key, gate] of Object.entries(before.gates || {})) {
    if (gates[key] && isSameRun(gate, gates[key])) continue;
    if (inBatch(gate)) continue;
    const check = (input.checks || {})[key] || {};
    const endKey = `gate-end:${key}:${gateRunId(gate)}`;
    const about = { task: TASK.test(gate.task) ? gate.task : '' };
    if (gates[key]) { // run again between two passes: how the earlier run ended is no longer recorded, and nothing needs a look
      add('gate-end', endKey, `${gate.task} gate on ${short(gate.commit) || '?'}, lane ${gate.lane}: a newer run replaced it before the monitor saw its result`, { ...about, act: false });
      continue;
    }
    // verify.js's finished record has no startedAt: a result written after this run began is its end
    const ended = Boolean(check.result) && ((gate.startedAt && check.startedAt === gate.startedAt) || ms(check.finishedAt) >= ms(gate.startedAt || gate.queuedAt));
    const result = ended ? String(check.result) : 'gone';
    const passed = result === 'passed';
    add(passed ? 'gate-end' : 'gate-fail', endKey, `${gate.task} gate ${passed ? 'passed' : result === 'gone' ? 'ended with no result' : result} on ${short(check.commit || gate.commit) || '?'}, lane ${gate.lane}`, about);
  }

  // agents
  for (const [id, agent] of Object.entries(agents)) {
    if (before.agents?.[id] || agent.own) continue;
    add('agent-start', `agent-start:${id}:${agent.startedAt}`, `${agent.task || id} ${agent.role || 'agent'} started (${agent.credit ? 'Console credit' : 'another session'})`, { act: false, task: agent.task });
  }
  for (const [id, agent] of Object.entries(before.agents || {})) {
    if (agents[id]) continue;
    const row = rows.get(id) || {};
    const status = row.status ? String(row.status) : 'gone';
    const where = agent.own ? 'this session' : agent.credit ? 'Console credit' : 'another session';
    add('agent-end', `agent-end:${id}:${agent.startedAt}`, `${agent.task || id} ${agent.role || 'agent'} ${status}${row.result ? ` (${clean(row.result, 40)})` : ''} (${where})`, { act: !agent.own, task: agent.task });
  }

  // recorded waits that hold no more
  const anyGate = Object.values(gates).some((gate) => !gate.dead) || Boolean(running) || Boolean(facts && facts.mergeRunning === true);
  const queued = (task) => input.autoGateOn && readyGate.includes(task) && !triedAlready(input.autoGateWhy, task);
  const held = {};
  const reviewing = {};
  const stale = [];
  for (const [rawId, wait] of Object.entries(input.waits || {})) {
    const task = upper(rawId);
    if (!wait || !TASK.test(task)) continue;
    if (wait.on === 'checks') {
      held[task] = anyGate || queued(task) ? iso(now) : (before.held || {})[task] || '';
      const since = Math.max(ms(wait.at), ms(held[task]));
      if (now - since >= STALE_CHECKS_MS) stale.push({ task, wait, since, why: 'no gate or batch runs or is queued for it' });
    } else if (wait.on === 'review') {
      const isOn = Object.values(agents).some((agent) => agent.task === task && agent.role === 'reviewer');
      reviewing[task] = isOn ? iso(now) : (before.reviewing || {})[task] || '';
      const since = Math.max(ms(wait.at), ms(reviewing[task]));
      if (now - since >= STALE_REVIEW_MS) stale.push({ task, wait, since, why: 'no reviewer works on it' });
    }
  }
  if (!paused) {
    for (const { task, wait, since, why } of stale) {
      add('wait-stale', `wait-stale:${task}:${wait.at}`, `${task} waits "on ${wait.on}" (recorded ${hhmm(ms(wait.at))}${wait.why ? `: ${clean(wait.why, 80)}` : ''}) but ${why} since ${hhmm(since)}: clear the wait or record what really holds it`, { task });
    }
  }

  // idle: ready work and nothing runs
  const staleIds = new Set(stale.map((one) => one.task));
  const readyItems = readyOf(facts, staleIds, input);
  const busy = Object.keys(agents).length > 0 || anyGate || Boolean(facts && (facts.gatesRunning || []).length);
  let idle = null;
  if (facts && facts.status !== 'off' && !paused && readyItems.length && !busy) {
    const was = before.idle && before.idle.since ? before.idle : null;
    idle = was ? { ...was, since: iso(ms(was.since) + slept), lastAt: was.lastAt ? iso(ms(was.lastAt) + slept) : '' } : { since: iso(now), count: 0, lastAt: '' };
    const from = idle.count ? ms(idle.lastAt) : ms(idle.since);
    const step = IDLE_STEPS_MS[Math.min(idle.count, IDLE_STEPS_MS.length - 1)];
    if (now - from >= step) {
      const count = idle.count + 1;
      add('idle', `idle:${idle.since}:${count}`, `${readyItems.length} ready and nothing of the project runs for ${minutes(now - ms(idle.since))}: ${named(readyItems.map((line) => `${line.item} ${STEP_WORD[line.action] || line.action}`))}${input.autoGateOn && readyItems.some((line) => GATE_ACTIONS.has(line.action)) && input.autoGateWhy ? ` (autoGate: ${clean(input.autoGateWhy, 120)})` : ''}`);
      idle = { ...idle, count, lastAt: iso(now) };
    }
  }

  const recent = [...(before.recent || []), ...events].slice(-KEEP_EVENTS);
  // epoch names this numbering: a state file that was lost starts seq again, and the watcher's saved cursor must not hide what follows
  const epoch = String(prev?.epoch || '') || crypto.randomBytes(6).toString('hex');
  const state = { version: 1, at: iso(now), epoch, seq, told, agents, gates, held, reviewing, idle, recent, stale: stale.map(({ task, wait, why }) => ({ task, on: wait.on, at: wait.at, why })) };
  return { state, events };
};

// The ready lines that count for idle: a start the coordinator may make (no recorded wait that still holds, no run that failed or was
// stopped, none the monitor starts on the credit), and a reviewed branch for the gate that nobody gates: autoGate off, or on and it said
// it will not take it ("tried already", "nothing to gate").
const readyOf = (facts, staleIds, input) => {
  if (!facts || !Array.isArray(facts.ready)) return [];
  const waits = new Set(Object.keys(facts.waits || {}).map(upper).filter((id) => !staleIds.has(id)));
  const held = new Set([...waits, ...(facts.creditStarts || []).map(upper), ...(facts.failed || []).map(upper)]);
  const starts = facts.ready.filter((line) => START_ACTIONS.has(line.action) && !held.has(upper(line.item)));
  const gateIdle = !input.autoGateOn || /^(tried already|nothing to gate)/.test(String(input.autoGateWhy || ''));
  const gatesReady = gateIdle ? [...facts.ready, ...(facts.idle || [])].filter((line) => GATE_ACTIONS.has(line.action) && !waits.has(upper(line.item))) : [];
  const seen = new Set();
  return [...starts, ...gatesReady].filter((line) => { const id = `${upper(line.item)} ${line.action}`; if (seen.has(id)) return false; seen.add(id); return true; });
};

// What is true now, in one line, for the end of a wake (the 05:11 READY line said a task was ready and nothing else, and the
// coordinator took it to be inside a batch that had ended).
const nowText = (state, { autoGate = {}, facts = null } = {}) => {
  if (!state || !state.at) return 'the monitor has not looked yet';
  const parts = [];
  const running = autoGate.running && autoGate.running.key ? autoGate.running : null;
  const gates = Object.entries(state.gates || {}).filter(([, gate]) => !gate.dead);
  if (running) parts.push(`a batch runs: ${named((running.tasks || []).map(upper))}, since ${hhmm(ms(running.startedAt))}`);
  const alone = gates.filter(([, gate]) => !running || !(running.tasks || []).map(upper).includes(gate.task));
  if (alone.length) parts.push(`${alone.length === 1 ? 'a gate runs' : `${alone.length} gates run`}: ${named(alone.map(([, gate]) => `${gate.task} (${gate.lane})`))}`);
  if (!running && !gates.length) parts.push('no gate or batch runs');
  const agents = Object.values(state.agents || {});
  parts.push(agents.length ? `${agents.length} ${agents.length === 1 ? 'agent works' : 'agents work'}: ${named(agents.map((agent) => `${agent.task || '?'} ${agent.role || ''}`.trim()))}` : 'no agent works');
  if (facts && Array.isArray(facts.ready)) {
    const ready = facts.ready.filter((line) => START_ACTIONS.has(line.action) || GATE_ACTIONS.has(line.action));
    if (ready.length) parts.push(`ready: ${named(ready.map((line) => `${line.item} ${STEP_WORD[line.action] || line.action}`))}`);
  }
  if ((state.stale || []).length) parts.push(`waits that hold no more: ${named(state.stale.map((one) => `${one.task} on ${one.on}`))}`);
  if (facts && facts.agents && facts.agents.paused) parts.push('the owner paused the work');
  return parts.join('; ');
};

// An event told before, whose cause the coordinator has settled since: it is printed, and does not end a wait.
const isSettled = (event, state) => {
  if (!event || !state) return false;
  if (event.kind === 'wait-stale') return !(state.stale || []).some((one) => one.task === event.task);
  if (event.kind === 'idle') return !state.idle || !String(event.key).startsWith(`idle:${state.idle.since}:`);
  return false;
};

// Did the auto gate say it tried this task already? Whole ids only: "tried already: TASK-1.2" says nothing of TASK-1.
const triedAlready = (why, task) => {
  const said = String(why || '');
  return said.startsWith('tried already:') && (said.match(/TASK-\d+(?:\.\d+)*/gi) || []).some((id) => id.toUpperCase() === String(task).toUpperCase());
};

// Does a gate or batch hold or queue this task now? (monitor_task_wait --on checks asks before it writes.)
const holdsOf = (task, { checks = {}, gateRunning, autoGate = {}, facts = null, autoGateOn = false, autoGateWhy = '' } = {}) => {
  const id = upper(task);
  const dead = deadKeys(checks, gateRunning);
  const gates = Object.entries(runningGates(checks)).filter(([key]) => !dead.has(key)).map(([, gate]) => gate);
  const idsOf = (text) => String(text).match(/TASK-\d+(?:\.\d+)*/g) || []; // whole ids: TASK-1 is not TASK-10
  const batch = autoGate.running && autoGate.running.key ? (autoGate.running.tasks || []).map(upper) : null;
  if (batch && batch.includes(id)) return { holds: true, why: 'the running batch holds it' };
  if (gates.some((gate) => idsOf(gate.task).includes(id))) return { holds: true, why: 'a gate of it runs' };
  // a gate of the running batch's own tasks holds nothing else; any other gate may be a batch the coordinator runs
  if (gates.some((gate) => !batch || !idsOf(gate.task).every((one) => batch.includes(one)))) return { holds: true, why: 'a gate runs, and its batch may hold it' };
  if (facts && facts.mergeRunning === true) return { holds: true, why: 'a merge is under way' };
  const readyGate = facts ? [...(facts.ready || []), ...(facts.idle || [])].some((line) => GATE_ACTIONS.has(line.action) && upper(line.item) === id) : false;
  if (autoGateOn && readyGate && !triedAlready(autoGateWhy, id)) return { holds: true, why: 'the monitor gates it in its next batch' };
  const last = (Array.isArray(autoGate.tried) ? autoGate.tried : []).filter((entry) => entry && (entry.tasks || []).map(upper).includes(id)).pop();
  const lastWord = last ? `; the last batch with it ${last.outcome ? `ended ${last.outcome} at ${hhmm(ms(last.endedAt))}` : `started at ${hhmm(ms(last.at))}`}${tasksIn(last.left).includes(id) ? ' and left it out' : ''}` : '';
  const running = batch ? `the running batch (${named(batch)}) does not hold it` : 'no gate or batch runs';
  return { holds: false, why: `${running}${autoGateOn ? '' : ', autoGate is off'}${readyGate ? '' : `, and «Ready now» does not list ${id} for the gate`}${autoGateOn && readyGate ? ', and the monitor tried its branch already' : ''}${lastWord}` };
};

// The branches the last batches left out and nobody moved since, for the coordinator's `next`: [{ task, branch, tip, step }].
const leftOutOf = (autoGate = {}, { ended = new Set() } = {}) => {
  const out = new Map();
  for (const entry of (Array.isArray(autoGate.tried) ? autoGate.tried : [])) {
    if (!entry || !entry.outcome) continue;
    const pairs = pairsOfKey(entry.key);
    for (const pair of pairs) out.delete(pair.task); // a later batch with it says what came of it
    for (const task of tasksIn(entry.left)) {
      const pair = pairs.find((p) => p.task === task);
      if (!pair || ended.has(task)) continue;
      out.set(task, { task, branch: pair.branch, tip: pair.tip, step: leftStep(task, pair.branch, (entry.leftWhy || {})[task]) });
    }
  }
  return [...out.values()];
};

module.exports = { workPass, nowText, isSettled, holdsOf, leftOutOf, pairsOfKey, readyOf, URGENT, STALE_CHECKS_MS, STALE_REVIEW_MS, IDLE_STEPS_MS, SLEEP_GAP_MS };
