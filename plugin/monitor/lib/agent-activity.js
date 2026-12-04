// A subagent's real last activity, from its own transcript. Every turn and every tool call or result the agent makes is a
// line in that file, so its mtime moves while the agent works even when it never reports progress (2026-11-28: 19 of 78
// rows had no progress at all and still showed "working" until SILENT_AFTER_MS).
// The server's sweep copies it into agents.json as `lastActivity` (plus `inTool` when a tool call in the transcript tail has
// not answered yet), so the page and any stall watcher read one field instead of every agent's file.
// Silent ("no updates", presumed gone: lib/agent-stall.js isPresumedGone):
//   - an agent inside a tool call that never answered: quiet for UPDATE_QUIET_MS (a long test run or foreground sub-agent writes
//     nothing until the tool answers);
//   - a row with no transcript (recorded by hand): no updatedAt for UPDATE_QUIET_MS.
// A row with a known transcript that is merely quiet is NOT silent any more: it stays working and wears the stall badge (amber at
// half the stall limit, red past it, lib/agent-stall.js). A network cut ends a run with no SubagentStop and leaves a tool result as
// the newest line: that row shows red from 30 min and the sweep closes it as stopped after 60 min (lib/ended-agents.js).
const fs = require('fs');
const path = require('path');
const { updateJson } = require('./safe-write');
const { transcriptOf } = require('./ended-agents');

const ACTIVE_QUIET_MS = 12 * 60 * 1000; // longer than the longest foreground Bash call (10 min) between two transcript lines
const UPDATE_QUIET_MS = 45 * 60 * 1000;
const TAIL_BYTES = 16 * 1024;

const timeOf = (iso) => Date.parse(iso || '') || 0;
const lastActivityMs = (agent) => Math.max(timeOf(agent.updatedAt), timeOf(agent.lastActivity));
const quietLimitOf = (agent) => (agent.lastActivity && !agent.inTool ? ACTIVE_QUIET_MS : UPDATE_QUIET_MS);
const isSilent = (agent, now = Date.now()) => agent.status === 'working' && now - lastActivityMs(agent) > quietLimitOf(agent);

// Lines the harness writes between a tool call and its answer (api requests, attachments, data-flow records): not messages.
const NON_MESSAGE_TYPES = new Set(['api-request', 'api-request-blob', 'attachment', 'data-flow-records']);

const blocksOf = (entry) => (entry && entry.message && Array.isArray(entry.message.content) ? entry.message.content.filter(Boolean) : []);

// Reads the transcript's last TAIL_BYTES and returns its parsed lines (a first line cut by the read is dropped),
// or null when the newest line cannot be parsed: a tool call longer than the tail is cut at its start.
const tailEntriesOf = (file, size) => {
  const fd = fs.openSync(file, 'r');
  let text;
  try {
    const length = Math.min(size, TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    fs.readSync(fd, buffer, 0, length, size - length);
    text = buffer.toString('utf8');
  } finally { fs.closeSync(fd); }
  const lines = text.split('\n').filter((line) => line.trim());
  const parsed = [];
  for (let i = 0; i < lines.length; i++) {
    try { parsed.push(JSON.parse(lines[i])); } catch { if (i === lines.length - 1) return null; /* else the first line, cut by the read */ }
  }
  return parsed;
};

// True while some tool call in the tail has no answer after it. Parallel calls answer one by one, so the last line alone says
// nothing: the open ids are tracked through the whole tail.
const waitsOnTool = (entries) => {
  if (entries === null) return true;
  const open = new Set();
  for (const entry of entries) {
    if (!entry || NON_MESSAGE_TYPES.has(entry.type)) continue;
    for (const block of blocksOf(entry)) {
      if (entry.type === 'assistant' && block.type === 'tool_use') open.add(block.id);
      else if (entry.type === 'user' && block.type === 'tool_result') open.delete(block.tool_use_id);
    }
  }
  return open.size > 0;
};

// A failure for one row must not stop the sweep for the others; each file is reported once, not every sweep.
const reported = new Set();
const reportOnce = (file, error) => {
  const key = `${file}:${error.code || error.message}`;
  if (reported.has(key)) return;
  reported.add(key);
  console.error(`agent activity: cannot read ${file}: ${error.code || error.message}`);
};

// { at, inTool } from the transcript, or null when there is none to read (not written yet, a row recorded by hand, or a read error).
const transcriptActivityOf = (agent, root) => {
  const file = transcriptOf(agent, root);
  if (!file) return null;
  let stat;
  try { stat = fs.statSync(file); } catch (error) { if (error.code !== 'ENOENT') reportOnce(file, error); return null; }
  let inTool = false;
  try { inTool = waitsOnTool(tailEntriesOf(file, stat.size)); } catch { /* unreadable for a moment: the time alone still counts */ }
  return { at: new Date(stat.mtimeMs).toISOString(), inTool };
};

const changed = (agent, activity) => activity.at !== agent.lastActivity || activity.inTool !== Boolean(agent.inTool);

// Writes lastActivity / inTool for the working rows whose transcript moved; returns their ids. Locks only when something changed.
const refreshActivity = ({ stateDir, root }) => {
  const file = path.join(stateDir, 'agents.json');
  let agents;
  try { agents = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return []; }
  const found = new Map();
  for (const [id, agent] of Object.entries(agents)) {
    if (!agent || agent.status !== 'working') continue;
    const activity = transcriptActivityOf(agent, root);
    if (activity && changed(agent, activity)) found.set(id, activity);
  }
  if (!found.size) return [];
  const written = [];
  updateJson(file, (current) => {
    for (const [id, activity] of found) {
      if (!current[id] || current[id].status !== 'working') continue; // finished meanwhile
      const { inTool: _inTool, ...rest } = current[id];
      current[id] = { ...rest, lastActivity: activity.at, ...(activity.inTool ? { inTool: true } : {}) };
      written.push(id);
    }
  });
  return written;
};

module.exports = { refreshActivity, isSilent, lastActivityMs, transcriptActivityOf, ACTIVE_QUIET_MS, UPDATE_QUIET_MS };
