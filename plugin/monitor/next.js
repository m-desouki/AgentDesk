#!/usr/bin/env node
// Prints the list "Ready now" of this project as JSON, for the coordinator (the MCP tool monitor_status runs it).
//   node monitor/next.js
// Asks the running monitor server, and only the one of this project: another project's monitor on the port is refused.
const { loadConfigOrExit } = require('./lib/config');
const { isRootOf } = require('./lib/checkouts');
const { getAnswer } = require('./lib/http-answer');

const TIMEOUT_MS = 8000;
const config = loadConfigOrExit('next.js');

const fail = (why) => { console.error(`next.js: ${why}`); process.exit(1); };
const get = async (route) => {
  let answer;
  try { answer = await getAnswer({ host: '127.0.0.1', port: config.port, path: route, timeout: TIMEOUT_MS }, { deadlineMs: TIMEOUT_MS }); }
  catch (e) { throw e.code === 'ECONNREFUSED' ? new Error('the monitor server is not running (start it with /agentdesk:start)') : e; }
  if (answer.status !== 200) throw new Error(`the monitor answered ${answer.status}`);
  try { return JSON.parse(answer.body); } catch { throw new Error('the answer is not JSON'); }
};

(async () => {
  const who = await get('/api/whoami');
  if (!who || !isRootOf(who.root, config.root)) fail(`port ${config.port} is answered by another project`);
  console.log(JSON.stringify(await get('/api/schedule/next')));
})().catch((e) => fail(e.message));
