// The Console key from the owner's terminal to the one monitor that waits for it, on a computer with no store for keys (credit-key.js).
//
// INTERFACE
//   waitForKey({ id, project, usd, ms, take, env })   the server's side -> { key: Promise of { key, since }, or null after cancel(), cancel() }.
//                                               take(key): makes it this project's and gives since when; when it throws, the terminal
//                                               hears why and the question goes on waiting.
//                                               Rejects with KeyError 'no-answer' after `ms`. While a debugger is open here
//                                               (lib/no-debugger.js) it throws KeyError 'debugger', and a key that comes is not read.
//                                               Throws 'no-window' on Windows
//   waitingMonitors(env)                        who waits now: [{ id, project, usd, socket }]. usd: the limit per month a key says yes to
//   giveKey(waiting, key)                       the terminal's side: true when that monitor took it. Throws KeyError when it said why not
//
// The key does not go over the monitor's port: whoever listens there while the monitor is off would get it, another user of the machine
// too. Each question has a socket of its own instead, in a new folder that only this account can open, and a record in <home>/credit/waiting
// that says what is asked. Not on Windows: a socket has no folder there that could keep others out, so the key is not asked for (find-claude.js
// finds no program there either). So a key can only reach the question it was typed for. A program of the same account can still imitate all this.
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { homeOf, readOwn, writeOwn } = require('./session-binding');
const { pidAlive } = require('./pid-alive');
const files = require('./platform/files');
const { debuggerOpen } = require('./no-debugger');
const { keyProblem, KeyError } = require('./console-key');

const WAIT_ID = /^[0-9a-f]{8}$/;
const MAX_LINE = 1024;
const MAX_FOLDER = 70; // the path of a socket may have about 100 characters
const waitingDir = (env) => path.join(homeOf(env), 'credit', 'waiting');

// One line from a connection, or '' when it ends, says too much or takes too long.
const readLine = (connection, ms) => new Promise((resolve) => {
  let text = '';
  connection.setEncoding('utf8').setTimeout(ms, () => { connection.destroy(); });
  connection.on('data', (chunk) => { text += chunk; if (text.includes('\n')) resolve(text.split('\n')[0]); else if (text.length > MAX_LINE) connection.destroy(); });
  connection.on('error', () => resolve('')).on('close', () => resolve(''));
});

// What the server says of a key it did not take: 'why ' and { code, project, folder }.
// The terminal prints it, so a code is letters and dashes and nothing else.
const CODE = /^[a-z-]{1,30}$/;
const whyOf = (said) => {
  if (!said.startsWith('why ')) return null;
  try { const why = JSON.parse(said.slice(4)); return typeof why?.code === 'string' && CODE.test(why.code) ? why : null; } catch { return null; }
};
const waitForKey = ({ id, project, usd, ms, take = async () => null, env = process.env }) => {
  if (files.isWindows) throw new KeyError('no-window');
  if (debuggerOpen()) throw new KeyError('debugger');
  const temp = [os.tmpdir(), '/tmp'].map((dir) => fs.realpathSync(dir)).find((dir) => dir.length <= MAX_FOLDER) || '/tmp';
  const folder = fs.mkdtempSync(path.join(temp, 'agentdesk-key-')); // mode 0700
  const socket = path.join(folder, 's');
  const record = path.join(waitingDir(env), `${id}.json`);
  let settle = null;
  let isOver = false;
  const key = new Promise((resolve, reject) => { settle = { resolve, reject }; });
  const server = net.createServer({ pauseOnConnect: true }, async (connection) => {
    if (debuggerOpen()) { connection.on('error', () => {}).setTimeout(5000, () => connection.destroy()).end('why {"code":"debugger"}\n'); return; }
    connection.resume();
    const typed = await readLine(connection, 5000);
    if (isOver || keyProblem(typed)) { connection.end('no\n'); return; }
    let since = null;
    try { since = await take(typed); } catch (e) { connection.end(e instanceof KeyError ? `why ${JSON.stringify({ code: e.code, project: e.project, folder: e.folder })}\n` : 'no\n'); return; }
    connection.end('yes\n', () => connection.destroy());
    end(() => settle.resolve({ key: typed, since }));
  });
  let timer = null;
  const end = (say) => {
    isOver = true;
    clearTimeout(timer);
    server.close();
    fs.rmSync(record, { force: true });
    fs.rmSync(folder, { recursive: true, force: true });
    say();
  };
  timer = setTimeout(() => end(() => settle.reject(new KeyError('no-answer'))), ms);
  server.on('error', () => end(() => settle.reject(new KeyError('no-window'))));
  server.listen(socket, () => {
    try { fs.chmodSync(socket, 0o600); writeOwn(record, { id, project, usd, socket, pid: process.pid, until: new Date(Date.now() + ms).toISOString() }); } catch { end(() => settle.reject(new KeyError('no-window'))); }
  });
  return { key, cancel: () => end(() => settle.resolve(null)) };
};

const waitingMonitors = (env = process.env) => {
  const dir = waitingDir(env);
  let names = [];
  try { names = fs.readdirSync(dir).filter((name) => WAIT_ID.test(name.slice(0, -5)) && name.endsWith('.json')); } catch { /* none ever waited */ }
  return names.flatMap((name) => {
    let waiting = null;
    try { waiting = readOwn(path.join(dir, name)); } catch { return []; }
    if (!waiting || waiting.id !== name.slice(0, -5) || !Number.isInteger(waiting.pid)) return [];
    if (pidAlive(waiting.pid) && Date.parse(waiting.until) > Date.now()) return [waiting];
    fs.rmSync(path.join(dir, name), { force: true }); // its server is gone
    return [];
  });
};

const isOursAlone = (folder) => { try { const stat = fs.lstatSync(folder); return stat.isDirectory() && stat.uid === process.getuid() && (stat.mode & 0o077) === 0; } catch { return false; } };
const giveKey = async ({ socket }, key) => {
  if (files.isWindows || typeof socket !== 'string' || !path.isAbsolute(socket) || !isOursAlone(path.dirname(socket))) return false;
  const connection = net.connect(socket);
  const answer = readLine(connection, 5000);
  connection.write(`${key}\n`);
  const said = await answer;
  const why = whyOf(said);
  if (why) throw new KeyError(why.code, why);
  return said === 'yes';
};

module.exports = { waitForKey, waitingMonitors, giveKey, WAIT_ID };
