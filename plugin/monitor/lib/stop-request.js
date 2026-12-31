// How this project's server is stopped where no process may be stopped from outside (stopRefusal, lib/platform: Windows): it is asked to end
// itself, and nothing else ever happens to it. The request carries the token that this very server wrote into the project's state folder at
// its start (action-token), and the pid it gave as its own. A server that does not know the token is not the one that wrote it.
// The token goes to whatever answered as this project on its port. When that is another program, the server that knew the token is gone, and
// the token with it: a new one is made at every start.
const http = require('http');
const path = require('path');
const { readStateText, isRefused } = require('./state-file');

const STOP_PATH = '/api/stop';
const TIMEOUT_MS = 5000;
const NOT_PRIVATE = 503;
const TOKEN = /^[0-9a-f]{32}$/;

// What the server answers: { status, error } to refuse, null to stop. isToken: does the server accept this text as its token?
// isTokenPrivate: could it show that only this user can read the token file? If not, no token stops it, whoever sends one (NOT_PRIVATE).
// Only the header counts, not the page's cookie, and a request with an Origin comes from a browser: no page can stop the server.
const refusalOf = ({ method, headers, pid }, { isToken, isTokenPrivate = true, ownPid = process.pid }) => {
  if (method !== 'POST') return { status: 405, error: 'POST only' };
  if (headers.origin !== undefined) return { status: 403, error: 'forbidden' };
  if (!isTokenPrivate) return { status: NOT_PRIVATE, error: 'token file not private' };
  if (!isToken(headers['x-monitor-token'])) return { status: 403, error: 'forbidden' };
  if (pid !== String(ownPid)) return { status: 409, error: 'another process was meant' };
  return null;
};

const readToken = (stateDir) => {
  let text;
  try { text = readStateText(path.join(stateDir, 'action-token')).trim(); }
  catch (e) {
    if (e.code === 'ENOENT') return { why: 'its token file is not there, so nothing proves that it is this project\'s server' };
    if (isRefused(e)) return { why: e.message };
    return { why: `its token file cannot be read (${e.code || 'unknown error'}), so nothing proves that it is this project's server` };
  }
  return TOKEN.test(text) ? { token: text } : { why: 'its token file holds no token, so nothing proves that it is this project\'s server' };
};

const WHY = {
  403: 'it does not know this project\'s token, so nothing proves that it is this project\'s server',
  404: 'it is of an older version, which cannot be asked to stop',
  405: 'it is of an older version, which cannot be asked to stop',
  409: 'another server took its place just now',
  [NOT_PRIVATE]: 'at its start it could not make sure that only you can read its token file, so it takes no clicks and no request to stop',
};
// '' when the server was asked and did not refuse (whether it ended is seen on its port), else one clause that says why not.
const askToStop = ({ port, stateDir }, pid) => {
  const { token = '', why = '' } = readToken(stateDir); // without one the server is still asked: it may say why there is none
  return new Promise((resolve) => {
    const request = http.request({ host: '127.0.0.1', port, method: 'POST', path: `${STOP_PATH}?pid=${pid}`, timeout: TIMEOUT_MS, agent: false, headers: { Host: `127.0.0.1:${port}`, ...(token && { 'X-Monitor-Token': token }), 'Content-Length': 0 } }, (response) => {
      response.resume();
      const { statusCode } = response;
      if (statusCode === 200) resolve(why);
      else resolve((statusCode !== NOT_PRIVATE && why) || WHY[statusCode] || `it answered ${statusCode} to the request to stop`);
    });
    request.on('timeout', () => { request.destroy(); resolve('it did not answer the request to stop'); });
    request.on('error', () => resolve(why)); // cut off, as by a server that ends: the port shows it
    request.end();
  });
};

module.exports = { STOP_PATH, refusalOf, askToStop };
