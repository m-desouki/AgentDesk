// Does the server that answers on the port still serve its page, and is the folder it runs from still there? A plugin update deletes the
// old version's folder, and a server started from it goes on answering /api/whoami while the page answers 500.
// Nothing here restarts anything; only the prompt hook's "said once" is written.
const fs = require('fs');
const http = require('http');
const path = require('path');
const { readStateJsonOr } = require('./state-file');
const { updateJson } = require('./safe-write');
const { inspectPids, pidSpace } = require('./file-lock');
const { isRootOf } = require('./checkouts');
const { getJson } = require('./server-version');

const ASK_TIMEOUT_MS = 3000;
const HOOK_TIMEOUT_MS = 500; // a hook must stay fast
const NUDGES_FILE = 'hook-nudges.json';
const FIX = 'Run /agentdesk:start';

// The status of GET / (HEAD in the hook, which needs no body), or 0 when there is no answer in time: a busy server is not judged broken.
const pageStatus = (port, timeoutMs = ASK_TIMEOUT_MS, method = 'GET') => new Promise((resolve) => {
  const request = http.get({ host: '127.0.0.1', port, path: '/', method, timeout: timeoutMs, headers: { Host: `127.0.0.1:${port}` } }, (response) => { response.resume(); resolve(response.statusCode); });
  request.on('timeout', () => { request.destroy(); resolve(0); });
  request.on('error', () => resolve(0));
});

// The folder of server.js: a server says it on /api/whoami; an older one shows it in its command line (`node <flags> <folder>/server.js`,
// where the folder may hold spaces, so it starts at the last " /" or " C:\" before the script's name).
const codeDirInCommand = (command) => {
  const found = /^.*\s((?:[A-Za-z]:)?[\\/].*?[\\/]monitor)[\\/]server\.js(?:\s|"|$)/.exec(String(command || ''));
  return found ? found[1] : '';
};
const isFolderGone = (dir) => {
  if (!dir || !path.isAbsolute(dir)) return false;
  try { fs.statSync(path.join(dir, 'server.js')); return false; } catch (e) { return e.code === 'ENOENT' || e.code === 'ENOTDIR'; }
};

// null when the page answers and the folder is there (or neither can be told); else { status, isCodeGone }.
// who: the server's /api/whoami answer, which the caller has already matched to this project.
const pageTrouble = async (port, who, { timeoutMs = ASK_TIMEOUT_MS, method } = {}) => {
  // another container's folder is not seen from here
  const isHere = !who.pidSpace || who.pidSpace === pidSpace();
  const status = await pageStatus(port, timeoutMs, method);
  const isPageBad = status !== 0 && status !== 200;
  let dir = typeof who.codeDir === 'string' ? who.codeDir : '';
  if (!dir && isPageBad && isHere) dir = codeDirInCommand(inspectPids([who.pid]).get(who.pid)?.command);
  const isCodeGone = isHere && isFolderGone(dir);
  return isPageBad || isCodeGone ? { status: isPageBad ? status : 0, isCodeGone } : null;
};

const GONE = 'its code folder is gone (the plugin was updated)';
const badPage = (status) => `the page does not answer: GET / -> ${status}`;
const troubleWords = ({ status, isCodeGone }) => [status ? badPage(status) : '', isCodeGone ? GONE : ''].filter(Boolean).join('; ');
// What follows "running (pid N)" in `status`, the second line indented under the first.
const statusTail = ({ status, isCodeGone }, logFile) => {
  const head = status ? `, but ${badPage(status)}` : `, but ${GONE}`;
  const next = isCodeGone ? `${status ? `${GONE}. ` : ''}${FIX}` : `${FIX} to restart it; if it stays so, see ${logFile}`;
  return `${head}\n          ${next}`;
};

// For the coordinator's prompt hook: said once a session, '' otherwise.
const deadPageNote = async (config, sessionId, { timeoutMs = HOOK_TIMEOUT_MS } = {}) => {
  const file = path.join(config.stateDir, NUDGES_FILE);
  if ((readStateJsonOr(file, null) || {}).sessions?.[sessionId]?.deadPageAt) return '';
  let who = null;
  try { who = await getJson(config.port, '/api/whoami', AbortSignal.timeout(timeoutMs)); } catch { return ''; }
  if (!who || !isRootOf(who.root, config.root)) return '';
  const trouble = await pageTrouble(config.port, who, { timeoutMs, method: 'HEAD' });
  if (!trouble) return '';
  let first = false;
  updateJson(file, (nudges) => {
    nudges.sessions = nudges.sessions || {};
    const session = nudges.sessions[sessionId] || { questions: [] };
    const at = new Date().toISOString();
    first = !session.deadPageAt;
    nudges.sessions[sessionId] = { ...session, deadPageAt: session.deadPageAt || at, at };
  }, {}, { onCorrupt: 'reset' });
  return first ? `The monitor server runs, but ${troubleWords(trouble)}. Tell the owner, and run /agentdesk:start: it restarts the server when no gate or deploy is running.` : '';
};

module.exports = { pageStatus, codeDirInCommand, pageTrouble, troubleWords, statusTail, deadPageNote };
