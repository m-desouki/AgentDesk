// Can the service of a run on Console credit be reached at all? Asked before each start (lib/credit-service.js): a run that finds no connection counts as a
// whole answer (lib/credit-wait.js), so an ordinary outage would use up the owner's limit.
//
//   lookAtService(env)   'yes' | 'no' | 'unclear'. env: what the run itself gets (its proxy and base address). Never throws
//
// WHAT IT DOES
//   One connection to the host that the run would use, opened and closed again: no request, no key, nothing of the project, so nothing that costs. With a
//   proxy it asks that one, as claude would, for a connection to the host (CONNECT). At most TIMEOUT_MS.
//
// WHAT 'no' MAY AND MAY NOT DO
//   It delays a start. It must never hold the work for good: a firewall can let claude through and not this program, and a proxy can answer in
//   ways of its own. So 'no' is only what is plainly no connection: no such host, no route, refused, no answer in time, or a proxy that says so
//   (502, 503, 504). All else is 'unclear' and starts the run as if nobody had asked. And after many times 'no' the caller tries once all the same.
//   'yes' promises nothing either: the connection can be lost a moment later. Then the rule of lib/credit-wait.js holds.
const net = require('net');
const tls = require('tls');

const HOST = 'https://api.anthropic.com';
const TIMEOUT_MS = 5000;
const NO_CONNECTION = ['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'ENETDOWN', 'EHOSTDOWN', 'ETIMEDOUT'];
const PROXY_CANNOT = [502, 503, 504];

const portOf = ({ port, protocol }) => Number(port) || (protocol === 'http:' ? 80 : 443);
const hostOf = ({ hostname }) => hostname.replace(/^\[|\]$/g, ''); // an IPv6 address stands in brackets in a URL
// Is the host reached without the proxy? '*', the host itself and '.example.com' are plain. Whether 'example.com' also means all below it is not the
// same in every program, and a port or another pattern is rare: null, nobody knows which way claude goes.
const isWithoutProxy = ({ hostname }, list) => {
  const parent = (name) => hostname.endsWith(`.${name}`);
  const kinds = String(list || '').toLowerCase().split(/[\s,]+/).filter(Boolean).map((entry) => {
    if (entry === '*' || entry === hostname || (entry.startsWith('.') && parent(entry.slice(1)))) return true;
    const bare = entry.replace(/:\d+$/, '').replace(/^\*?\.?/, '');
    return bare === hostname || parent(bare) ? null : false;
  });
  return kinds.includes(true) || (kinds.includes(null) ? null : false);
};

const connect = (to, onOpen) => {
  const options = { host: hostOf(to), port: portOf(to), autoSelectFamilyAttemptTimeout: 2000 }; // Node's own 250 ms for each address is too short for a slow line
  return to.isTls ? tls.connect({ ...options, ...(net.isIP(options.host) ? {} : { servername: options.host }) }, onOpen) : net.connect(options, onOpen);
};
const plain = (text) => { try { return decodeURIComponent(text); } catch { return text; } }; // a bare % in a password
const askProxy = (socket, target, proxy, finish, guarded) => {
  const to = `${target.hostname}:${portOf(target)}`;
  const signIn = proxy.username ? `Proxy-Authorization: Basic ${Buffer.from(`${plain(proxy.username)}:${plain(proxy.password)}`).toString('base64')}\r\n` : '';
  let heard = '';
  socket.on('data', guarded((chunk) => {
    heard = (heard + chunk.toString('latin1')).slice(0, 200);
    if (!heard.includes('\r\n') && heard.length < 200) return;
    const status = Number(/^HTTP\/1\.[01] (\d{3})\b/.exec(heard)?.[1]);
    finish(status >= 200 && status < 300 ? 'yes' : PROXY_CANNOT.includes(status) ? 'no' : 'unclear');
  }));
  socket.write(`CONNECT ${to} HTTP/1.1\r\nHost: ${to}\r\n${signIn}\r\n`);
};

const lookAtService = (env = {}, { timeoutMs = TIMEOUT_MS } = {}) => new Promise((resolve) => {
  let socket = null;
  let timer = null;
  const finish = (answer) => { resolve(answer); clearTimeout(timer); try { socket?.destroy(); } catch { /* the answer stands */ } };
  // What is thrown in a callback is outside the try below and would end the whole server.
  const guarded = (callback) => (...facts) => { try { callback(...facts); } catch { finish('unclear'); } };
  try {
    const target = new URL(env.ANTHROPIC_BASE_URL || HOST);
    const named = target.protocol === 'http:' ? env.HTTP_PROXY : env.HTTPS_PROXY || env.HTTP_PROXY;
    const isDirect = !named || isWithoutProxy(target, env.NO_PROXY);
    if (isDirect === null) { finish('unclear'); return; }
    const proxy = isDirect ? null : new URL(named);
    timer = setTimeout(guarded(() => finish('no')), timeoutMs);
    // for the host itself the open connection is the answer: whose certificate it shows is for claude to judge
    socket = connect(proxy ? { hostname: proxy.hostname, port: proxy.port, protocol: proxy.protocol, isTls: proxy.protocol === 'https:' } : target, guarded(() => (proxy ? askProxy(socket, target, proxy, finish, guarded) : finish('yes'))));
    socket.on('error', guarded((e) => finish(NO_CONNECTION.includes(e.code || e.errors?.[0]?.code) ? 'no' : 'unclear')));
    socket.on('close', guarded(() => finish('unclear'))); // closed without a word
  } catch { finish('unclear'); }
});

module.exports = { lookAtService, TIMEOUT_MS };
