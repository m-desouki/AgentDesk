// Claude Code is asking the user for a permission (TASK-678). Show only: nothing here answers the prompt or waits for it.
// One marker per asker, <state>/run/permission/<session>.<agent id | main>: the time and the tool's name, never the call's input.
// Beside it <AgentDesk home>/permission/<same name> holds the marker's path: whatever ends the wait finds it there without looking for the
// project, so hooks/permission-clear.sh costs a shell and no node.
const fs = require('fs');
const path = require('path');
const { isOwnFolder, oldFilesIn } = require('./own-folder');
const { homeOf } = require('./session-binding');

const ID = /^[\w-]{1,128}$/;
const NAME = /^([\w-]{1,128})\.([\w-]{1,128})$/;
const MAIN = 'main';
const MAX_BYTES = 2048;
const MAX_TOOL = 80;
// A session that died says nothing more: its wait is not kept for ever.
const KEEP_MS = 12 * 60 * 60 * 1000;

const waitDir = (stateDir) => path.join(stateDir, 'run', 'permission');
const pointerDir = (env) => path.join(homeOf(env), 'permission');
const nameOf = (session, agent) => (ID.test(session || '') && (!agent || ID.test(agent)) ? `${session}.${agent || MAIN}` : '');

// A new file in the place of whatever was there: never written through a link.
const writeNew = (file, text) => {
  fs.rmSync(file, { force: true });
  fs.writeFileSync(file, text, { mode: 0o600, flag: 'wx' });
};

const noteWait = ({ stateDir, root }, { session, agent = '', tool, now = Date.now() }, env = process.env) => {
  const name = nameOf(session, agent);
  if (!name) return false;
  const dir = waitDir(stateDir);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!isOwnFolder(dir, { stateDir, root })) return false;
  const marker = path.join(dir, name);
  writeNew(marker, `${JSON.stringify({ at: new Date(now).toISOString(), tool: String(tool || '').slice(0, MAX_TOOL), ...(agent ? { agent } : {}) })}\n`);
  fs.mkdirSync(pointerDir(env), { recursive: true, mode: 0o700 });
  // forward slashes: the shell that clears it reads this path, on Windows too
  writeNew(path.join(pointerDir(env), name), `${marker.split(path.sep).join('/')}\n`);
  return true;
};

const clearByName = (name, env) => {
  const pointer = path.join(pointerDir(env), name);
  let marker;
  try {
    if (!fs.lstatSync(pointer).isFile()) return;
    marker = fs.readFileSync(pointer, 'utf8').split('\n')[0];
  } catch { return; } // nothing waits
  if (marker.endsWith(`/run/permission/${name}`)) fs.rmSync(marker, { force: true });
  fs.rmSync(pointer, { force: true });
};

// The events of the node hooks that end a wait. An answered or refused call of a subagent ends with PostToolBatch (the shell hook); one the
// user refused in the main session gives Interrupt and nothing else. A turn of the main session that ends says nothing of its agents'.
const clearOn = (event, env = process.env) => {
  const { hook_event_name: name, session_id: session, agent_id: agent, reason } = event || {};
  if (!ID.test(session || '')) return;
  const isEnded = name === 'SessionEnd' && !['clear', 'resume'].includes(reason);
  if (isEnded) {
    let names = [];
    try { names = fs.readdirSync(pointerDir(env)); } catch { return; }
    for (const file of names) if (NAME.exec(file)?.[1] === session) clearByName(file, env);
    return;
  }
  const isOfAgent = name === 'SubagentStop' || (name === 'StopFailure' && agent);
  const isOfMain = ['UserPromptSubmit', 'Stop', 'Interrupt', 'SessionEnd', 'StopFailure'].includes(name) && !agent;
  if (isOfAgent ? !nameOf(session, agent) || !agent : !isOfMain) return;
  clearByName(nameOf(session, isOfAgent ? agent : ''), env);
};

// The waits on record: [{ session, agent ('' = the main session), tool, at }], oldest first.
const readWaits = (stateDir, now = Date.now()) => {
  let names;
  try { names = fs.readdirSync(waitDir(stateDir)); } catch { return []; }
  return names.map((file) => {
    const parts = NAME.exec(file);
    if (!parts) return null;
    try {
      const full = path.join(waitDir(stateDir), file);
      const stat = fs.lstatSync(full);
      if (!stat.isFile() || stat.size > MAX_BYTES) return null;
      const { at, tool } = JSON.parse(fs.readFileSync(full, 'utf8'));
      if (!(now - Date.parse(at) < KEEP_MS)) return null;
      return { session: parts[1], agent: parts[2] === MAIN ? '' : parts[2], tool: String(tool || '').slice(0, MAX_TOOL), at: new Date(Date.parse(at)).toISOString() };
    } catch { return null; } // being written, or not ours: the next look reads it
  }).filter(Boolean).sort((a, b) => a.at.localeCompare(b.at));
};

// A session that crashed leaves its marker and pointer for good. Removed by the server's sweep, never by a hook: the markers of this
// project older than KEEP_MS, and the pointers of that age whose marker is gone (of any project: a removed one leaves them too).
const pruneWaits = (stateDir, { root, env = process.env, now = Date.now() } = {}) => {
  const old = { fits: NAME, olderThanMs: KEEP_MS, now };
  for (const { file } of oldFilesIn(waitDir(stateDir), { stateDir, root }, old)) fs.rmSync(file, { force: true });
  const pointers = pointerDir(env);
  for (const { name, file } of oldFilesIn(pointers, { stateDir: pointers }, old)) {
    const marker = fs.readFileSync(file, 'utf8').split('\n')[0];
    if (!marker.endsWith(`/run/permission/${name}`) || !fs.existsSync(marker)) fs.rmSync(file, { force: true });
  }
};

module.exports = { noteWait, clearOn, readWaits, pruneWaits, waitDir, KEEP_MS };
