// The way of the Console key from this server to the claude of one run (credit-run.js), which asks for it through its apiKeyHelper
// (key-ask.js). So the key is in no environment, on no command line and in no file. Read lib/credit-run.js "WHERE THE KEY GOES" first.
//
// INTERFACE
//   openKeyChannel(key) -> Promise of
//     { port, command,      the command for claude's apiKeyHelper setting. It names the port and holds no secret
//       allow(pid),         the run's own process. Before that nobody gets the key
//       given(),            how many times the key was handed over
//       close() }           no key from here on; the port is gone, also when this server dies, for nothing of it is on the disk
//   ownsConnection(ends, root)   is the other end of this connection held by `root` or a process below it. ends: as a socket of ours
//                       names them, { remoteAddress, remotePort, localAddress, localPort }
//
// WHO GETS IT
//   Any program can connect to a port, so connecting proves nothing, and neither does anything the asker could say: the command can be
//   read by the whole machine. The system is asked instead which process holds the other end of this very connection, and the key goes
//   out only when that process is the run's claude or was started below it. A connection cannot move into another process tree.
//   Two addresses and two ports name one connection, the ports alone do not: the port listens on 127.0.0.1 only, but a program here can
//   connect to it from any address of this computer, also with the port number that the helper has at 127.0.0.1. So both ends must be
//   127.0.0.1 before anybody looks. While a connection of ours is open no other can have the same four, and one whose other end
//   closed during the look gets nothing. What we write goes to the connection that was looked up, never to a later one like it.
//   Where the system does not answer, nobody gets the key and the run fails.
//   It has to be a port: Node.js can tell neither who is at the other end of a socket in the file system nor which end is which.
const fs = require('fs');
const net = require('net');
const path = require('path');
const { execFile } = require('child_process');
const { NO_DEBUGGER } = require('./no-debugger');

const HOST = '127.0.0.1';
const LOOK_MS = 3000; // an asker that is not proven by then loses its place
const SEND_MS = 2000;
const MAX_ASKERS = 8; // at once; claude asks once at a time
const MAX_DEPTH = 20;

// lsof ends with 1 when it found nothing
const output = (file, args) => new Promise((resolve) => { execFile(file, args, { env: { PATH: '/usr/bin:/bin' }, cwd: '/', timeout: LOOK_MS, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => resolve(error ? '' : stdout)); });

const isBelow = (pid, root, parentOf) => {
  let at = pid;
  for (let i = 0; i < MAX_DEPTH && at > 0; i += 1) { if (at === root) return true; at = parentOf(at); }
  return false;
};

// Linux: /proc/net/tcp has the inode of each connection, /proc/<pid>/fd the inodes that a process holds.
const parentInProc = (pid) => { try { return Number(fs.readFileSync(`/proc/${pid}/stat`, 'utf8').replace(/^.*\)/s, '').trim().split(' ')[1]); } catch { return 0; } };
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
  return fs.readdirSync('/proc').filter((name) => /^\d+$/.test(name)).map(Number).some((pid) => isBelow(pid, root, parentInProc) && holdsInode(pid, inode));
};

// macOS: lsof names the processes that hold it (a line p<pid>, then n<address> for each connection of that one).
const ownsInLsof = async ({ from, to }, root) => {
  const [connections, processes] = await Promise.all([output('/usr/sbin/lsof', ['-nPbw', `-iTCP@${HOST}:${from}`, '-Fpn']), output('/bin/ps', ['-axo', 'pid=,ppid='])]);
  const holders = [];
  let pid = 0;
  for (const line of connections.split('\n')) {
    if (line[0] === 'p') pid = Number(line.slice(1));
    if (line === `n${HOST}:${from}->${HOST}:${to}`) holders.push(pid);
  }
  if (!holders.length) return false;
  const parents = new Map(processes.split('\n').map((line) => line.trim().split(/\s+/).map(Number)));
  return holders.every((holder) => isBelow(holder, root, (at) => parents.get(at) || 0));
};
const isLoopback = (address) => address === HOST || address === `::ffff:${HOST}`;
const isInside = ({ remoteAddress, localAddress }) => isLoopback(remoteAddress) && isLoopback(localAddress);
const ownsConnection = async (ends, root) => {
  if (!isInside(ends)) return false;
  const ports = { from: ends.remotePort, to: ends.localPort };
  try { return process.platform === 'linux' ? ownsInProc(ports, root) : await ownsInLsof(ports, root); } catch { return false; }
};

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
    const limit = setTimeout(() => connection.destroy(), LOOK_MS + SEND_MS);
    connection.on('end', () => { hasLeft = true; connection.destroy(); }).on('close', () => { clearTimeout(limit); open.delete(connection); }).resume();
    if (!await ownsConnection(connection, root) || isClosed || hasLeft || connection.destroyed) { connection.destroy(); return; }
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
      command: [process.execPath, ...NO_DEBUGGER, path.join(__dirname, 'key-ask.js'), port].map(quoted).join(' '),
      allow: (pid) => { root = pid; },
      given: () => count,
      close: () => { isClosed = true; server.close(); for (const connection of open) connection.destroy(); },
    });
  });
});

module.exports = { openKeyChannel, ownsConnection };
