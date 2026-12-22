#!/usr/bin/env node
// Prints the list "Ready now" of this project as JSON, for the coordinator (the MCP tool monitor_status runs it).
//   node monitor/next.js
// Asks the running monitor server, and only the one of this project: another project's monitor on the port is refused.
const http = require('http');
const path = require('path');
const { loadConfigOrExit } = require('./lib/config');

const TIMEOUT_MS = 8000;
const config = loadConfigOrExit('next.js');

const fail = (why) => { console.error(`next.js: ${why}`); process.exit(1); };
const get = (route) => new Promise((resolve, reject) => {
  const request = http.get({ host: '127.0.0.1', port: config.port, path: route, timeout: TIMEOUT_MS }, (response) => {
    let body = '';
    response.on('data', (chunk) => { body += chunk; });
    response.on('end', () => {
      if (response.statusCode !== 200) return reject(new Error(`the monitor answered ${response.statusCode}`));
      try { return resolve(JSON.parse(body)); } catch { return reject(new Error('the answer is not JSON')); }
    });
  });
  request.on('timeout', () => request.destroy(new Error('the monitor did not answer in time')));
  request.on('error', (e) => reject(e.code === 'ECONNREFUSED' ? new Error('the monitor server is not running (start it with /agentdesk:start)') : e));
});

(async () => {
  const who = await get('/api/whoami');
  if (!who || path.resolve(String(who.root || '')) !== config.root) fail(`port ${config.port} is answered by another project`);
  console.log(JSON.stringify(await get('/api/schedule/next')));
})().catch((e) => fail(e.message));
