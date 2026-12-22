// Is the monitor server that answers on the port older than this copy of the plugin, or newer? An update leaves a running server as it
// is, and a running session keeps the version Claude Code loaded when it started.
// A server names its version on /api/whoami, one of 0.2.49 to 0.2.51 only in /api/state (about.version), an older one nowhere: for
// that one the version in its script's path is used where the caller has it, else "before 0.2.49" says enough.
// Nothing here restarts anything.
const fs = require('fs');
const http = require('http');
const path = require('path');
const { updateJson } = require('./safe-write');
const { aboutThisInstall } = require('./problem-report');
const { cliCommand } = require('./cli-command');

const FIRST_NAMED = '0.2.49';
const ASK_TIMEOUT_MS = 1500;
const HOOK_TIMEOUT_MS = 500; // a hook must stay fast
const VERSION = /^(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/; // whole: what a server answers goes into a session's context
const NUDGES_FILE = 'hook-nudges.json';

const partsOf = (version) => { const found = VERSION.exec(String(version || '')); return found ? found.slice(1, 4).map(Number) : null; };
// false also when one of the two cannot be read
const isOlder = (version, than) => {
  const [a, b] = [partsOf(version), partsOf(than)];
  if (!a || !b) return false;
  const at = a.findIndex((part, i) => part !== b[i]);
  return at >= 0 && a[at] < b[at];
};
const ownVersion = () => aboutThisInstall().version;

// .../agentdesk/0.2.35/monitor/server.js -> 0.2.35
const versionInCommand = (command) => (/[\\/](\d+\.\d+\.\d+)[\\/]monitor[\\/]server\.js/.exec(String(command || '')) || [])[1] || '';

// The parsed answer, null when it is not a 200; rejects when there is none in time.
const getJson = (port, pathname, signal) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path: pathname, agent: false, signal, headers: { Host: `127.0.0.1:${port}` } }, (response) => {
    const chunks = [];
    response.on('data', (chunk) => chunks.push(chunk));
    response.on('error', reject);
    response.on('end', () => {
      if (response.statusCode !== 200) { resolve(null); return; }
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { reject(e); }
    });
  }).on('error', reject);
});

// The server of the project at root -> its version, `before 0.2.49`, or '' when that cannot be told (no answer in time, another
// project's server, a state it cannot build). who: its /api/whoami answer when the caller has it.
const runningVersion = async (port, root, { who = null, command = '', timeoutMs = ASK_TIMEOUT_MS } = {}) => {
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const answer = who || await getJson(port, '/api/whoami', signal);
    if (!answer || typeof answer.root !== 'string' || path.resolve(answer.root) !== root) return '';
    if (partsOf(answer.version)) return answer.version;
    const fromPath = versionInCommand(command);
    if (fromPath) return fromPath;
    const state = await getJson(port, '/api/state', signal);
    if (!state) return '';
    if (state.about) return partsOf(state.about.version) ? state.about.version : '';
    return `before ${FIRST_NAMED}`;
  } catch { return ''; }
};
const isStale = (running, own) => (running === `before ${FIRST_NAMED}` ? !isOlder(own, FIRST_NAMED) : isOlder(running, own));

const WAIT = 'If a gate or a deploy is running, wait until it ends.';
// For `start` and `status`; '' unless the server is older.
const staleServerLine = (running, own = ownVersion()) => (isStale(running, own)
  ? `the running server is version ${running}, older than this plugin (${own}), and stays so until it is restarted: ${cliCommand('restart')}. ${WAIT}` : '');

const readNudges = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { return {}; } };

// For the session-start text, once per session; '' otherwise. The plugin's version is also kept for the page (pluginVersion),
// and corrected when the plugin went back to an older one.
const staleServerNote = async (config, sessionId, { timeoutMs = HOOK_TIMEOUT_MS, own = ownVersion() } = {}) => {
  const file = path.join(config.stateDir, NUDGES_FILE);
  const before = readNudges(file);
  if (before.sessions?.[sessionId]?.oldServerAt) return '';
  const running = await runningVersion(config.port, config.root, { timeoutMs });
  if (!isStale(running, own)) {
    // a session older than the server says nothing about which plugin is installed
    if (before.pluginVersion && before.pluginVersion !== own && !isOlder(own, running)) updateJson(file, (nudges) => { nudges.pluginVersion = own; }, {}, { onCorrupt: 'reset' });
    return '';
  }
  let first = false;
  updateJson(file, (nudges) => {
    nudges.sessions = nudges.sessions || {};
    const session = nudges.sessions[sessionId] || { questions: [] };
    const at = new Date().toISOString();
    first = !session.oldServerAt;
    nudges.pluginVersion = own;
    nudges.sessions[sessionId] = { ...session, oldServerAt: session.oldServerAt || at, at };
  }, {}, { onCorrupt: 'reset' });
  return first ? `The running monitor server is version ${running}, older than the installed plugin (${own}): the page and its checks stay on the old version until it is restarted. Tell the owner, and restart it with \`${cliCommand('restart')}\` when no gate or deploy is running; while one runs, wait.` : '';
};

// For a session whose own code is older than the running server, once per session; '' otherwise. Only /api/whoami is asked: a server
// that names no version there is not newer than this code.
const olderPluginNote = async (config, sessionId, { timeoutMs = HOOK_TIMEOUT_MS, own = ownVersion() } = {}) => {
  const file = path.join(config.stateDir, NUDGES_FILE);
  if (readNudges(file).sessions?.[sessionId]?.oldPluginAt) return '';
  let who = null;
  try { who = await getJson(config.port, '/api/whoami', AbortSignal.timeout(timeoutMs)); } catch { return ''; }
  if (!who || typeof who.root !== 'string' || path.resolve(who.root) !== config.root || !isOlder(own, who.version)) return '';
  let first = false;
  updateJson(file, (nudges) => {
    nudges.sessions = nudges.sessions || {};
    const session = nudges.sessions[sessionId] || { questions: [] };
    const at = new Date().toISOString();
    first = !session.oldPluginAt;
    nudges.sessions[sessionId] = { ...session, oldPluginAt: session.oldPluginAt || at, at };
  }, {}, { onCorrupt: 'reset' });
  return first ? `This session runs AgentDesk ${own} and the monitor runs ${who.version}: ask the user to reopen Claude Code to load the new one (in a terminal, /reload-plugins does it too).` : '';
};

// For the page: the plugin's version when a session found this server older than it, else ''.
const newerPluginVersion = (stateDir, serverVersion) => {
  const { pluginVersion } = readNudges(path.join(stateDir, NUDGES_FILE));
  return isOlder(serverVersion, pluginVersion) ? pluginVersion : '';
};

module.exports = { isOlder, versionInCommand, runningVersion, staleServerLine, staleServerNote, olderPluginNote, newerPluginVersion };
