// Safety net for agent rows the recorder hook opened but never closed. The harness sends no SubagentStop when a background
// agent is stopped (TaskStop, an interrupt, a rejected tool): such rows stayed "working" for hours. The agent's own transcript
// tells the truth, so a row is closed as "stopped" when
//   it is a hook row whose transcript ends with the harness's interrupt line and has not moved for ENDED_QUIET_MS, or
//   it has a transcript (or a lastActivity copied from one), is not inside a tool call, and has been quiet for SILENT_QUIET_MS.
// Rows with no transcript trail (the coordinator's own records) and deploy-<commit> rows are never touched.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { updateJson } = require('./safe-write');
const { handsBack } = require('./agent-background');

const ENDED_QUIET_MS = 2 * 60 * 1000;
const SILENT_QUIET_MS = 60 * 60 * 1000;
const TAIL_BYTES = 16 * 1024;
const INTERRUPTED = '[Request interrupted by user';

const claudeDir = () => process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
// Claude Code names a project's transcript folder after its path, every non-alphanumeric character turned into "-".
const transcriptOf = (agent, root) => {
  if (agent.transcript) return agent.transcript;
  if (!agent.session || !agent.agentId || !/^[\w-]+$/.test(agent.session + agent.agentId)) return '';
  return path.join(claudeDir(), 'projects', String(root).replace(/[^A-Za-z0-9]/g, '-'), agent.session, 'subagents', `agent-${agent.agentId}.jsonl`);
};

const lastEntryOf = (file, size) => {
  const fd = fs.openSync(file, 'r');
  try {
    const length = Math.min(size, TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    fs.readSync(fd, buffer, 0, length, size - length);
    const lines = buffer.toString('utf8').split('\n').filter((line) => line.trim());
    for (let i = lines.length - 1; i >= 0; i--) { try { return JSON.parse(lines[i]); } catch { /* cut by the read */ } }
  } finally { fs.closeSync(fd); }
  return null;
};

const wasInterrupted = (entry) => {
  const content = entry && entry.type === 'user' && entry.message ? entry.message.content : null;
  const texts = typeof content === 'string' ? [content] : Array.isArray(content) ? content.map((block) => block && block.text) : [];
  return texts.some((text) => String(text || '').startsWith(INTERRUPTED));
};

// Did the agent deliver its final report (SubagentHandback) as its very last act? Only the last transcript entry of any type counts: the
// handback itself, or the tool result right after it. Any later entry (a user turn from SendMessage, a notification) means the agent
// was resumed and is thinking, however silent it is.
const isToolResult = (entry) => Boolean(entry) && entry.type === 'user' && entry.message && Array.isArray(entry.message.content) && entry.message.content.length > 0 && entry.message.content.every((block) => block && block.type === 'tool_result');
const handedBack = (file, size) => {
  const fd = fs.openSync(file, 'r');
  try {
    const length = Math.min(size, TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    fs.readSync(fd, buffer, 0, length, size - length);
    const lines = buffer.toString('utf8').split('\n').filter((line) => line.trim());
    const parse = (line) => { try { return JSON.parse(line); } catch { return null; } };
    const last = parse(lines[lines.length - 1] || '');
    if (!last) return false;
    if (last.type === 'assistant') return handsBack(last);
    return isToolResult(last) && handsBack(parse(lines[lines.length - 2] || ''));
  } finally { fs.closeSync(fd); }
};

const timeOf = (iso) => Date.parse(iso || '') || 0;

// Why this working row has ended, or '' while it may still be running (or there is no transcript trail to tell by).
//   'interrupted': a hook row whose transcript ends with the interrupt line and has been still for ENDED_QUIET_MS;
//   'silent': any row with a transcript or a lastActivity, not inside a tool call, quiet for SILENT_QUIET_MS (a crashed agent
//             sends no SubagentStop; a live one writes to its transcript, and one inside a tool call is left open).
const endReasonOf = (agent, root, now) => {
  const file = transcriptOf(agent, root);
  let stat = null;
  if (file) { try { stat = fs.statSync(file); } catch { stat = null; } }
  const lastAt = Math.max(stat ? stat.mtimeMs : 0, timeOf(agent.lastActivity), timeOf(agent.updatedAt));
  if (stat && agent.recordedBy === 'hook') {
    const quietMs = now - stat.mtimeMs;
    if (quietMs >= ENDED_QUIET_MS && now - timeOf(agent.updatedAt) >= ENDED_QUIET_MS) {
      try { if (wasInterrupted(lastEntryOf(file, stat.size))) return 'interrupted'; } catch { /* unreadable: the time rule still applies */ }
    }
  }
  if (stat && now - stat.mtimeMs >= ENDED_QUIET_MS && now - timeOf(agent.updatedAt) >= ENDED_QUIET_MS) {
    try { if (handedBack(file, stat.size)) return 'handback'; } catch { /* unreadable: the time rule still applies */ }
  }
  if ((stat || agent.lastActivity) && !agent.inTool && now - lastAt >= SILENT_QUIET_MS) return 'silent';
  return '';
};

// (0.2.42) When the agent really stopped: the transcript's last write or the row's lastActivity, whichever is later. The sweep
// runs up to an hour after that, and stamping its own time as endedAt stretched every duration and median built on it.
// Never before the start, never after now; 0 when there is no trail (the caller keeps now).
const lastActiveAtOf = (agent, root, now) => {
  const file = transcriptOf(agent, root);
  let mtime = 0;
  if (file) { try { mtime = fs.statSync(file).mtimeMs; } catch { mtime = 0; } }
  const at = Math.max(mtime, timeOf(agent.lastActivity));
  if (!at) return 0;
  return Math.min(now, Math.max(at, timeOf(agent.startedAt)));
};

const isOpenRow = (agent) => agent && agent.status === 'working' && !/^deploy-/.test(String(agent.id || ''));

// Closes the ended rows in agents.json; returns their ids. Reads first and locks only when there is something to close.
const closeEndedAgents = ({ stateDir, root, now = Date.now() }) => {
  const file = path.join(stateDir, 'agents.json');
  let agents;
  try { agents = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return []; }
  const reasons = new Map();
  for (const [id, agent] of Object.entries(agents)) {
    if (!isOpenRow(agent)) continue;
    const reason = endReasonOf(agent, root, now);
    if (reason) reasons.set(id, { reason, endedMs: lastActiveAtOf(agent, root, now) || now });
  }
  if (!reasons.size) return [];
  const closed = [];
  const at = new Date(now).toISOString();
  updateJson(file, (current) => {
    for (const [id, { reason, endedMs }] of reasons) {
      if (!isOpenRow(current[id])) continue; // closed meanwhile: that verdict stays
      const { waitingBackground: _waiting, ...row } = current[id];
      // endedAt: when it stopped working; updatedAt: when the monitor learned it (the sweep).
      const endedAt = new Date(endedMs).toISOString();
      if (reason === 'handback') { current[id] = { ...row, status: 'done', endedBy: 'transcript-handback', endReason: reason, endedAt, updatedAt: at }; closed.push(id); continue; }
      current[id] = { ...row, status: 'stopped', endedBy: `transcript-${reason}`, endReason: reason, endedAt, updatedAt: at };
      closed.push(id);
    }
  });
  return closed;
};

module.exports = { closeEndedAgents, endReasonOf, lastActiveAtOf, transcriptOf, lastEntryOf, ENDED_QUIET_MS, SILENT_QUIET_MS };
