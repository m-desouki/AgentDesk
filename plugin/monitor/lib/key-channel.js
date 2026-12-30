// The way of the Console key from this server to the claude of one run (credit-run.js), which asks for it through its apiKeyHelper
// (key-ask.js). So the key is in no environment, on no command line and in no file. Read lib/credit-run.js "WHERE THE KEY GOES" first.
//
// INTERFACE
//   openKeyChannel(key) -> Promise of
//     { port, command,      the command for claude's apiKeyHelper setting. It names the port and holds no secret
//       allow(pid),         the run's own process. Before that nobody gets the key
//       given(),            how many times the key was handed over
//       close() }           no key from here on; the port is gone, also when this server dies, for nothing of it is on the disk
//   ownsConnection(ends, root, signal)   is the other end of this connection held by `root` or a process below it. ends: as a socket of ours
//                       names them, { remoteAddress, remotePort, localAddress, localPort }. An aborted signal ends the look with false, and so
//                       does a look that ran out of time
//
// WHO GETS IT
//   Any program can connect to a port, so connecting proves nothing, and neither does anything the asker could say: the command can be
//   read by the whole machine. The system is asked instead which process holds the other end of this very connection, and the key goes
//   out only when that process is the run's claude or was started below it. A connection cannot move into another process tree.
//   A process is told by its number, and the number of one that ended is given to another. So the holder has to be below the run before
//   and after we ask who holds the connection, and it and every process between it and the run with the same start: then they are the
//   same ones, and they were there in between.
//   Two addresses and two ports name one connection, the ports alone do not: the port listens on 127.0.0.1 only, but a program here can
//   connect to it from any address of this computer, also with the port number that the helper has at 127.0.0.1. So both ends must be
//   127.0.0.1 before anybody looks. While a connection of ours is open no other can have the same four, and one whose other end
//   closed during the look gets nothing. What we write goes to the connection that was looked up, never to a later one like it.
//   Where the system does not answer, nobody gets the key and the run fails. Where it answers too slowly (a busy Mac), it is asked again
//   with more time while the asker waits: only an answer can give the key, and after LOOK_ALL_MS nobody gets it.
//   It has to be a port: Node.js can tell neither who is at the other end of a socket in the file system nor which end is which.
const fs = require('fs');
const net = require('net');
const path = require('path');
const { execFile } = require('child_process');
const { NO_DEBUGGER } = require('./no-debugger');

const HOST = '127.0.0.1';
// The time of the first look, for all that it asks. On a very busy Mac lsof takes several seconds, at a load of 40 more than ten. A look that
// ran out of time (not one that was refused or named another process) is made again with twice the time, and an asker that is not proven by
// LOOK_ALL_MS loses its place. key-ask.js waits longer than that and SEND_MS together. claude 2.1.358 waited 70 seconds for its helper.
const LOOK_MS = 10000;
const LOOK_ALL_MS = 60000;
const MAX_LOOKS = 4; // 10, 20 and 30 seconds fill LOOK_ALL_MS already
const SEND_MS = 2000;
const MAX_ASKERS = 8; // at once; claude asks once at a time
const MAX_DEPTH = 20;

// A look that ran out of time. Nothing of what was written until then counts
class LateError extends Error {}

// lsof ends with 1 when it found nothing. Rejects with LateError when execFile killed it because its time was up
const output = (file, args, ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) { resolve(''); return; }
  const child = execFile(file, args, { env: { PATH: '/usr/bin:/bin' }, cwd: '/', timeout: ms, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (error, stdout) => {
    if (error?.killed && error.code == null && !signal?.aborted) reject(new LateError()); // a code: it wrote too much, or was not started
    else resolve(error ? '' : stdout);
  });
  signal?.addEventListener('abort', () => child.kill('SIGKILL'), { once: true }); // the option `signal` would only ask it to end
});

// '<pid>:<start> ...' from this process up to `root`, or '' when it is not below it. rowOf(pid): { parent, start }, read anew each time where
// that is possible: a process that ended in the middle of the walk leaves its child to another parent.
const chainTo = (pid, root, rowOf) => {
  const links = [];
  let [at, row] = [pid, rowOf(pid)];
  for (let i = 0; i < MAX_DEPTH && row?.start; i += 1) {
    links.push(`${at}:${row.start}`);
    if (at === root) return links.join(' ');
    const above = rowOf(row.parent);
    const again = rowOf(at);
    if (again?.parent !== row.parent || again.start !== row.start) return '';
    [at, row] = [row.parent, above];
  }
  return '';
};

// Linux: /proc/net/tcp has the inode of each connection, /proc/<pid>/fd the inodes that a process holds.
const rowInProc = (pid) => {
  try { const rest = fs.readFileSync(`/proc/${pid}/stat`, 'utf8').replace(/^.*\)/s, '').trim().split(' '); return { parent: Number(rest[1]), start: rest[19] }; } catch { return null; } // start: in ticks since the computer started
};
const inodeOf = (table, { from, to }) => {
  const end = (port) => `0100007F:${port.toString(16).toUpperCase().padStart(4, '0')}`;
  const line = table.split('\n').map((text) => text.trim().split(/\s+/)).find(([, local, remote]) => local === end(from) && remote === end(to));
  return line && /^[1-9]\d*$/.test(line[9]) ? line[9] : '';
};
const holdsInode = (pid, inode) => {
  try { return fs.readdirSync(`/proc/${pid}/fd`).some((fd) => { try { return fs.readlinkSync(`/proc/${pid}/fd/${fd}`) === `socket:[${inode}]`; } catch { return false; } }); } catch { return false; }
};
const ownsInProc = (ports, root) => {
  const inode = inodeOf(fs.readFileSync('/proc/net/tcp', 'utf8'), ports);
  if (!inode) return false;
  return fs.readdirSync('/proc').filter((name) => /^\d+$/.test(name)).map(Number).some((pid) => {
    const chain = chainTo(pid, root, rowInProc);
    return chain && holdsInode(pid, inode) && chainTo(pid, root, rowInProc) === chain;
  });
};

// macOS: lsof names the processes that hold it (a line p<pid>, then n<address> for each connection of that one). ps comes before it and
// after it, one after the other and never at once: lsof can take seconds.
const ownsInLsof = async ({ from, to }, root, signal, ms) => {
  const until = performance.now() + ms; // not the clock of the day, which can be set
  const ask = (file, args) => output(file, args, Math.max(1, Math.floor(until - performance.now())), signal);
  const chains = async () => {
    const rows = new Map((await ask('/bin/ps', ['-axo', 'pid=,ppid=,lstart='])).split('\n').map((line) => line.trim().split(/\s+/)).map(([pid, parent, ...start]) => [Number(pid), { parent: Number(parent), start: start.join(' ') }]));
    return (pid) => chainTo(pid, root, (at) => rows.get(at));
  };
  const before = await chains();
  const holders = [];
  let pid = 0;
  for (const line of (await ask('/usr/sbin/lsof', ['-nPbw', `-iTCP@${HOST}:${from}`, '-Fpn'])).split('\n')) {
    if (line[0] === 'p') pid = Number(line.slice(1));
    if (line === `n${HOST}:${from}->${HOST}:${to}`) holders.push(pid);
  }
  if (!holders.length) return false;
  const after = await chains();
  return holders.every((holder) => before(holder) && before(holder) === after(holder));
};
const isLoopback = (address) => address === HOST || address === `::ffff:${HOST}`;
const isInside = ({ remoteAddress, localAddress }) => isLoopback(remoteAddress) && isLoopback(localAddress);
// 'yes', 'no', or 'late': the system gave no answer within `ms`
const lookAt = async (ends, root, signal, ms) => {
  if (!isInside(ends)) return 'no';
  const ports = { from: ends.remotePort, to: ends.localPort };
  try { return (process.platform === 'linux' ? ownsInProc(ports, root) : await ownsInLsof(ports, root, signal, ms)) ? 'yes' : 'no'; } catch (e) { return e instanceof LateError ? 'late' : 'no'; }
};
const ownsConnection = async (ends, root, signal) => (await lookAt(ends, root, signal, LOOK_MS)) === 'yes';
// Looks again while the looks run out of time, each with twice the time of the one before, all within LOOK_ALL_MS
const ownsAtLast = async (ends, root, signal, isOver) => {
  const began = performance.now();
  for (let [ms, looks] = [LOOK_MS, 0]; looks < MAX_LOOKS; [ms, looks] = [ms * 2, looks + 1]) {
    const left = Math.floor(LOOK_ALL_MS - (performance.now() - began));
    if (left < 1 || signal.aborted || isOver()) return false;
    const seen = await lookAt(ends, root, signal, Math.min(ms, left));
    if (seen !== 'late') return seen === 'yes';
  }
  return false;
};

// The helper goes along as words and not as a file: read here, once, for the credit host starts runs also after an update removed this folder.
const sourceOf = (name) => fs.readFileSync(path.join(__dirname, name), 'utf8');
const ASK = sourceOf('key-ask.js').replace("require('./no-debugger')", () => `((module) => { ${sourceOf('no-debugger.js')}\nreturn module.exports; })({ exports: {} })`)
  .split('\n').filter((line) => line && !line.startsWith('//')).join('\n');
const quoted = (text) => `'${String(text).replaceAll("'", `'\\''`)}'`; // claude gives the command to /bin/sh

const openKeyChannel = (key) => new Promise((resolve, reject) => {
  const open = new Set();
  let root = 0;
  let count = 0;
  let isClosed = false;
  const answer = async (connection) => {
    connection.on('error', () => {});
    if (!root || !isInside(connection)) { connection.destroy(); return; }
    open.add(connection);
    let hasLeft = false;
    const look = new AbortController(); // who hangs up leaves no program behind that still looks
    const limit = setTimeout(() => connection.destroy(), LOOK_ALL_MS + SEND_MS);
    connection.on('end', () => { hasLeft = true; connection.destroy(); }).on('close', () => { clearTimeout(limit); look.abort(); open.delete(connection); }).resume();
    const isOver = () => isClosed || hasLeft || connection.destroyed;
    if (!await ownsAtLast(connection, root, look.signal, isOver) || isOver()) { connection.destroy(); return; }
    count += 1;
    connection.end(`${key}\n`);
  };
  const server = net.createServer(answer);
  server.maxConnections = MAX_ASKERS;
  server.on('error', reject);
  server.listen({ host: HOST, port: 0 }, () => {
    const { port } = server.address();
    resolve({
      port,
      command: [process.execPath, ...NO_DEBUGGER, '-e', ASK, port].map(quoted).join(' '),
      allow: (pid) => { root = pid; },
      given: () => count,
      close: () => { isClosed = true; server.close(); for (const connection of open) connection.destroy(); },
    });
  });
});

module.exports = { openKeyChannel, ownsConnection, LOOK_MS, LOOK_ALL_MS };
