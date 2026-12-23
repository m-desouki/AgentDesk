// The trail of a running subagent, written from what Claude Code hands the hooks: <state>/run/agents/<agent id>.log. One short line per
// event, never any content of the call:
//   + <tool> <model>   the agent calls a tool        (hooks/on-agent-tool.sh, on PreToolUse)
//   - <tool> <model>   the tool answered             (the same, on PostToolUse)
//   f <tool> <model>   the tool failed               (the same, on PostToolUseFailure)
//   j <task id> [ends] a background job of the agent's own started; "ends": Claude Code ends it with the agent's final report (seen for an agent
//                      in the foreground; the job of one in the background goes on, and its end wakes the agent)
//   =                  its turn ended (SubagentStop)
//   !                  the main session's turn ended and the agent was not among what still runs
//   x                  the monitor closed the row without an event of the agent that says so
//   >                  a message gave the agent, whose row was still open, new work (SendMessage), resumed or queued for it
// The file's time is the agent's last sign of life. The tool hooks run for every call of every agent, so they only append to a file that is
// there: no node, no lock, nothing in agents.json. The server's sweep reads the trail and updates the rows (lib/agent-activity.js).
// Beside the log, empty files. Two ask for node at a later event of that agent, the third is a mark:
//   <agent id>.wake     at its next event, whatever it is: its first one names its model; one after an "x" says that it runs
//   <agent id>.unsure   at an event that holds a row key: the launch it came from is not certain
//   <agent id>.listed   the last end of the main session's turn named the agent among what still runs; the file's time is when
// All of them can be read by their owner only.
// No dependencies.
const fs = require('fs');
const path = require('path');
const { appendStateText, emptyStateFile, readStateText } = require('./state-file');
const { oldFilesIn } = require('./own-folder');

const AGENT_ID = /^[\w-]{1,128}$/;
const HANDBACK_TOOL = 'SubagentHandback';
const AGENT_TOOLS = ['Agent', 'Task'];
const KINDS = { log: '.log', wake: '.wake', unsure: '.unsure', listed: '.listed' };
const OWN_NAME = /^[\w-]{1,128}\.(?:log|wake|unsure|listed)$/;
const PRUNE_AFTER_MS = 10 * 60 * 1000;

const beatDir = (stateDir) => path.join(stateDir, 'run', 'agents');
const fileOf = (stateDir, agentId, kind = 'log') => (AGENT_ID.test(agentId || '') ? path.join(beatDir(stateDir), `${agentId}${KINDS[kind]}`) : '');
// Never through a link: the monitor makes none, so one that is there came with the repository.
const has = (stateDir, agentId, kind = 'log') => { try { return !fs.lstatSync(fileOf(stateDir, agentId, kind)).isSymbolicLink(); } catch { return false; } };
const ask = (stateDir, agentId, kind) => { const file = fileOf(stateDir, agentId, kind); if (file) emptyStateFile(file); };
const unask = (stateDir, agentId, kind) => { const file = fileOf(stateDir, agentId, kind); if (file) fs.rmSync(file, { force: true }); };

// A run begins: an empty trail.
const openBeat = (stateDir, agentId) => {
  const file = fileOf(stateDir, agentId);
  if (!file) return;
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  emptyStateFile(file);
  unask(stateDir, agentId, 'listed');
  ask(stateDir, agentId, 'wake');
};
// A trail for an agent that started before anything opened one (the plugin was updated meanwhile). An existing one stays.
const adoptBeat = (stateDir, agentId) => { if (!has(stateDir, agentId)) openBeat(stateDir, agentId); };
const closeBeat = (stateDir, agentId) => { for (const kind of Object.keys(KINDS)) unask(stateDir, agentId, kind); };
const addBeat = (stateDir, agentId, line) => { if (has(stateDir, agentId)) appendStateText(fileOf(stateDir, agentId), `${line}\n`); };

// What the lines say:
//   proven     an event of the agent itself is in it. Without one nothing can be concluded from its silence
//   inTool     a call has no answer yet. A refused call never gets one, so an open call is forgotten when a new one starts after another
//              one's answer. Not a call that started an agent: it can run for an hour beside other calls
//   model      the id its events name, the newest
//   jobs       its own background jobs, in the order they started; its final report ends those marked so
//   last       the newest mark ("j" aside). A failed call after "!" or "x" is what those marks tell of, not a new sign; back: a sign came after
//              the monitor had closed the row; handback: that is the call that delivers its final report. Its
//              answer comes after the end of the turn it ends ("="), and is no new sign then
//   reported   a final report of this run was delivered (called and not failed), with no new work given after it: whatever ends the
//              row afterwards, it is done. One with no answer and no end of the turn, followed by a call of another tool, was not
const parseBeat = (text) => {
  const open = new Map();
  const jobs = new Map(); // id -> does it end with the final report
  let answered = false; let model = ''; let proven = false; let last = ''; let lastTool = ''; let closed = false; let back = false; let reported = false; let unanswered = false;
  for (const line of String(text).split('\n')) {
    const [mark, name = '', named = ''] = line.split(' ');
    if (mark === 'j') { if (name) jobs.set(name, named === 'ends'); continue; }
    if (mark === '>') { reported = false; lastTool = ''; continue; } // nor is the report its last call any more
    if (!['+', '-', 'f', '=', '!', 'x'].includes(mark)) continue;
    if (last === '=' && mark !== '+' && name === HANDBACK_TOOL) continue;
    const isLate = mark === 'f' && (last === '!' || last === 'x');
    if (!isLate) { last = mark === 'f' ? '-' : mark; lastTool = name; }
    if (mark === 'x') { closed = true; back = false; }
    if (closed && (mark === '+' || mark === '-')) back = true;
    if (mark === '!' || mark === 'x') continue;
    proven = true;
    if (name === HANDBACK_TOOL) { reported = mark !== 'f'; unanswered = mark === '+'; }
    else if (mark === '+' && unanswered) reported = false; // it works on: that report did not go through
    if (mark === '=') { open.clear(); answered = false; unanswered = false; continue; }
    if (named) model = named;
    if (mark === '-' || mark === 'f') { open.set(name, Math.max(0, (open.get(name) || 0) - 1)); answered = true; continue; }
    if (answered) for (const tool of open.keys()) if (!AGENT_TOOLS.includes(tool)) open.delete(tool);
    answered = false;
    open.set(name, (open.get(name) || 0) + 1);
    if (name === HANDBACK_TOOL) for (const [id, ends] of jobs) if (ends) jobs.delete(id);
  }
  return { proven, inTool: [...open.values()].some((count) => count > 0), model, jobs: [...jobs.keys()], last, back, reported, handback: (last === '+' || last === '-') && lastTool === HANDBACK_TOOL };
};

// The same with `at`, the time of its newest line, and `listedAt`, when it was last named as running or 0 (ms); null when there is no trail.
const listedAtOf = (stateDir, agentId) => { try { return fs.statSync(fileOf(stateDir, agentId, 'listed')).mtimeMs; } catch { return 0; } };
const readBeat = (stateDir, agentId) => {
  const file = fileOf(stateDir, agentId);
  if (!has(stateDir, agentId)) return null;
  try { const at = fs.statSync(file).mtimeMs; return { at, listedAt: listedAtOf(stateDir, agentId), ...parseBeat(readStateText(file)) }; }
  catch (e) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null; throw e; }
};

// Trails nobody needs: isNeeded(agent id) says which stay. A young file stays too: its row may be about to be written.
const pruneBeats = (stateDir, isNeeded, { root, now } = {}) => {
  for (const { name, file } of oldFilesIn(beatDir(stateDir), { stateDir, root }, { fits: OWN_NAME, olderThanMs: PRUNE_AFTER_MS, now })) {
    if (!isNeeded(name.replace(/\.\w+$/, ''))) fs.rmSync(file, { force: true });
  }
};

// What `background_tasks` of a Stop or SubagentStop event says still runs, or null when this version of Claude Code does not send it.
const OVER = /^(?:completed|failed|killed|stopped|cancell?ed|error)$/i;
const runningTasks = (event) => (Array.isArray(event.background_tasks) ? event.background_tasks.filter((task) => task && task.id && !OVER.test(String(task.status || ''))) : null);

module.exports = { HANDBACK_TOOL, AGENT_TOOLS, fileOf, openBeat, adoptBeat, closeBeat, addBeat, readBeat, parseBeat, pruneBeats, runningTasks, has, ask, unask };
